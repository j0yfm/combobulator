# PROJECT_STATUS

_Last updated: 2026-11-30, Milestone 1B (audio graph, module framework, interactive workspace)._

## Current state
**A working modular workspace with real audio.** You can insert Gen and Gain modules, edit every parameter live, connect outputs to inputs (by dragging or by click-then-click), remove connections, duplicate, reorder, bypass, collapse and rename modules, undo and redo everything, and the session survives a page reload. Patches export and import as JSON files. There's no modulation yet (Milestone 3), and the other processors come in M2 and M4.

## Implemented in M1B
| Area | What exists | Where |
|---|---|---|
| Module framework | descriptor (shared) + kernel (audio thread) + view (UI) per module; registries for all three; parameters discovered from descriptors; config-dependent parameter lists | `src/modules/`, `src/types/modules.ts` |
| **Gen** (oscillator core) | 1–16 components (default 8); per component: on (click-free gate), waveform (band-limited sine, triangle, saw, square, pulse; white and pink noise; crossfaded switching), frequency, fine, amplitude, phase offset (audio-rate), pulse width, position across channels; generator gain, spread, automatic headroom; seeded noise; serialisable phase and noise state | `src/modules/generators/gen/` |
| **Gain** | input and output gain (dB), balance (N-channel law), width (to mono), channel rotation, polarity invert, dry/wet, per-channel trim and mute (configurable count, wraps for wider buses) | `src/modules/processors/gain/` |
| Graph commands | insert, remove, duplicate, move, bypass, collapse, rename, config change, connect, disconnect, auto/manual routing, channel count; every command validates and never mutates its input | `src/core/patch/commands.ts` |
| Validation | port existence and direction, duplicates, self-loops, cycles (with the loop named), feedback gain cap | `src/core/graph/validate.ts` |
| Serialisation | versioned JSON; migration framework (v0 → v1); restoration that never silently discards data (unknown modules, parameters and fields preserved, invalid connections set aside with warnings) | `src/core/patch/serialize.ts` |
| Store and history | PatchStore with undo/redo (200 steps), gesture coalescing (a fader drag is one step) | `src/app/store/PatchStore.ts` |
| Engine sync | minimal updates: parameter → `setParam`, bypass → `setBypass`, structure → crossfaded `setGraph` | `src/app/store/EngineSync.ts` |
| Graph revisions | every structural change is a new compiled revision; stale parameter messages are dropped; per-module meters are matched to their revision | engine and runtime |
| Persistence | session autosave to IndexedDB and restore on load; export and import `.field.json` | `src/storage/` |
| Workspace UI | module cards (header, grip, name, category badge, description, bypass, duplicate, collapse, remove, move), insert slots and module library, IN/OUT nodes, wire overlay (auto = amber, manual = cyan, card-spanning wires routed beneath the row), drag-to-connect and click-to-connect with live validity highlighting, wire selection and removal, connections list, per-card level meters, top bar, engine drawer, help, notices, keyboard shortcuts, touch and narrow-screen layout | `src/ui/` |
| Controls | Fader (relative drag, Shift fine, wheel, keys, typed entry, double-click reset, bipolar fill), toggles, segmented and select enums; all metadata-driven | `src/ui/controls/` |

## Verified
- `npm test`: **138/138** (unit 88, runtime 50) on Node 22.
- Strict type check of all sources and tests. React components were checked against a minimal React type stand-in (the real `@types/react` wasn't installable in the build environment), so JSX attribute names were not type-checked here.
- Architecture boundary check passes.
- **Chromium under `/atelier-field/`:** 30/30 workspace checks plus the 4 repository Playwright specs (`tests/e2e/*.spec.ts`), run through a stand-in for `@playwright/test`.
- Milestone 1A was confirmed on your machine (dev server, tests, build, listening).

## Not verified (environment)
- `npm run build`, `npm run dev`, `npm run test:e2e` and the real type check of the React files: run these on your machine first.
- Listening for clicks during graph edits (numerically checked: every edit in the integration tests stays below a 0.02 sample-to-sample step).

## Module acceptance checklist (Ref §22)
Legend: ✗ not started · ◐ partial · ✓ done

| Module | Functional | Real DSP | Params work | Discoverable | Serialises | Restores | Audio tested | Mod tested | Perf | Limits documented |
|---|---|---|---|---|---|---|---|---|---|---|
| Gen | ◐ core (see below) | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✗ (M3) | ◐ | ✓ |
| Gain | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✗ (M3) | ◐ | ✓ |
| Play, Band, Pitch, Time, Comb, Viz | ✗ | | | | | | | | | |
| Agitation, Control, Peak | ✗ | | | | | | | | | |

**Gen: what's left (Milestone 2):** ratio mode with reference components (Ref §2.4), audio-rate FM/AM/PM between components and from a sidechain input (§2.8–2.9), solo, and the parameter-aware randomisation strategy (§2.11).

## Known limitations
- **Triangle anti-aliasing is modest:** 2-point PolyBLAMP gains about 3 dB below 5 kHz and is neutral near 8 kHz. A triangle's own aliasing is already 26–53 dB down; a 4-point BLAMP is noted as a refinement (DSP_NOTES §2).
- **Wires on narrow screens:** hidden below 640 px wide, where the connections list is the routing view.
- **Esc always panics,** including while a menu or the library is open (safety first). Click outside to close menus.
- **No feedback-connection UI** yet: loops are refused with an explanation. The engine supports flagged feedback edges for later.
- **Per-channel parameter values** (Gen components per lane, `laneValue`) wait for M6. Gain's per-channel controls are separate parameters today.
- **CPU meter is coarse** (no `performance.now()` in Chromium's worklet scope).
- **Autosave keeps the current session only;** named patches, history and a patch browser are M5.

## Milestone sequence
| # | Milestone | Status |
|---|---|---|
| M1A | Real-time engine foundation | done (confirmed on your machine) |
| **M1B** | Graph, module framework, workspace | **done, awaiting review** |
| M2 | Gen complete, Play, Time | next |
| M3 | Modulation engine (Agitation, Control, Peak) | — |
| M4 | Band, Pitch, Comb, Viz | — |
| M5 | Patch system, snapshots, randomisation, morph | basic persistence done here |
| M6 | Multichannel UI | engine and modules already support 1–32 channels |
| M7 | Recording | — |
| M8 | Polish and deployment | — |
