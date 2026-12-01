/**
 * MorphController: drives a morph over time, or from a slider, and commits
 * each evaluated state to the PatchStore (ARCHITECTURE §27).
 *
 *  - A morph runs between two ends, A and B. Each end is the current state,
 *    a patch snapshot or (for "morph this module to…") a module snapshot.
 *  - `scrub(p)` sets the position directly (the morph slider).
 *  - `play()` moves the position over the patch's morph duration and curve:
 *      once      to the far end, then stop
 *      pingpong  back and forth until stopped
 *      wander    an endless walk: each leg morphs to another patch snapshot,
 *                chosen with the patch's seed
 *  - States are committed about 60 times a second; each run is one undo step
 *    (slider moves coalesce separately),
 *    marked transient so autosave waits for them to settle. The engine's
 *    per-parameter smoothing (10–30 ms) joins the steps into continuous
 *    movement. A structural switch (different modules or connections) is
 *    sent once, with a long crossfade.
 *  - Any other change to the patch (an edit, undo, loading a patch) stops a
 *    running morph, so a morph never fights the user.
 */
import type { ModuleId, SnapshotId } from '../types/common.ts';
import type { PatchGraph } from '../types/graph.ts';
import type { MorphCurve, MorphMode, PatchDocument } from '../types/patch.ts';
import type { DescriptorRegistry } from '../core/graph/registry.ts';
import { evaluateMorph, planMorph, shapePosition, type MorphPlan, type MorphState } from '../core/patch/morph.ts';
import { applyModuleSnapshot, findPatchSnapshot, patchSnapshotGraph } from '../core/patch/snapshots.ts';
import { seededRandom } from '../core/patch/randomize.ts';
import type { PatchStore } from './store/PatchStore.ts';
import type { Notify } from '../ui/notices.ts';

export type MorphEnd = { kind: 'current' } | { kind: 'patch'; id: SnapshotId } | { kind: 'module'; moduleId: ModuleId; id: SnapshotId };

export interface MorphClock {
  now(): number;
  schedule(fn: () => void, ms: number): unknown;
  cancel(handle: unknown): void;
}

const defaultClock: MorphClock = {
  now: () => (typeof performance !== 'undefined' ? performance.now() : Date.now()),
  schedule: (fn, ms) => setTimeout(fn, ms),
  cancel: (h) => clearTimeout(h as ReturnType<typeof setTimeout>),
};

export interface MorphStatus {
  /** A pair is planned (the slider is usable). */
  ready: boolean;
  running: boolean;
  /** Position between A (0) and B (1), after the curve. */
  position: number;
  mode: MorphMode;
  a: string;
  b: string;
  /** What the morph changes, for the panel. */
  summary: MorphPlan['summary'] | null;
  /** Number of completed legs in pingpong and wander. */
  legs: number;
  message: string | null;
}

const TICK_MS = 16;
const SCRUB_FADE_MS = 120;

export class MorphController {
  #store: PatchStore;
  #registry: DescriptorRegistry;
  #notify: Notify;
  #clock: MorphClock;
  #listeners = new Set<() => void>();
  #status: MorphStatus = { ready: false, running: false, position: 0, mode: 'once', a: '', b: '', summary: null, legs: 0, message: null };
  #plan: MorphPlan | null = null;
  #ends: { a: MorphEnd; b: MorphEnd } | null = null;
  #committed: PatchDocument | null = null;
  #committing = false;
  #timer: unknown = null;
  #leg: { start: number; p0: number; p1: number; duration: number; curve: MorphCurve } | null = null;
  #phase: 'from' | 'to' = 'from';
  /** Commits made by the morph (diagnostics and tests). */
  commits = 0;
  /** Undo grouping: slider moves coalesce with each other; each run of play() is its own undo step. */
  #undoKey = 'morph:scrub';
  #runs = 0;

  constructor(store: PatchStore, registry: DescriptorRegistry, notify: Notify, clock: MorphClock = defaultClock) {
    this.#store = store;
    this.#registry = registry;
    this.#notify = notify;
    this.#clock = clock;
    store.subscribe(() => {
      if (this.#committing) return;
      // Someone else changed the patch.
      if (this.#status.running) this.#halt('Morph stopped: the patch was changed.');
      if (this.#plan && this.#ends?.a.kind === 'current') this.#invalidate();
    });
  }

  subscribe = (l: () => void): (() => void) => {
    this.#listeners.add(l);
    return () => this.#listeners.delete(l);
  };
  getStatus = (): MorphStatus => this.#status;

  #set(patch: Partial<MorphStatus>): void {
    this.#status = { ...this.#status, ...patch };
    for (const l of this.#listeners) l();
  }

  /** Label for an end, for the panel. */
  label(end: MorphEnd, doc = this.#store.getDoc()): string {
    if (end.kind === 'current') return 'current state';
    if (end.kind === 'patch') return doc.snapshots.find((s) => s.id === end.id)?.name ?? '?';
    const m = doc.graph.modules.find((x) => x.id === end.moduleId);
    return `${m?.name ?? '?'} › ${m?.snapshots.find((s) => s.id === end.id)?.name ?? '?'}`;
  }

  #resolve(end: MorphEnd, doc: PatchDocument): MorphState {
    if (end.kind === 'current') return { graph: doc.graph, channels: doc.audio.channels };
    if (end.kind === 'patch') {
      const snap = findPatchSnapshot(doc, end.id);
      return { graph: patchSnapshotGraph(doc, this.#registry, snap), channels: snap.channels };
    }
    const r = applyModuleSnapshot(doc, this.#registry, end.moduleId, end.id);
    r.warnings.forEach((w) => this.#notify(w, 'warning'));
    return { graph: r.doc.graph, channels: doc.audio.channels };
  }

  /** Plan a morph between two ends. Returns false (with a notice) if it can't be done. */
  setPair(a: MorphEnd, b: MorphEnd): boolean {
    this.#stopTimer();
    const doc = this.#store.getDoc();
    let from: MorphState, to: MorphState;
    try {
      from = this.#resolve(a, doc);
      to = this.#resolve(b, doc);
    } catch (e) {
      this.#notify((e as Error).message, 'error');
      return false;
    }
    const r = planMorph(from, to, this.#registry);
    if (!r.ok) {
      this.#notify(`Can't morph: ${r.reason}`, 'error');
      this.#set({ ready: false, running: false, message: r.reason });
      return false;
    }
    this.#plan = r.plan;
    this.#ends = { a, b };
    this.#phase = 'from';
    this.#committed = doc;
    this.#set({ ready: true, running: false, position: 0, a: this.label(a, doc), b: this.label(b, doc), summary: r.plan.summary, legs: 0, message: null, mode: doc.settings.morphMode });
    return true;
  }

  #invalidate(): void {
    this.#plan = null;
    this.#set({ ready: false, position: 0, summary: null });
  }

  /** Re-plan with the same ends after the patch changed (a "current" end is captured afresh). */
  #ensurePlan(): boolean {
    if (this.#plan) return true;
    return !!this.#ends && this.setPair(this.#ends.a, this.#ends.b);
  }

  /** Set the morph position directly (the slider). */
  scrub(position: number): void {
    if (!this.#ensurePlan()) return;
    if (this.#status.running) this.#stopTimer();
    this.#undoKey = 'morph:scrub';
    this.#apply(Math.max(0, Math.min(1, position)), SCRUB_FADE_MS, true);
    this.#set({ running: false, message: null });
  }

  /** Commit the state at position p. */
  #apply(p: number, fadeMs: number, transient: boolean): void {
    const plan = this.#plan!;
    const live = this.#store.getDoc();
    const s = evaluateMorph(plan, p);
    const graph = overlayUi(s.graph, live.graph);
    const next: PatchDocument = { ...live, graph, audio: s.channels === live.audio.channels ? live.audio : { ...live.audio, channels: s.channels } };
    this.#committing = true;
    try {
      this.#store.commit(next, { coalesceKey: this.#undoKey, hint: { graphFadeMs: fadeMs, transient, source: 'morph' } });
    } finally {
      this.#committing = false;
    }
    this.#committed = this.#store.getDoc();
    this.#phase = s.phase;
    this.commits++;
    this.#set({ position: p });
  }

  /**
   * Run the morph. `toward` picks the end to move to (default: B, or A when
   * already at B). Duration, curve and mode come from the patch settings
   * unless given.
   */
  play(opts: { toward?: 0 | 1; durationMs?: number; curve?: MorphCurve; mode?: MorphMode } = {}): boolean {
    if (!this.#ensurePlan()) return false;
    const doc = this.#store.getDoc();
    const mode = opts.mode ?? doc.settings.morphMode;
    if (mode === 'wander' && doc.snapshots.length < 2) {
      this.#notify('Wander needs at least two patch snapshots.', 'warning');
      return false;
    }
    const p0 = this.#status.position;
    this.#undoKey = `morph:run:${++this.#runs}`;
    const toward = opts.toward ?? (p0 >= 0.999 ? 0 : 1);
    this.#set({ running: true, mode, legs: 0, message: null });
    this.#startLeg(p0, toward, opts.durationMs ?? doc.settings.morphDurationMs, opts.curve ?? doc.settings.morphCurve);
    return true;
  }

  /** Convenience: morph from the current state to a snapshot over the patch's duration. */
  morphTo(target: MorphEnd, opts: { durationMs?: number; curve?: MorphCurve } = {}): boolean {
    if (!this.setPair({ kind: 'current' }, target)) return false;
    return this.play({ ...opts, toward: 1, mode: 'once' });
  }

  #startLeg(p0: number, p1: number, durationMs: number, curve: MorphCurve): void {
    const duration = Math.max(0, durationMs) * Math.abs(p1 - p0);
    this.#leg = { start: this.#clock.now(), p0, p1, duration, curve };
    this.#tick();
  }

  #fadeMs(): number {
    const d = this.#store.getDoc().settings.morphDurationMs;
    return Math.max(30, Math.min(2000, d * 0.25));
  }

  #tick = (): void => {
    this.#timer = null;
    const leg = this.#leg;
    if (!leg || !this.#plan) return;
    // Stop if the patch was changed by someone else since our last commit.
    if (this.#committed && this.#store.getDoc() !== this.#committed) {
      this.#halt('Morph stopped: the patch was changed.');
      return;
    }
    const t = leg.duration > 0 ? (this.#clock.now() - leg.start) / leg.duration : 1;
    const done = t >= 1;
    const p = done ? leg.p1 : leg.p0 + (leg.p1 - leg.p0) * shapePosition(leg.curve, t);
    this.#apply(p, this.#fadeMs(), !done);
    if (!done) {
      this.#timer = this.#clock.schedule(this.#tick, TICK_MS);
      return;
    }
    this.#legDone();
  };

  #legDone(): void {
    const doc = this.#store.getDoc();
    const mode = this.#status.mode;
    const legs = this.#status.legs + 1;
    if (mode === 'pingpong') {
      this.#set({ legs });
      this.#startLeg(this.#status.position, this.#status.position >= 0.5 ? 0 : 1, doc.settings.morphDurationMs, doc.settings.morphCurve);
      return;
    }
    if (mode === 'wander') {
      // Next leg: from where we are now to another snapshot, chosen with the patch seed.
      const rnd = seededRandom((doc.random.masterSeed ^ Math.imul(legs, 0x9e3779b1)) >>> 0);
      const here = this.#ends?.b.kind === 'patch' ? this.#ends.b.id : null;
      const choices = doc.snapshots.filter((s) => s.id !== here);
      const next = choices[Math.floor(rnd() * choices.length)];
      if (next && this.setPair({ kind: 'current' }, { kind: 'patch', id: next.id })) {
        this.#set({ running: true, mode, legs });
        this.#startLeg(0, 1, doc.settings.morphDurationMs, doc.settings.morphCurve);
        return;
      }
    }
    this.#leg = null;
    this.#set({ running: false, legs });
  }

  #stopTimer(): void {
    if (this.#timer !== null) this.#clock.cancel(this.#timer);
    this.#timer = null;
    this.#leg = null;
  }

  #halt(message: string): void {
    this.#stopTimer();
    this.#set({ running: false, message });
  }

  /** Stop where it is (the state stays as it is now). */
  stop(): void {
    if (!this.#status.running) return;
    this.#stopTimer();
    // Leave a settled (non-transient) commit so autosave sees the final state.
    if (this.#plan) this.#apply(this.#status.position, this.#fadeMs(), false);
    this.#set({ running: false });
  }

  /** The phase of the last committed state ('from' structure before the switch, 'to' after). */
  get phase(): 'from' | 'to' {
    return this.#phase;
  }

  dispose(): void {
    this.#stopTimer();
    this.#listeners.clear();
  }
}

/** Keep UI-only module fields (name, collapse state, snapshot lists) from the live patch. */
function overlayUi(graph: PatchGraph, live: PatchGraph): PatchGraph {
  const byId = new Map(live.modules.map((m) => [m.id as string, m]));
  let changed = false;
  const modules = graph.modules.map((m) => {
    const l = byId.get(m.id);
    if (!l || l.type !== m.type) return m;
    if (l.name === m.name && l.collapsed === m.collapsed && l.snapshots === m.snapshots) return m;
    changed = true;
    return { ...m, name: l.name, collapsed: l.collapsed, snapshots: l.snapshots };
  });
  return changed ? { ...graph, modules } : graph;
}
