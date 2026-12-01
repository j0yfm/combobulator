# ARCHITECTURE

COMBOBULATOR (working title ATELIER//FIELD) is a browser-based modular laboratory for experimental sound. This document is the architectural plan, written before any engine code (Prompt 0). The binding sources are the **Governing Project Specification** (here, "Spec") and the **Module-by-Module Technical Reference** ("Ref"). Section numbers in brackets point into them.

Status: **Milestones 1A and 1B implemented**: engine runtime, AudioEngine facade, parameter system, graph compiler, output safety, worklet bundling (§20); module framework, Gen and Gain, patch commands, store, undo, engine sync, serialisation, session persistence and the workspace UI (§21). Modulation (§7), the full storage system (§10), snapshots and morph (§11) and recording (§12) remain designs.

---

## 0. Key decisions at a glance

| # | Decision | Why |
|---|---|---|
| D1 | **One engine AudioWorkletProcessor hosts the whole patch.** Modules are plain TS kernels run in topological order inside it. No AudioNode per module. | Polyadic modulation, sample-aligned parameters, feedback edges, 1–32 lanes and crossfaded graph edits all need one scheduler that sees the whole graph. All worklets in a context share one audio thread anyway, so many nodes buy no parallelism and add routing limits ([Spec §11] "avoid huge numbers of AudioNodes"). |
| D2 | **The main thread compiles; the audio thread executes.** The main thread validates both graphs, sorts them topologically and sends an index-based `CompiledGraph`. | No graph algorithms or string lookups on the audio thread. |
| D3 | **Graph edits keep kernel instances by module ID and crossfade only the changed edges.** | Inserting, removing or reordering keeps delay tails, phases and play positions intact ([Spec §4] safe graph rebuilding; [Ref §20.5]). |
| D4 | **Modulation for quantum k is computed at the start of quantum k** from sources whose audio and events came from quantum k−1. | Makes the audio graph and modulation graph genuinely independent ([Ref §20.4]). A modulator can listen to a module it also modulates without a cycle. Cost: 128 frames (≈2.7 ms) of trigger latency. |
| D5 | **Modulation is summed in a per-parameter domain** (octaves, dB, normalised, physical, stepped), not in raw units. | [Ref §1.3] and [Ref §13.6]. |
| D6 | **Nominal, modulated and effective values are distinct and named in code.** | [Ref §1.1]. |
| D7 | **Every module is three files: descriptor (shared data), kernel (audio thread) and view (UI).** | The modulation engine, randomiser, morph and patch format discover everything from descriptors ([Ref §20.1–20.2]). |
| D8 | **No SharedArrayBuffer.** MessagePort with transferables. | GitHub Pages cannot set the COOP/COEP headers that cross-origin isolation needs. The transport layer is swappable later. |
| D9 | **One engine bus width N per patch (1–32).** Mapping only happens at explicit boundaries, through declared rules or matrices. | [Spec §11]: no stereo assumption, no silent channel drops ([Ref §17.3]). |
| D10 | **DSP and runtime code is pure TS with erasable syntax only**, so Node ≥ 22.18 runs it directly in tests. | DSP, modulation maths, graph and serialisation tests need no browser and no test framework. |

---

## 1. Threads and layers

```
┌──────────────────────────── MAIN THREAD ────────────────────────────┐
│  React UI (src/ui, modules/*/view.tsx)                               │
│     │ dispatch(command)              ▲ selectors (useSyncExternalStore)
│     ▼                                │                               │
│  PatchStore (src/app/store)  ── undo/redo history, autosave ──▶ Storage (IndexedDB)
│     │ diff → engine commands                                         │
│     ▼                                                                │
│  EngineSync ─ compile (src/core/graph) ─▶ AudioEngine facade (src/audio/engine)
│                                             │ MessagePort  ▲ reports │
│  TelemetryHub ◀─────────────────────────────┼──────────────┘         │
│     │ (canvas readers via rAF, never React state)                    │
└─────┼───────────────────────────────────────┼────────────────────────┘
      │                                       ▼
┌─────┼──────────────────────── AUDIO THREAD (AudioWorkletGlobalScope) ┐
│     │   EngineProcessor (src/audio/worklets/engine.worklet.ts)       │
│     │      └─ EngineRuntime (src/audio/runtime)  ← pure TS, testable │
│     │           ├─ ModRuntime: polyadic modulation, topological      │
│     │           ├─ GraphExecutor: kernels in topological order       │
│     │           ├─ ParamRuntime: nominal → modulated → effective     │
│     │           ├─ MorphRuntime, EventBus, AssetTable                │
│     │           ├─ OutputStage: DC block → gain → limiter → map → hw │
│     │           └─ RecorderTap, Telemetry                            │
│     └── telemetry and analysis frames (throttled, transferable) ─────┘
└───────────────────────────────────────────────────────────────────────┘
```

**Who owns what**

| Data | Owner | Others see |
|---|---|---|
| Patch document (nominal values, graph, snapshots) | PatchStore (main) | Engine receives compiled plans and value deltas |
| DSP state (delay lines, phases, play heads, random generator states) | Kernels (audio) | Serialised on request for save and snapshots |
| Modulated and effective values | ParamRuntime (audio) | UI gets throttled activity telemetry |
| Decoded audio | AssetTable (audio) | Main keeps only the original file bytes (IndexedDB) and peak overviews |

---

## 2. Directory structure and dependency rules

```
src/
  types/            Shared type-only contracts (this prompt's deliverable)
  core/             Pure shared logic, no DOM and no Web Audio; both threads import it
    parameters/       mapping, normalisation, display formatting, modulation-domain maths
    modulation/       connection validation, cycle detection, accumulation maths
    graph/            graph ops (insert, remove, reorder, connect), validation, topological sort, compiler
    channels/         channel-map resolution (expansion, reduction, matrix)
    patch/            schema, migrations, (de)serialisation, snapshots, randomiser, morph planning
  audio/
    dsp/            Building blocks: oscillators, filters, FFT, windows, delay lines, interpolators, PRNG, smoothers
    runtime/        EngineRuntime and its parts (audio thread, pure TS, no worklet globals)
    worklets/       Thin AudioWorkletProcessor entry points wrapping the runtime
    engine/         Main-thread facade: AudioContext lifecycle, worklet loading, port client, EngineSync
    io/             Devices, input capture, output sink selection, decoding, WAV encoding
  modules/
    generators/{gen,play}/          descriptor.ts  kernel.ts  view.tsx
    processors/{band,pitch,time,gain,comb}/
    modulators/{agitation,control,peak}/
    analysis/{viz}/
    registry.descriptors.ts  registry.kernels.ts  registry.views.ts
  ui/               components, workspace (chain, wires), panels, controls, visualization
  storage/          IndexedDB wrapper and repositories
  app/              App shell, PatchStore, command/undo, keyboard map
  utils/            Tiny generic helpers
tests/
  unit/  runtime/  e2e/  fixtures/patches/  helpers/
```

This deviates slightly from the suggested layout. `core/` was added to hold the model that both threads share (graph, parameters, modulation, patch), and `audio/runtime/` is kept separate from `audio/worklets/` so the runtime can be tested without a browser. `src/modules/` holds one folder per module, so a module's three files sit together.

**Enforced boundaries** (`npm run check:boundaries`, run in CI):
1. Audio-thread code (`core`, `audio/dsp`, `audio/runtime`, `audio/worklets`, module descriptors and kernels, `types`) never imports React, UI, app, storage or `audio/engine`, and never references `window` or `document`.
2. UI code never imports DSP, runtime, worklets or kernels. It reaches audio only through the `audio/engine` facade.

---

## 3. Module framework [Spec §6; Ref §20.1–20.3, §22]

A module type is a `ModuleDescriptor` (`src/types/modules.ts`) plus a kernel factory plus a React view, registered under one type ID in three registries.

- **The descriptor** declares ports, modulation outputs, asset slots, telemetry channels, channel behaviour, default config, `sanitizeConfig`, `params(config)`, an optional `randomize`, `migrate` and a version. `params(config)` is a pure function, because some parameter lists depend on configuration: Gen with 8 or 16 components, Time with 4 or 8 taps. Generic systems call it to discover parameters dynamically [Ref §20.2].
- **Parameter arrays.** Repeated sub-units use indexed IDs such as `component[3].freq` or `tap[2].time`, and a `group` for UI layout. Gen and Time share one component implementation and do not duplicate UI-only oscillators [Ref §2.2].
- **Kernels** implement `DspKernel` (`src/types/dsp.ts`): `init / configure / process / reset / handleCommand / attachAsset / serializeState / restoreState / writeTelemetry / latencyFrames`. Modulators implement `ModulatorKernel` (`src/types/modulation.ts`) and can also have a sidechain audio input (Peak).
- **Config versus parameters.** Anything numeric and modulatable is a parameter. Structural or referential settings (component count, FFT size, Peak trigger sources, Gen ratio-reference index) are config. Config changes go through `graph/apply`, which calls `kernel.configure()` between quanta and crossfades the module's output.
- **Module lifecycle in the runtime:** created (allocate) → configured → processing ↔ bypassed (crossfaded) → disposed after its edges have faded out.

---

## 4. Parameter system [Ref §1.1–1.3]

`ParamSpec` (`src/types/parameters.ts`) carries id, label, type (`continuous | integer | boolean | enum | trigger | normalized`), unit, min, max, default, mapping (`linear | log | power | decibel | stepped`), display precision, smoothing, rate (`control | audio`), modulation eligibility, domain, span and range policy, channel-variance, randomisation constraints, morph behaviour and serialisation.

### 4.1 Normalised ↔ physical
- linear: `p = pmin + n·(pmax − pmin)`
- log: `p = pmin·(pmax/pmin)^n` (only where pmin > 0)
- power: `p = pmin + n^k·(pmax − pmin)`
- decibel: linear in dB; `min` doubles as −∞ (silence) when `silenceBelowMin`
- stepped: `round(pmin + n·(pmax − pmin))`

The normalised value supports UI controls, morphing, macro mapping and randomisation. It never replaces the stored physical value.

### 4.2 Value pipeline (per parameter, per quantum, in the audio thread)

```
nominal p₀ (physical, from patch)
  │  toDomain(p₀) → d₀                       domain: octaves → log2 p; decibels → dB; normalized → n; physical → p
  │  base = d₀, or mean of absolute-mode targets if any are active   (§7.3)
  │  d = base + Σᵢ cᵢ                         cᵢ = contribution of connection i (§7.2)
  │  apply range policy (clamp | wrap | fold) to the domain bounds of [min, max]
  ▼
modulated p_m = fromDomain(d), quantised if integer, enum or boolean
  │  smoothing (linear ramp | one-pole in domain | slew) per ParamSpec; none for discrete
  ▼
effective p_e  → kernel via ParamReader (scalar per quantum, or per-sample buffer for audio-rate params)
```

### 4.3 Smoothing defaults
| Parameter class | Smoother | Notes |
|---|---|---|
| gain, pan, mix | linear ramp, 10–20 ms | per-sample for audio-rate gain |
| frequency, cutoff, rate, ratio | one-pole in log domain, 5–30 ms | glides evenly in pitch |
| delay time | slew-limited (tape-like), or a crossfaded jump mode | Time and Comb expose both |
| density, grain size, spectral params | one-pole, 20–50 ms | |
| enum, boolean, integer, trigger | none | changes crossfade at kernel level where audible (waveform switch, FFT size) |

---

## 5. Main thread ↔ worklet communication

Typed discriminated unions in `src/types/protocol.ts`: `EngineCommand` (main → audio) and `EngineReport` (audio → main).

- **Fast paths that don't rebuild the graph:** `param/set`, `param/set-many`, `mod/update`, `module/bypass`, `module/command`, `module/trigger`.
- **Structural:** `graph/apply` with a full `CompiledGraph`. The runtime diffs it against the current plan.
- **Bulk data** (decoded audio, recording chunks, analysis frames) moves as transferred ArrayBuffers, never copied.
- **Revisions.** Every command carries the plan revision it was compiled against. The runtime drops value commands addressed to a stale revision's indices, which prevents a racing knob drag from writing into the wrong parameter after a reorder.
- **Telemetry throttling.** The UI subscribes per stream with a rate cap. The engine sends at most one combined telemetry message per subscribed rate tick (default 30 Hz, 60 Hz for meters on request).
- **Messages are applied between quanta.** In Chromium, port messages are dispatched on the audio rendering thread between `process()` calls, so applying them needs no locking.

---

## 6. Audio engine runtime [Spec §4–5; Ref §1.5, §20.5–20.7]

### 6.1 Per-quantum order (128 frames)

1. Drain the message queue (apply plans, values, commands, asset loads).
2. Deliver last quantum's events to subscribers (Peak triggers, module events).
3. **ModRuntime:** for each modulator in modulation-topological order: resolve its own parameters (modulated by upstream sources) → `beginStep` → `tickConnection` per connection instance → write contributions to destination accumulators.
4. **ParamRuntime:** for every parameter with nominal changes or active contributions, run the §4.2 pipeline and fill scalars or per-sample buffers.
5. **MorphRuntime:** advance active morphs. Morph writes *nominal* values, so modulation keeps working on top of a morph.
6. **GraphExecutor:** for each module in audio-topological order: sum incoming edges into the module's input buses (applying edge gains, crossfade ramps and channel maps), call `kernel.process` (or `processSidechain` for modulators), apply the bypass crossfade, and run the fault guard.
7. **OutputStage:** sum `engine-output` edges into the N-lane bus → output channel map (N → M hardware lanes) → DC block (optional) → master gain × mute × transport gate × structural gate × panic gate → clip detection → safety limiter → final ±1 clip and NaN scrub → meters. (Protection runs *after* the map, on the lanes that actually reach the speakers, because folding can raise levels.)
8. Recorder tap (pre-map, full N lanes), meters, telemetry and CPU measurement.

### 6.2 Buffers
A preallocated `BufferPool` sized for the plan: one N-lane bus per module port, plus scratch. Feedback edges keep a second set of buses (previous quantum). Nothing is allocated in steps 2–8. Allocation happens only during `graph/apply`, in step 1.

### 6.3 Glitch-free graph edits
`graph/apply` diffs by ID:
- **Kept modules:** same kernel instance (state preserved); `configure()` only if config changed, with an output crossfade.
- **New modules:** created and initialised. Their outgoing edges start at gain 0 and ramp up over `fadeMs` (default 15 ms).
- **Removed modules:** their edges ramp to 0, and the kernel is disposed after the fade.
- **Changed edges:** crossfade. The old edge ramps down while the new one ramps up, so the input bus sums both during the fade.

This "edge-level crossfade" gives the effect of a double-rendered crossfade without running the graph twice. Reordering in the chain is just an edge change.

### 6.4 Why modulation runs a quantum behind audio
Modulators' audio sidechains (Peak listening to Play) run in step 6, but their outputs are consumed in step 3 of the *next* quantum. Module events work the same way. So a module may both feed a modulator's sidechain and be modulated by it, and neither graph needs to know about the other. Validation stays per graph [Ref §20.4]. The cost is a fixed 128-frame delay on audio-triggered modulation, which is documented.

### 6.5 Feedback edges [Spec §5]
Cycles are allowed only through edges flagged `feedback: true`. Such an edge reads the source's previous-quantum output (a one-block, 128-frame delay), has its gain capped at `FEEDBACK_EDGE_MAX_DB` (−0.5 dB), and passes through a soft saturator (tanh-shaped). Unflagged cycles are rejected with the cycle path shown in the UI. Initial milestones may ship without feedback edges in the UI, but the executor supports them from Milestone 1.

### 6.6 Bypass
Bypass crossfades between the kernel's output and its input (mapped to the output width) over 10 ms. Generators fade to silence. By default a bypassed kernel stops being processed after the fade. The UI offers a "keep tails" option (process but don't output) for delay-like modules.

---

## 7. Modulation engine [Spec §8–10; Ref §10–13] ✅ M3

### 7.0 Layout and boundaries
| Layer | Where | Depends on |
|---|---|---|
| Model (types) | `src/types/modulation.ts`: `ModConnection`, `ModulatorKernel`, `ModInstanceSettings`, `ModValidation` | nothing |
| Mathematics (pure) | `src/core/modulation/math.ts`: shaping, mapping spaces, accumulation, reachable range | parameter mapping only |
| Graph (pure) | `src/core/modulation/graph.ts`: discovery, traversal, validation, cycle detection, topological order, inactive connections | descriptors |
| Connections (pure) | `src/core/modulation/connection.ts`: defaults, IDs, sanitising/migration | — |
| Commands | `addModulation`, `removeModulation`, `updateModulation` in `src/core/patch/commands.ts` | the above |
| Compiler | `compileGraph` emits `modSourceOrder` and `modConnections` (grouped by source, in dependency order) and `PlanIndex.modIndex` | graph |
| **Runtime** (audio thread) | `src/audio/modulation/ModulationRuntime.ts` | math, `ModuleParams` accumulators, `ModulatorKernel`s |
| Sources | `src/modules/modulators/{agitation,control,peak}` (descriptor, kernel, view) | the kernel contract only |
| UI | `src/ui/modulation/` (handles, wires, bands, editor, destination lists) | store actions, engine telemetry |

The runtime is independent of React, the UI, module DSP and audio connection logic (the boundary check enforces it: `audio/modulation` is audio-thread code and UI code can't import it). The engine talks to it through `ModulationHost` (sample rate, modulator factory, fault callback) and `ModHostModule` (a module's id, type, seed, `ModuleParams`, bypass amount), and calls only `apply(plan, hosts)`, `update(connection)`, `run(frames)`, `command()` and `reset()`.

### 7.1 Polyadic instances
A **source** (a modulator module) owns shared parameters, read once per step in `beginStep`. A **connection** owns an **instance**: the kernel's state from `createConnectionState(seed, lane, {phase, rateScale})` (PRNG, trajectory, phase, envelope stage), plus runtime-owned state: per-connection smoothing, fade gain and the resolved mapping (space, span, curve, clip, absolute range). One Agitation feeding five parameters runs five trajectories, each with its own PRNG stream seeded from the connection's seed (`hash(connection ID, patch master seed)`), so trajectories are reproducible after a reload. Destination-specific settings live on the connection: amount, polarity, invert, offset, curve, mapping, mode, clip range, smoothing, enabled, **phase** and **rate ×**. Changing a source parameter changes every instance; changing a connection setting changes only that one.

Lifecycle: instances are matched by connection ID on every plan, so edits elsewhere never reset them. New connections fade in and removed ones fade out over 20 ms from their last value; disabling and bypassing the source fade too. Settings edits arrive as `mod/update` (no recompilation; state kept).

### 7.2 Contribution of one connection
```
s0  = tickConnection(state)                    native −1..1 (bipolar) or 0..1 (unipolar), once per quantum
s1  = polarity conversion; invert → −s (bipolar) or 1 − s (unipolar)
s2  = curve(s1)                                linear | bend |s|^(2^(3·k)) | stepped (n levels)
relative:  x = clip(amount · s2 + offset, rangeMin, rangeMax) · span      (span from the mapping)
absolute:  t = lerp(rangeMin, rangeMax, unipolar(s2)), weight |amount|
y   = one-pole(x or t, smoothingMs)            per connection
out = y · fadeGain · (1 − sourceBypass)
```
Mappings (relative mode): **parameter** (the destination's own domain and span: octaves for frequency/time/rate, dB for gain, physical units for pan/phase, normalised for the rest), **normalised** (fader position, amount 1 = full range), **linear** (physical units, amount 1 = max − min), **log** (octaves, amount 1 = log2(max/min); refused for ranges through zero).

### 7.3 Accumulation and the effective value
Each parameter has accumulators (`ModuleParams.contrib`, `accNorm`, `accLin`, `accOct`, `absSum`, `absW`), zeroed at the start of every modulation pass. Contributions are **summed within each space**, so connection order never matters. The modulated value is then:
1. base = nominal, or the weighted mean of absolute targets (with total weight w < 1, blended with the nominal: `(Σ wᵢtᵢ + (1 − w)·n) / max(1, w)`);
2. + Σ parameter-domain contributions; 3. + Σ normalised; 4. + Σ linear; 5. × 2^(Σ octaves);
6. the parameter's range policy: **clamp** (exact bounds), **wrap** or **fold** (phase, position); discrete values quantised.
The result is then smoothed by the parameter's own smoother like any nominal change. **Discrete** parameters (enum, integer, boolean) are summed continuously and quantised with ±0.6-step hysteresis, so a modulator hovering at a boundary doesn't chatter.

### 7.4 Evaluation order and modulating modulators
Per render quantum the engine calls `modulation.run()` **before** any parameter update or audio kernel:
1. clear the accumulators of every destination module;
2. for each modulator in `modSourceOrder` (topological order of the modulation graph): update its own parameters (which already include this quantum's contributions from upstream modulators), `beginStep`, then tick and accumulate each of its connections;
3. the engine then updates every other module's parameters and runs the audio graph.
Because sources are ordered by their dependencies, a chain Control → Agitation.rate → Gen.freq resolves in one quantum with no recursion. A modulator's parameters are ordinary `ParamSpec`s, so they're discovered and modulated like any other.

### 7.5 Validation and cycle prevention [Ref §13.8]
`validateModConnection` (pure, run by the commands, the patch loader and the UI's assign highlighting) refuses, with a user-facing message: unknown source or destination, a source that isn't a modulator, a parameter that isn't modulatable, self-modulation, log mapping on a range through zero, and **cycles**: the dependency graph has an edge source → target only when the target is a modulator; before adding A → B the validator searches for a path B ⇝ A and reports the loop (`Agitation 1 → Agitation 2 → Agitation 1`). Cycles therefore can't be created. A hand-edited file that contains one is loaded with the closing connection set aside and a warning; the compiler also excludes any connection that can't run (`inactiveModConnections`) before ordering, so evaluation can never recurse. Connections whose parameter disappears (Gen's component count lowered) stay in the patch, are listed as inactive with the reason, and come back with the parameter.

### 7.6 Real-time evaluation and performance
Sources tick at control rate (once per quantum: 375 Hz at 48 kHz). Audio-rate destinations (frequency, gain, pan, scan…) get per-sample buffers interpolated across the quantum: linearly, or geometrically for log-domain parameters (one `pow` per quantum, then multiplies), after one closed-form smoother step, so modulation never produces stair steps. `run()` allocates nothing; per connection per quantum it costs one tick and a few multiply-adds. Measured in Node (one core, 48 kHz, Gen + Gain + Agitation): 0 connections 37 µs per quantum; 100 → 93 µs; 400 → 115 µs; 1,000 → 198 µs (7.4% of real time). Main-thread traffic: only structural edits recompile; amount drags send `mod/update` messages (coalesced into one undo step); telemetry adds `modActivity` (every modulated parameter's effective value) and `modConnValues` (every connection's output) at 30 Hz.

### 7.7 Visualisation data path [Ref §10.7, §13.10]
The UI draws only what the engine reports: the glowing dot on a modulated control is the effective value from `modActivity`; editor and destination-list meters show `modConnValues`. The reachable band is computed on the main thread with the same maths (`modulationRange`).

**Source views (M3B).** Each source also runs a **preview instance** (seeded from the module, connected to nothing), ticked once per quantum after `beginStep`. Its values since the last report are sent as `modSourceHist` (about 12 per report at 30 Hz, so the scope has quantum resolution, ~2.7 ms); the AudioEngine keeps the last 1,024 per modulator (`getModSourceHistory`). Each connection's native value (`modConnRaw`) drives the destination trails, and `sourceStats` (up to four values per source) feeds Peak's input meter and trigger flash. All drawing happens on the shared animation frame from these copies; the audio thread only fills small preallocated buffers.

### 7.7b Sources' audio and event inputs (M3B)
- **Sidechain:** a modulator with input ports (Peak's `trig`, role `sidechain`, so auto-routing ignores it) gets a `ModulatorSidechain` DSP stand-in in the audio graph; its `process()` hands the input bus to the source's `processSidechain`. The analysis acts at the next modulation pass (one quantum later).
- **Module events:** after each module runs, the engine passes its emitted events to `ModulationRuntime.moduleEvents()`, which delivers them to every source whose config `listen` names that module (filtered by `listenEvent`). Modules declare their events in `ModuleDescriptor.events` (Play: `loop-wrap`, `play-stop`), which the UI lists.
- **Run-time polarity:** a source's `nativePolarity` is read after every `beginStep`, so Control's Polarity parameter changes how connections convert its value; the descriptor's `polarityParam` tells the UI which parameter decides it.

### 7.8 Not yet implemented (documented, not simplified away)
- **Per-channel instances** (`perChannel`): the flag is stored; per-lane values arrive with the multichannel milestone (M6).
- **True audio-rate sources** (`renderConnection`): every source is control-rate with interpolation.
- **Exact trajectory resume** after a reload: instances restart from their seeds (reproducible, but not continued). Kernels already implement `serializeConnectionState`.
- **Combine policies** other than sum (max, multiply, crossfade) [Ref §13.5 "future"].
- Peak's audio-sidechain, module-event and modulation-threshold triggers (see DSP_NOTES §12).

## 8. Multichannel [Spec §11; Ref §1.4, §17] ✅ M6 (see §27 for what was built)

- **Engine bus width N**, set per patch: presets 1, 2, 4, 6, 8, 16, 24, 32, or any value from 1 to 32.
- `AudioWorkletNode({ outputChannelCount: [N] })`, with `channelInterpretation: 'discrete'` everywhere.
- **Hardware output** M = `destination.maxChannelCount` (often 2). If N > M, the patch's `outputMap` folds N to M (default rule `fold` with 1/√k compensation) or uses an explicit matrix. The UI always shows the mapping, so channels are never dropped silently [Ref §17.3]. Setting `destination.channelCount = M` with `channelInterpretation = 'discrete'` stops the browser from applying its own speaker down-mix.
- **Hardware input** K channels (getUserMedia, usually ≤ 2 in Chromium) map to N through `inputMap`.
- **Module channel behaviour** (`ChannelBehavior`): `per-lane` kernels (Comb, Time lanes, Band, Pitch) run an independent DSP lane per channel and support channel-variant parameters. `multichannel` kernels (Gen distribution, Gain balance) deliberately mix across lanes. Ports narrower than N (sidechains) use the declared expansion and reduction rules.
- **Spread and distribution:** modules with internal voices (Gen components, Time taps, Comb lines) place each voice at a continuous position on the lane ring, with equal-power panning between adjacent lanes. That gives one distribution model from mono to 32 lanes [Spec §11].
- **Recording** taps the N-lane bus *before* the output map, so an 8-lane patch records 8 discrete channels even on stereo hardware.
- **Channel palette:** a fixed, colour-blind-aware 32-colour sequence used by meters, wires and visualisers.

---

## 9. Safety and fault containment [Spec §15; Ref §1.5, §19]

- **Per-module guard.** Each `kernel.process` call is wrapped in try/catch. After the call, a cheap check of each output bus (summed absolute value, non-finite test) catches NaN or Infinity. A faulted kernel's output is replaced with silence, the module is auto-bypassed with a fade, and a `module/fault` report goes to the UI. The rest of the patch keeps running. An exception that escapes `process()` would otherwise kill the AudioWorkletNode permanently.
- **Output stage** (after the N→M map): DC blocker (one-pole high-pass at about 5 Hz, toggleable) → master gain → mute → look-ahead-free peak limiter (instant attack, ceiling −1 dBFS default, on by default and user-switchable) → final hard clip at ±1 with NaN scrubbing.
- **Panic** (`Esc` and a toolbar button) uses two independent paths. (1) The main thread sets the **safety GainNode** (between the engine node and the destination) to 0 at `currentTime`, which works even if the worklet has stalled. (2) The engine zeroes its output from the next quantum and calls every kernel's `reset()` (clearing delay lines and feedback memory). Releasing panic fades both back in. Morph cancellation joins in M5.
- **Feedback safety:** in-module feedback paths (Time, Comb) use bounded gain plus saturation, and Comb derives feedback from a decay time, which guarantees |g| < 1. Graph feedback edges are gain-capped and saturated (§6.5).
- **CPU:** `process()` duration is measured with `performance.now()` where the worklet scope exposes it, or otherwise by sampling `Date.now()` over many quanta, and reported as load. (Whether the worklet scope exposes `performance` is verified in M1.) Above 90% sustained, the UI warns and offers to bypass the heaviest module (per-module timing is sampled 1 in 16 quanta).

---

## 10. Storage [Spec §13; types in `src/types/storage.ts`] ✅ M5 (see §26 for what was built)

IndexedDB `atelier-field`, stores: `patches`, `patchHistory`, `assets`, `assetPeaks`, `recordings`, `recordingChunks`, `prefs`.

- **Patches** are JSON documents (`PatchDocument`) with `format`, `schemaVersion`, timestamps, audio settings, graph, snapshots, seeds and asset refs. Unknown fields are kept in `extra`. Migrations run n → n+1 step by step. The pre-migration original is stored in `patchHistory` before an upgraded copy is saved.
- **Autosave:** debounced (2 s after the last edit, and at most every 30 s while editing continuously) to the current patch, plus a rolling backup in `patchHistory` (keep 20 per patch).
- **Assets** are keyed by the SHA-256 of the original file bytes, so several Play instances and patches share one stored file [Ref §3.2]. Decoded PCM is never stored. Files are re-decoded at the running context's sample rate when a patch loads. A missing asset shows a relink prompt; relinking matches by hash first, then by filename.
- **Export:** a `.field.json` file (patch only), or a `.field.zip` bundle (patch plus audio) written with a small built-in uncompressed ZIP writer, so there's no dependency.
- `navigator.storage.persist()` is requested on first save so the browser doesn't evict data.

---

## 11. Snapshots, randomisation, morphing [Spec §12; Ref §14–16] ✅ M5 (see §26; the morph differs from this plan)

- **Module snapshot:** config, parameters, kernel state (requested from the engine with `state/request`), and copies of the modulation connections targeting the module.
- **Patch snapshot:** a full graph copy plus the channel configuration.
- **Randomiser** (pure, in `core/patch`): a seeded PRNG plus an intensity of 0–1. For each parameter allowed by its `ParamRandomization`, minus user exclusions, it draws in the normalised domain around the current value (±maxDeviation × intensity) within the optional sub-range. Enums skip excluded options. A module's descriptor can override this with `randomize()`; Gen, for example, keeps the total amplitude sane and favours interesting ratios. Modulation randomisation varies amount, offset and polarity, and can add or remove connections only to valid, acyclic targets.
- **Morph** is planned on the main thread and executed in the audio thread (`morph/start`, or `morph/position` for a manual slider):
  - continuous parameters interpolate in the normalised domain, so log stays log and dB stays dB
  - discrete, enum and boolean parameters follow their `MorphBehavior` (step at start, midpoint or end)
  - **incompatible states** [Ref §15.4]: modules present only in the target are inserted at the start with their output edges fading in over the morph; modules present only in the source fade out and are removed at the end; config changes such as Gen component count switch at the midpoint with a kernel crossfade. Modulation connections that differ fade their amount to or from 0. A morph never creates an invalid graph: the target graph is validated before the morph starts, and if it's invalid the morph is refused with the reason.

---

## 12. Recording [Spec §14; Ref §18]

The `RecorderTap` in the runtime copies the N-lane pre-output-map bus into preallocated chunk buffers of about 1 second each, then transfers each chunk to the main thread. There, chunks are appended to IndexedDB `recordingChunks` immediately, so RAM stays flat for long takes. WAV export streams the chunks through an encoder (16-bit, 24-bit or 32-bit float) into a Blob. Above the 4 GB RIFF limit, it writes RF64. Pause stops appending chunks without stopping the tap. A recording can be re-imported as an asset and dropped into a new Play module. Recording never blocks audio: if the main thread falls behind, chunks queue in the port, and the tap reports an overrun (and marks a gap) rather than stalling.

---

## 13. Audio I/O [Spec §3G]

- `AudioContext({ latencyHint: 'interactive' })` is created on the first user gesture (Start Audio).
- **Output device:** `AudioContext.setSinkId()` where supported (Chromium). Otherwise the system default, with a note in the UI.
- **Input:** `getUserMedia({ audio: { deviceId, echoCancellation: false, noiseSuppression: false, autoGainControl: false, channelCount: { ideal: K } } })` → MediaStreamAudioSourceNode → engine node input.
- **Meters:** input and output peak/RMS per lane, clip latches, limiter reduction.
- **Context sample rate** is chosen by the browser and device. It's shown in the UI, and recordings use it.

---

## 14. UI architecture [Spec §16–20]

- **PatchStore:** a framework-agnostic store holding an immutable `PatchDocument`. `dispatch(command)` returns a new document. Commands are typed (`insertModule`, `setParam`, `connectMod`, …).
- **Undo/redo:** history of documents with structural sharing (cheap, since the document is small JSON). Continuous gestures coalesce into one entry. Limit of 200 entries.
- **EngineSync** subscribes to the store and diffs old against new document. A pure parameter change becomes `param/set`. A modulation-connection edit becomes `mod/update`. A structural change is recompiled and sent as `graph/apply`.
- **React** reads the store through `useSyncExternalStore` selectors. High-rate data (meters, scopes, modulation activity) never enters React state. The **TelemetryHub** holds the latest frames in typed arrays, and canvas components read them in a shared `requestAnimationFrame` loop (≤ 60 fps, and only when visible).
- **Workspace:** a horizontal module chain (the primary focus) with an SVG wire overlay. Audio wires and modulation wires use distinct colours and styles. A "show all modulation" toggle is bound to `M`.
- **Controls:** a shared `ParamControl` reads the `ParamSpec`. It supports drag, Shift for fine adjustment, wheel, double-click to reset, typed entry, and a modulation ring showing nominal versus live effective value. Pointer Events give touch support through the same code.
- **Panels:** module library (+), patch browser, audio configuration, recording, help.

---

## 15. Build, deploy, worklet loading [Spec §21]

- **Vite** with `base = process.env.BASE_PATH ?? '/'`. The GitHub Actions workflow sets `/<repo>/`.
- **Worklet (changed in M1A):** a small custom Vite plugin (`build/vite-plugin-audio-worklet.ts`) replaces the planned `?worker&url` import. Code imports `virtual:atelier-worklet/engine` and gets a URL string.
  - *Build:* esbuild bundles the worklet entry and its whole import graph into **one self-contained ES module** (`build/bundle-worklet.ts`), emitted as `assets/engine.worklet-<hash>.js`. The URL is prefixed with the configured `base`.
  - *Dev:* the URL points at `${base}@atelier-worklet/engine.js`, which a middleware re-bundles on each request. Editing any file in the worklet's import graph triggers a full page reload (worklets can't be hot-swapped).
  - *Why:* AudioWorkletGlobalScope can't resolve imports at runtime and has no dynamic `import()`. Vite's worker pipeline serves workers unbundled in dev, so a single-file bundle in both modes is the dependable path. The bundler rejects output containing `import()`.
  - *Verified:* the bundle has no imports (unit test), runs in a simulated worklet scope (unit test), and loads in Chromium from `/atelier-field/assets/…` under a server that 404s every root path (browser test). The Vite plugin itself (dev middleware and asset emission) could not be run in the build environment, so it's the first thing to check with `npm run dev` and `npm run build`.
- There's no router: it's a single page with no deep links, so there are no 404 issues on Pages.
- **Offline:** a small hand-written service worker (Milestone 8) precaches the built assets. Nothing loads from a CDN.

---

## 16. What each module needs from the architecture

| Module | Requirement [Ref] | Architectural answer |
|---|---|---|
| Gen | ≥ 8 components, configurable count [§2.2] | config-dependent `params(config)`, indexed parameter IDs |
| Gen | Ratio relative to a reference component, serialisable [§2.4] | the reference index is an enum parameter per component; references must point to a lower-numbered component, so reference chains can't cycle |
| Gen | Audio-rate FM and AM [§2.8–2.9] | internal component→component FM/AM at true audio rate inside the kernel, an optional `fm` sidechain audio input, and audio-rate parameter buffers for external modulators |
| Gen | Component channel distribution [§2.10] | spread model (§8): component position parameters |
| Play | Several instances share one asset [§3.2] | AssetTable plus `attachAsset`; no per-instance copies |
| Play | Scrub, loop and position jumps without clicks [§3.3–3.7] | the kernel uses two read heads and crossfades on jumps; `module/command` for transport |
| Play | Waveform view that never touches audio [§3.8] | peaks computed at import (main thread), stored in `assetPeaks`; the play head comes from telemetry |
| Band | FFT size changes without destabilising [§4.3] | `configure()` builds the new STFT in parallel; the kernel crossfades old and new outputs, aligned for latency |
| Band, Pitch | Latency [§4.8, §5.2] | `latencyFrames`, used for dry-path alignment and reported in the UI |
| Time, Comb | Bounded but expressive feedback [§6.5, §8.4] | in-kernel saturating feedback; Comb feedback derived from decay time |
| Viz | Analysis without excessive traffic [§9.2] | analysis telemetry streams with rate caps and transferred frames; the spectrogram history lives in the UI canvas, not the engine |
| Agitation | Independent per-destination trajectories, reproducible [§10.2, §10.5] | `ModulatorKernel` connection states with per-connection seeds |
| Control | Per-destination mapping and scaling [§11.2] | every mapping lives on the connection (curve, amount, offset, range, smoothing, mode) |
| Peak | Triggers from user, audio, module events and other modulators [§12.4] | EventBus plus `TriggerSourceRef` config plus a sidechain port; no polling |
| All | Serialisable state [§20.3] | `serializeState/restoreState` plus `state/request` |
| All | Containment [§1.5] | runtime guard (§9) |

---

## 17. Browser limitations that shape the design

1. **Autoplay policy:** an AudioContext can only start after a user gesture, so the app shows a Start Audio gate.
2. **No SharedArrayBuffer on GitHub Pages** (no COOP/COEP headers). Everything uses message passing (D8). The `coi-serviceworker` workaround exists but is fragile, so it's deferred.
3. **One audio thread per AudioContext.** All modules share one CPU core's real-time budget (about 2.67 ms per 128 frames at 48 kHz). Heavy modules (Band at large FFT sizes, Pitch in vocoder mode) must be measured and budgeted.
4. **Fixed 128-frame render quantum.** The control rate is therefore about 375 Hz at 48 kHz, and audio-triggered modulation has a 128-frame delay (§6.4).
5. **32 channels per AudioNode** in Chromium, and hardware outputs are often 2. Discrete multichannel output needs a multichannel interface, and on macOS sometimes an aggregate device.
6. **Device selection:** `setSinkId` is Chromium-only. Input `channelCount` is often capped at 2. Browser input DSP (echo cancellation, AGC, noise suppression) must be disabled explicitly.
7. **Decoding:** `decodeAudioData` resamples to the context rate. Chromium and Firefox **do not decode AIFF**, so a small built-in AIFF/AIFF-C (uncompressed PCM) parser is planned. FLAC decodes in Chromium.
8. **Memory:** decoded audio is float32 at the context rate (10 minutes of stereo at 48 kHz is about 230 MB). There's no streaming decode for arbitrary files. Very large files are limited by tab memory, so the UI warns above a size threshold.
9. **Exceptions in `process()` kill the node permanently,** hence the per-module guard (§9).
10. **GC pauses on the audio thread** cause dropouts, hence the strict no-allocation rule in process paths and preallocated event and telemetry buffers.
11. **Background tabs:** `requestAnimationFrame` stops and timers are throttled, but audio continues. Nothing audio-critical runs on main-thread timers.
12. **Storage eviction:** IndexedDB is best-effort unless `storage.persist()` is granted. Quotas vary by browser.
13. **MediaRecorder only produces compressed formats,** so recording uses the worklet tap (§12).
14. **Worklet scope restrictions:** no DOM, no `fetch`, no dynamic `import()`, and limited `TextDecoder` availability. DSP code may use only ECMAScript built-ins.
15. **Safari and Firefox** are secondary targets. Chromium is primary [Spec §2].

---

## 18. Risk assessment

| Risk | Severity | Mitigation | Validated in |
|---|---|---|---|
| Single-thread CPU budget with Band, Pitch, many modulation instances and 16+ lanes | High | per-module timing, quality and size options, k-rate modulation, preallocation, benchmarks in TESTING.md | M1 (runtime benchmark harness), M4 |
| Glitch-free graph edits (edge crossfades, kernel reuse, allocation during apply) | High | diff by ID; heavy allocations (FFT, long delay buffers) spread over successive quanta through a pending-init queue if measured spikes require it | M1, M2 |
| Polyadic modulation correctness and cost (N sources × M connections × lanes) | High | per-connection state structs in flat arrays; tests for independence, determinism and accumulation | M3 |
| Pitch quality in real time | High | three modes (time-domain granular, phase vocoder, single-sideband frequency shift), honest docs | M4 |
| Band FFT-size transitions and latency alignment | Medium | parallel STFT crossfade; latency reporting | M4 |
| Discrete multichannel hardware output | Medium | always-visible output map; record the full N-lane bus regardless of hardware | M6 |
| Long recordings and memory | Medium | chunked to IndexedDB; streamed WAV export; RF64 | M7 |
| Large samples and memory | Medium | single shared decode; peak overviews; warnings | M2 |
| Undo/redo staying coherent with engine state | Medium | the engine is a pure function of the document plus kernel state; every undo is a document diff through EngineSync | M1 |
| Dense UI on touch screens | Medium | Pointer Events, larger hit targets on coarse pointers, a single-module focus view on narrow screens | M8 |
| AudioWorklet bundling under a GitHub Pages subpath | Low–Medium | `?worker&url`; e2e tests run under a non-root base | M1 |
| Naming: "Atelier" is the name of GRM's commercial product | Low | the working title follows the reference document; an original name before any public release | — |

---

## 19. Planned deviations from the Reference (to be confirmed during implementation)

| Area | Reference | Plan | Reason |
|---|---|---|---|
| Gen ratio references | reference to "a reference component" | the reference must be a lower-numbered component | prevents reference cycles in a serialisable way |
| Modulated modulator parameters | §13.7 | resolved once per source (shared by all of its instances) | follows §10.6 (source parameters shared). Per-instance variants would be an extension. |
| Audio-triggered modulation | not specified | 128-frame (one quantum) latency | keeps audio and modulation graphs independent (§6.4) |
| AIFF | "where supported" | built-in PCM AIFF/AIFF-C parser for Chromium and Firefox; compressed AIFF-C not supported | browser decoders lack AIFF |

Each deviation will be re-recorded in DSP_NOTES.md or PROJECT_STATUS.md when it's implemented.

---

## 20. Milestone 1A: what was built

### 20.1 Engine API (`src/audio/engine/AudioEngine.ts`)
State machine: `uninitialized → initializing → running ⇄ suspended`, `running → stopping → stopped → running`, any state → `closed` (shutdown; init again allowed), and `error` (load failure, ready timeout, processor crash).

| Method | Behaviour |
|---|---|
| `init()` | creates the AudioContext, loads the worklet URL, picks M hardware lanes (`min(max(N,2), device max, 32)`; destination set to discrete when M > 2), builds node → safety gain → destination, waits for `ready` (5 s timeout), then sends telemetry subscription, output config and any queued graph. Idempotent. |
| `start()` | init if needed, transport fade-in, `resume()`. |
| `stop()` | transport fade-out with kernel reset, wait for `transport/stopped` (500 ms cap, so a hung worklet can't block), `suspend()`. |
| `suspend()` / `resume()` | immediate context suspend and resume, state preserved. |
| `shutdown()` | disconnects, stops input tracks, closes the context. |
| `setGraph(graph)` | compiles (validation errors are returned, never sent) and sends `graph/apply`. Callable before init. |
| `setParam(module, param, value)` | index fast path; sanitised value returned. |
| `setBypass`, `sendModuleCommand`, `setChannels`, `setChannelMaps` | as named |
| `setOutput({gainDb, mute, limiter, dcBlock})` | clamped and sent |
| `panic()` / `releasePanic()` | two-path silence (§9) |
| `enableInput(deviceId?)` / `disableInput()` / `listDevices()` / `setOutputDevice(id)` | hardware I/O; input processing disabled |
| `subscribe` / `getStatus` / `onTelemetry` / `onReport` | status store (React `useSyncExternalStore`-compatible), meter stream, raw reports |

The Web Audio objects sit behind `AudioPlatform` (`platform.ts`), so the lifecycle is unit-tested with a fake platform whose port is looped back to a real `EngineRuntime`.

### 20.2 Runtime details settled during implementation
- **Edge crossfades:** every edge carries a linear gain ramp. New edges start at 0, removed edges fade to 0 and are then dropped, and modules with no remaining edges are disposed. A changed edge (same ID, different endpoints) is a fade-out plus a fade-in.
- **Ordering during crossfades:** processing order is a Kahn sort over the union of live and fading edges. When a reorder makes that union cyclic, a *fading-out* edge is dropped from the sort, so it reads its source's previous quantum for the rest of its fade.
- **Bus-width changes:** a structural gate fades the output (8 ms), the runtime reallocates every bus and calls `kernel.configure()`, then fades back in.
- **Transport gate:** `engine/transport` lets `stop()` fade before suspending, so stopping doesn't click.
- **Fault guard:** try/catch around `process()`, plus a non-finite check on every output bus. A faulted module is replaced by input pass-through (or silence for generators) and reported once. The worklet wrapper has its own catch-all, so the node never dies.
- **Parameters:** `ModuleParams` holds nominal, contribution, modulated and effective values. Smoothing kinds are linear (physical units), exponential (log2 domain for octave-domain parameters, so glides are even in pitch), slew, and none. Settled values equal the modulated value exactly. Audio-rate parameters fill per-sample buffers only while moving.
- **Auto-chain:** `autoChain()` routes the visual order left to right. A mid-chain generator is *summed* with the upstream signal. Chain edges carry a `chain:` ID prefix, so explicit edges (input monitor, future feedback and sidechain) survive re-chaining.

### 20.3 Findings
- In the tested Chromium build, **`performance.now()` is not available in AudioWorkletGlobalScope**. CPU load therefore falls back to `Date.now()` (1 ms resolution against a ≈2.7–2.9 ms quantum). The smoothed average is statistically meaningful at moderate loads but coarse at low loads, and the UI labels it "coarse timer". A better load measure (for example, counting quanta against wall-clock drift) is noted for the performance milestone.
- Folding N identical lanes into fewer hardware lanes with the power-preserving rule raises amplitude (8 identical lanes → stereo is +6 dB). That's correct for uncorrelated material; the limiter protects against correlated cases. The fold rule stays user-selectable in M6.

---

## 21. Milestone 1B: graph, modules, workspace

### 21.1 Data flow
```
UI gesture → actions.ts → pure command (core/patch/commands.ts) → PatchStore.commit (undo step, coalesced per gesture)
          → EngineSync diff → AudioEngine.setParam | setBypass | setChannels | setGraph (compile, then crossfaded apply)
          → autosave (IndexedDB, debounced 800 ms)
```
Commands are pure (`PatchDocument → PatchDocument`), validate the resulting graph, and throw `CommandError` with a user-facing message. That makes them trivially testable and gives undo/redo for free: history holds whole immutable documents with structural sharing.

### 21.2 Engine sync: cheapest sufficient update
| Change | Sent |
|---|---|
| parameter values only | `param/set` per changed value (no recompile, no crossfade) |
| bypass only | `module/bypass` (crossfaded in the runtime) |
| bus width | `setChannels` (runtime fades, reallocates, fades in) |
| modules, order, type, config or connections | `setGraph` → new revision → edge crossfades; kernels keep their state by module ID |
| names, collapse, patch metadata | nothing |

The structure key covers module IDs, types and configs plus the connection list, so undo of any edit takes the same paths.

### 21.3 Routing: automatic and manual
- **Auto-route on (default):** connections between main ports are derived from left-to-right order (`autoChain`). A processor receives every signal arriving from the left; a generator placed mid-chain is *summed* with the upstream signal. Auto edges carry a `chain:` ID prefix and are regenerated after every structural edit. **Manual connections are kept alongside**, and the chain never duplicates a pair the user connected by hand. If a manual connection makes the derived chain cyclic, turning auto-route on is refused with the loop named.
- **Removing an auto connection** switches the patch to manual routing: every remaining auto edge becomes an ordinary manual edge, so nothing else changes audibly, and a notice says so. It's undoable.
- **Manual routing:** insertion adds an unconnected module; moving a card changes only its position; duplicating copies the module's connections (a parallel path).
- Connection IDs are deterministic from endpoints, so re-chaining keeps the IDs of unchanged connections and only real changes crossfade.

### 21.4 Validation
Connect attempts are validated by the same code the engine compiler uses: port existence and direction, duplicates, self-loops, and cycles (Kahn sort plus DFS path, reported as "Gain 1 → Gain 2"). While a connection is being made, the workspace computes `canConnect` for every port once per gesture: legal targets glow, illegal ones dim, and their tooltip says why.

### 21.5 Serialisation and restoration
JSON `atelier-field/patch`, schema 1, pretty-printed. `parsePatch` runs the migrations, then restores modules through their descriptors (migrate → sanitise config → resolve parameters). Anything it can't use is kept, not dropped: unknown top-level fields go to `extra`, unknown module types to `extra.unsupportedModules` (with their connections), unknown parameters to `module.extra.unknownParams`, and connections invalidating the graph to `extra.unsupportedConnections`, each with a warning. A restored patch compiles to the identical plan and renders bit-identical audio (tested).

### 21.6 Workspace UI
- **Layout:** IN node → [slot] → card → [slot] → … → OUT node, in one horizontally scrolling row. Below 640 px the row becomes a column of full-width cards, wires are hidden, and the connections list is the routing view.
- **Layers:** wires (SVG, bottom) → insert slots → cards and IO nodes → ports. Slots ignore the pointer except for their "+" button, and become drop targets only while a module is dragged (`body.dragging-module`), so wires in the gaps stay clickable.
- **Wires:** neighbouring forward wires cross the gap directly. Any wire spanning a card (backward or long-forward) is routed beneath the row in its own lane. Positions are measured from `[data-port]` elements and re-measured on graph change and on ResizeObserver or window resize.
- **Meters:** the runtime now reports each module's main-output peak per lane with every telemetry message (tagged with the plan revision). One shared `requestAnimationFrame` loop draws all card meters; meter data never enters React state.
- **Views:** each module may provide `view.tsx` (Gen: component tiles plus the selected component; Gain: gains, channel shaping and per-channel trims for the current bus width). Other modules fall back to `GenericView`, which renders every parameter from its spec.

### 21.7 Boundary rules (enforced)
`src/app/**` now follows the UI rule as well: it may import the engine facade and core, never DSP, runtime or kernels. The kernel registry is imported only by the worklet bundle.

## 22. Milestone 2A: Gen, Play, Gain, Time

- **Assets (main thread):** `src/app/assets.ts` (AssetManager) owns import (hash → IndexedDB → decode → peaks → `engine.loadAsset`, which transfers the buffers) and keeps the engine in step with the patch: on every patch change and every new engine generation it (re)loads each referenced asset, marking unstored ones *missing*. Peaks are cached in IndexedDB (`assetPeaks`) and in memory; the decoded audio exists only in the engine.
- **Binding:** `setModuleAsset` writes `module.assets[slot] = {assetId, fileName}` and keeps `doc.assets` (AssetRefs with metadata) deduplicated and pruned. Because EngineSync's structure key includes `module.assets`, a binding change recompiles; `compileGraph` resolves asset IDs to runtime indices through the engine, and the runtime calls `attachAsset` only when a module's index changes.
- **Module services:** `ModuleViewProps.services` gives views commands (`engine.sendModuleCommand`), telemetry scalars, levels, asset state and file loading, without importing the engine into module code. Play's transport and scrubbing are commands; everything continuous is a parameter (modulation-ready).
- **Randomisation:** `src/core/patch/randomize.ts` (pure, seeded mulberry32): a descriptor's `randomize` strategy if present, else spec-driven (normalised-domain steps for continuous parameters, random allowed values for enums/integers/booleans), honouring `randomization.enabled`, user exclusions and intensity.
- **New code:** `src/modules/generators/play/`, `src/modules/processors/time/`, `src/audio/io/aiff.ts` (UI side, not audio thread), `src/core/assets/peaks.ts`, `src/ui/visualization/DbMeter.tsx`.

## 23. Milestone 3: modulation engine

See §7 for the design as built. Files added: `src/core/modulation/{math,graph,connection}.ts`, `src/audio/modulation/ModulationRuntime.ts`, `src/modules/modulators/{agitation,control,peak}/`, `src/ui/modulation/*`, `src/ui/panels/ErrorBoundary.tsx`; test patches in `tests/fixtures/`. Changed: `ModuleParams` (accumulators, interpolation, hysteresis), `EngineRuntime` (runs the modulation pass, routes modulator commands, telemetry), `compileGraph` (modulation order), `EngineSync` (`updateModulation` fast path), `AudioEngine` (`updateModulation`, `getModulatedValue`, `getModConnValue`), `ParamField` (modulation target and band), the patch loader (validated modulation).

## 24. Milestone 3B: modulation sources

Agitation (Randomness, Range, Shape on the output, Seed with reproducible per-destination seeding and Restart), Control (mapping curves, polarity, offset, shared smoothing) and Peak (peak level, ignore mode, audio-sidechain, module-event and Trig-in triggers, per-destination probability) as described in DSP_NOTES §10–12. Engine additions (§7.7, §7.7b): preview instance and source telemetry, sidechain stand-in, module-event routing, run-time polarity. New UI: `SourceScope` (source trajectory plus destination trails), Control's macro fader, output meter and response curve, and Peak's contour, activity scope, input meter and trigger-source panel. Parameter lists are append-only, so earlier patches load unchanged.

## 25. Milestone 4: Band, Pitch, Comb, Viz

- **Shared DSP:** `src/audio/dsp/fft.ts` (radix-2 FFT, windows, a WOLA `Stft` with exact reconstruction for any window, latency N) and `src/audio/dsp/pv.ts` (phase-vocoder remapping with identity phase locking), used by Band and Pitch.
- **Analysis frames:** the protocol's `analysis` report now carries `moduleId`; the UI subscribes with `analysis/subscribe {moduleId, on}` (reference-counted in `AudioEngine.subscribeAnalysis`, renewed after an engine restart). The runtime gives each kernel's `writeTelemetry` a sink whose `analysis` flag says whether anyone is looking, and posts frames (transferred) only for subscribed modules. Views get `services.subscribeAnalysis()` / `services.analysis(key)`; `ui/visualization/useAnalysis.ts` subscribes per mount and draws on the shared animation frame only when a new frame arrives.
- **Latency:** Band and Pitch (spectral) report `latencyFrames` and align their own dry paths. The engine does **not** yet compensate latency between parallel paths (two branches with different latencies mixed together will be offset).
- **UI fixes found while testing:** the module library is a fixed-position, scrolling panel (with 13 module types it was clipped by the workspace scroller); a card's parameter grid can no longer be widened by its content (`grid-template-columns: minmax(0, 1fr)`).

## 26. Milestone 5: patches, snapshots, randomisation, morphing

### 26.1 Patch format (schema 2)
`PATCH_SCHEMA_VERSION` = 2 (`src/types/patch.ts`). New since schema 1:
- `meta` with `description`, `tags`, `revision`. The revision goes up by one with every explicit Save; autosaves leave it alone.
- `random` holds the randomisation state: `masterSeed`, `reproducible`, `lastSeed`, `intensity`, `locked` (per module: parameter IDs), `skipModules`, and `modulation` (`vary`, `add`).
- `settings` adds `morphCurve` (linear, smooth, exponential) and `morphMode` (once, pingpong, wander). `morphDurationMs` is clamped to 0–600 s.
- Module snapshots can carry `assets` (the audio file bound at capture time). Snapshots of both kinds can carry `extra`, for data this version couldn't use.

**Migration** is one step per version (0 → 1 → 2) in `serialize.ts`. Fields an older file lacks get their defaults, and fields a step doesn't know stay where they were.

**Validation:**
- Patch snapshots are restored with the same `restoreGraph` as the main graph. Unknown modules and invalid connections are set aside in the snapshot's `extra`, with a warning.
- Module snapshots are checked against their module type. A snapshot of another type is set aside in the module's `extra.unsupportedSnapshots`, and unknown parameters go to the snapshot's `extra.unknownParams`.
- Asset refs and settings are sanitised.
- Nothing is silently dropped. Set-aside data is written back out on save.

### 26.2 Storage (`src/storage/`)
- **`kv.ts`** is a small key-value backend interface. `idbBackend` implements it with IndexedDB; `memoryBackend` is the test double.
- **`PatchLibrary`** (`library.ts`):
  - `patches` stores `{id, summary, json}`. The summary (name, dates, revision, tags, module types, counts) lets the browser list patches without parsing them.
  - `patchHistory` is keyed by `[patchId, savedAt]` and keeps the newest 20 per patch. Entry reasons: save, autosave, pre-migration, before-restore, import, deleted.
  - A stored older-schema patch is upgraded on load. The original text goes to history first, then the upgraded copy is written.
  - Delete leaves a "deleted" backup and returns the record, so the browser can offer Undo.
  - Restore backs up the version it replaces.
  - An import whose ID is already taken gets a new ID, so both patches are kept.
- **Bundles** (`bundle.ts`, `zip.ts`):
  - A `.field.zip` contains `manifest.json`, `patch.json`, `README.txt` and `audio/<id>-<name>`, with the original bytes, uncompressed.
  - The reader also accepts deflated archives (re-zipped by another tool) through `DecompressionStream`.
  - Asset IDs are content hashes, so imported audio resolves to the same IDs without rewriting the patch.
  - Files that weren't stored on the exporting machine are listed in the manifest as `missing`.

### 26.3 LibraryController (`src/app/library.ts`)
- **Open patch:** remembers which patch is open (`prefs.library.current`). On first run it moves the pre-M5 session autosave into the library.
- **Autosave:**
  - 2 s after the last change, and at least every 30 s while changes keep coming.
  - Twice as long while a morph runs: commits carry a `transient` hint.
  - No write when nothing changed.
  - A history backup at most every 10 minutes of autosaving.
  - Writes are asynchronous IndexedDB transactions on the main thread. The audio thread never waits for them.
  - Errors are reported once, and the top bar shows "not saved".
- **Leaving the page:** on page hide, pending changes are flushed. A synchronous copy also goes to `localStorage` (`rescue()`), because an IndexedDB write started while a tab closes may not finish. The next start merges that copy into the library if it is newer.
- **Explicit actions:** save (revision and backup), create, open (flushes the current patch first), rename, duplicate, delete (with Undo), version history and restore, JSON and bundle export, import (JSON or bundle). After an open or import, any audio that isn't stored is reported.

### 26.4 Snapshots (`src/core/patch/snapshots.ts`)
Snapshots are pure commands over `PatchDocument`, like the M1B commands. Every capture, recall and edit is an undo step.
- **Module snapshot:** captures config, parameters, module state (`ModuleInstance.state`), audio-file bindings, and copies of the modulation connections that target the module.
  - Recall replaces all of these.
  - Connections whose modulator is gone, or that would now form a cycle, are skipped with a warning.
  - Rename, duplicate, update (overwrite with the current state) and delete are available.
  - Export writes a small `atelier-field/module-snapshot` JSON file. It imports into any module of the same type, with its connections re-pointed at that module.
- **Patch snapshot:** a full copy of the graph (modules, parameters, configs, audio and modulation connections) plus the bus width.
  - Module snapshot lists are not nested inside it. On recall, each module keeps its own list.
  - Rename, duplicate, update, reorder and delete are available. "Export" writes the snapshot as a patch of its own.
  - Recall validates the graph first, so a snapshot that would be invalid is refused.
- Asset references used only by snapshots are kept (`referencedAssetIds`), so recalling a snapshot can rebind its file.

### 26.5 Randomisation (`src/core/patch/randomize.ts`, `randomTools.ts`, `src/modules/strategies/randomize.ts`)
- **Seeds:**
  - Each pass has one seed. Each module draws from `hash(moduleId, seed)`, so a module's result doesn't depend on the other modules or their order.
  - The same seed from the same state gives the same result.
  - Each pass records its seed as `random.lastSeed`.
- **Strategies:** each module has its own. A strategy proposes a fresh, sensible suggestion per parameter, and the tools blend it with the current value by the intensity, in the parameter's own domain (octaves, dB or control position). Discrete choices change with a probability that grows with intensity. Constraints are kept true:
  - Time: lowcut stays below hicut / 2, and feedback stays below runaway except occasionally at high intensity.
  - Play: the loop end stays after its start.
  - Comb: many voices get shorter decays.
  - Band: only one or two spectral moves per pass.
  - Pitch: snaps to musical, just and "outside" intervals.

  Levels and output gains are never proposed, so randomising explores sound rather than loudness. Viz isn't randomised. Gen keeps its M2A strategy.
- **Constraints:** per-module parameter locks, modules skipped from patch randomisation, the intensity setting, and "selected parameters only". Selecting a parameter randomises it even when its spec excludes it by default, such as a gain.
- **Modulation:** "vary" moves amount (±0.5 × intensity, keeping the sign below 0.7 intensity), offset and polarity, and keeps every source and target. "Add" gives each modulator a chance of one new connection to an eligible, unlocked parameter of an included module. Each new connection is validated (no cycles) and starts modest (|amount| 0.1–0.4).
- Each pass is one undo step.

### 26.6 Morphing (`src/core/patch/morph.ts`, `src/app/morph.ts`)
- **Plan:** `planMorph(from, to)` validates both states (module types, audio graph, every modulation connection) and refuses with a reason if either is invalid. For each module present on both sides with the same type, it lists the differing parameters as lanes:
  - mapped parameters move in the normalised domain: frequency and time geometrically, gain in dB, linear parameters linearly, power-mapped parameters along the control
  - discrete, enum and integer parameters follow `ParamSpec.morph` (step at start, midpoint or end)
  - **gated levels** (`ModuleDescriptor.morphGates`: Gen component on + amp, Time tap on + level, Gain mute + trim): the switch stays open for the whole morph, and the level fades from or to silence, so a component that turns on fades in instead of appearing at one instant.
- **Structural differences** (modules added or removed, config, audio connections, bus width, modulation connections present on one side only) switch once, at the midpoint.
  - Before the switch every evaluated state has the source structure; after it, the target structure. Parameters of modules on both sides keep gliding across the switch.
  - One-sided modulation connections fade their amount to 0 before the switch, or up from 0 after it.
  - The engine applies the switch with a crossfade of a quarter of the morph duration (30 ms to 2 s): modules leaving fade out, modules arriving fade in.
- **MorphController** (main thread):
  - Evaluates the plan about 60 times a second and commits each state through the PatchStore. EngineSync sends only changed parameters and modulation settings, and the engine's per-parameter smoothing (10–30 ms) joins the steps into continuous movement. The structural switch is the only graph change.
  - Ends: the current state, a patch snapshot, or a module snapshot ("morph this module to…").
  - Controls: slider (`scrub`); play with a duration, a curve, and the modes once, ping-pong and wander. Wander is an endless walk through the patch snapshots, choosing the next one with the patch seed.
  - Undo: each run is one undo step, and slider moves are another.
  - Any other change to the patch stops a running morph, as does Esc.
- *Difference from the plan in §11:* the morph runs on the main thread, not in the audio thread (`morph/start`). The engine's smoothing makes main-thread steps continuous. Being on the main thread keeps every intermediate state a normal, valid, undoable document, and it reuses the existing sync path. The cost: a busy main thread, or a hidden tab with throttled timers, makes the morph step more coarsely; it can't click, because parameter smoothing remains. Also unlike the plan, structural changes switch at the midpoint with a crossfade, instead of inserting target modules at the start.

### 26.7 UI
- **Top bar:**
  - patch name and save state (saved, unsaved, saving…, not saved), Save (Ctrl+S), Patches and States
  - States shows the morph's progress while one runs
  - New, Export and Import moved into the patch browser
- **Patch browser** (side panel):
  - New, Import… (.json or .zip), Export JSON, Export + audio
  - description and tags for the open patch, and search (names, tags, descriptions, module types)
  - per patch: open, rename, duplicate, json, zip, history (restore) and delete (confirm, then Undo)
- **States panel:**
  - *States & morph:* capture, recall, morph →, A/B, rename, duplicate, update, reorder, export and delete; the morph block with A, B, the position slider, play/stop, duration, curve, mode and a summary of what will change
  - *Module:* module snapshots (with import/export and morph →), the parameter list with locks and selection, "⚄ Module", "⚄ Selected" and "skip in patch"
  - *Randomise:* intensity, seed (blank = new each time; reuse the last seed), patch and modulation-only randomisation, modulation vary/add, and which modules take part
- Notices can carry an action (used for Undo after a delete).

## 27. Milestone 6: configurable discrete multichannel

### 27.1 Channel model
- **Bus:** N discrete channels (1–32), set per patch. Presets are mono, stereo, quad, 6, 8, 16, 24 and 32, and any width in between can be typed. No speaker layout is implied anywhere. Channels are numbered, coloured from a fixed 32-colour sequence (`ui/channels.ts`) and optionally named (`audio.labels`).
- **Hardware outputs:** `audio.outputs` is a number, or null for automatic: the bus width, at least 2, at most what the device offers.
  - The worklet node is created once, as wide as the device (`destination.maxChannelCount`, at most 32).
  - The number of outputs in use is a runtime setting (`output/channels`), and `destination.channelCount` is set to it with discrete interpretation.
  - So changing outputs never rebuilds the node, never re-sends audio files, and never interrupts the sound. Node lanes beyond the count in use are written as silence.
- **Maps:** the bus → outputs and hardware input → bus maps (`audio.outputMap` / `inputMap`) are either rules or an explicit matrix.
  - Expansion rules: duplicate, distribute, direct. Reduction rules: fold (1/√k), average, sum.
  - Maps are now validated on load (a malformed one resets with a warning) and synced to the engine (`EngineSync` → `setChannelMaps`). Before M6 they were stored but never applied.
  - The rules never leave a channel unrouted. A matrix can, and the UI then names the channels that reach nothing.
- **Schema 3:** adds `audio.outputs`, `audio.labels`, `ModuleInstance.lanes` (per-channel offsets), `ModuleSnapshot.lanes` and `ModConnection.lanes` (channel selection). Migration 2 → 3 fills the defaults. Per-channel data for parameters a module doesn't vary per channel is set aside in `extra.unknownLanes`, with a warning.

### 27.2 Per-channel parameters (engine)
- **Declaration:** `ModuleDescriptor.channelParams(id)` lists the parameters a kernel reads per channel, and it is the single source of truth for the UI, validation, the compiler and the runtime:
  - Gen: gain
  - Time: time, feedback, mix, gain
  - Band: freq, width, in/out gain, tilt, shift, stretch, blur, stripe phase, mix, gain
  - Pitch: transpose, fine, ratio, shift, mix, gain
  - Comb: freq, decay, damping, structure, mix, gain
  - Channels: gain, mix
- **`ModuleParams` per-channel layer:**
  - Lane slots are allocated only for parameters in use, and never inside `process()`.
  - Static **offsets** are in normalised units (−1..1 of the control's travel).
  - **Lane accumulators** take channel-scoped modulation.
  - Per quantum, each active lane's value is recomputed with its additions. Its difference from the shared modulated value (in log2 for octave-domain parameters, otherwise physical units) is smoothed over ~8 ms and applied on top of the shared smoothed value.
  - `laneValue(i, lane)` gives that per-quantum value. `buffer(i, lane)` gives a per-sample buffer interpolated across the quantum: multiplicative for log parameters, additive otherwise, clamped to the range.
  - Parameters with no per-channel activity cost nothing extra.
- **Kernels** read those parameters inside their lane loop. Notes per module:
  - Time: the delay clock (tape glide, jump crossfade) is shared, so per-channel time is a scale of that clock.
  - Band: the gain curve is rebuilt per lane only when a curve parameter differs per channel.
  - Pitch: the ratio and shift are set per lane before each lane runs.
- **Commands and sync:** `setLaneOffsets` (refused for parameters not varied per channel) → `EngineSync` → `AudioEngine.setLaneOffsets` → `param/lanes`, which needs no recompile. Offsets also travel in the compiled plan (`CompiledModule.lanes`). Module snapshots capture offsets, and morphs interpolate them linearly per channel.

### 27.3 Channel-scoped modulation
- `ModConnection.lanes` limits a connection to selected channels; null means all channels, acting on the shared value as before.
- `perChannel` gives each channel its own instance of the modulator: its own seed (`seed ^ hash(channel)`), phase and timing, so with Agitation each channel follows its own random path. The modulator interface already passes `lane` to `createConnectionState`.
- **Runtime:** a scoped connection writes the per-lane accumulators of the selected lanes instead of the shared ones, with its own per-lane smoothing and a shared fade gain. `#refreshLaneTargets` tells each destination which parameters receive scoped modulation, and clears the ones that no longer do.
- Scope only applies to parameters the destination reads per channel. Elsewhere the connection acts on the shared value, so nothing is silently lost.

### 27.4 Channels module (new)
`src/modules/processors/channels/`: explicit mapping inside the graph, a utility added beyond the Module Reference's list. It works in four stages:
1. **Fold:** the N bus lanes go to K sources (Inputs), where bus lane i joins source i mod K using fold, average or sum. Every lane reaches a source.
2. **Place:** the sources go onto the first M lanes (Outputs) by one of four layouts: ring (spaced by Spread), duplicate, distribute or direct. Lanes ≥ M are silent.
3. **Rotate:** a continuous, audio-rate, modulatable rotation with equal-power crossfades, wrapping around the M lanes.
4. **Output:** per-channel gain and mix.

The placement is evaluated per quantum and interpolated per sample. Placement math lives in `placement.ts`, a pure module used by both the kernel and the view, which draws the source × output grid and live input/output levels per channel.

The four layouts cover these mappings:
- mono → stereo or many
- stereo → mono, stereo or many
- many → stereo
- many → many
- moving distributions

### 27.5 UI
- **Top bar:** a quick bus selector, and an "N→M" button that opens the **Channels panel**. The panel has:
  - bus presets and a custom width
  - outputs (auto or a number, with what the device offers)
  - live output activity
  - the bus → outputs and input → bus maps (rules with a plain-language summary, or a click-to-edit matrix, with unrouted channels named)
  - channel labels with colours
- **Module cards:** a collapsed "per channel ▸" line. Opened, it shows the parameter, one bar per channel (drag to set, double-click to reset), the patterns ramp, alternate, random, solo and invert, a depth and a focus channel. Bars show the value each channel actually gets.
- **Modulation connection editor:** channel chips (all, or a selection) and "independent per channel", shown only for per-channel destinations on buses wider than 1.
- **Visualisation:**
  - module meters were already per channel
  - Viz shows up to 16 channels side by side and isolates any of 1–32
  - the Channels module shows levels per channel
- **Test hook:** `__atelierEngineOn(platform, channels)` creates a second engine on a supplied platform (an OfflineAudioContext), so the browser test can verify the real worklet above the sound card's channel count.

## 28. Milestone 7: recording, WAV export, audio files

### 28.1 Capture (audio thread)
`src/audio/recording/capture.ts`: a `CaptureTap` owned by the runtime and called once per quantum after the output stage (`#captureQuantum`). It only reads engine buffers, so recording cannot change what is heard (tested bit-exact).
- **Sources:**
  - `output`: the hardware output as heard (after the map, volume, limiter and final clip)
  - `bus`: all N bus channels, before the output map and master volume
  - `module`: one module's output, by plan index
- **No allocation:** the main thread allocates a pool of chunk buffers (~3 s, 4096 frames each, planar) and transfers them in with `record/start`. Full buffers go back as `record/chunk` (transferred). The main thread copies each one out and returns it at once (`record/buffer`). With no free buffer, frames are counted as `dropped` and reported, never allocated.
- **Commands:** `record/pause` stops capturing (pauses are not in the file). `record/stop` flushes the partial chunk and answers `record/stopped {totalFrames, dropped}`.
- **No SharedArrayBuffer:** GitHub Pages can't send the COOP/COEP headers it needs, so chunks travel by transferable message instead.

### 28.2 Recorder (main thread)
`src/app/recorder.ts`: the state machine, idle → starting → recording ⇄ paused → stopping → idle.
- **Starting:** Record starts the audio when it isn't running, so recording begins at once. The UI only reads `getStatus()`; the time display updates by animation frame, never through React state.
- **Staging:** chunks are copied into a ~2 s planar staging buffer, which is written to IndexedDB as one chunk on an ordered promise chain. Memory stays at the pool plus one stage, whatever the length.
- **Metadata:** peak per channel, samples over 0 dBFS, frames, source, and the patch name and ID.
- **Failures:**
  - Metadata is saved every 5 s. Recordings left "recording" by a closed tab become "recovered" on the next start, keeping every stored chunk.
  - A failed write (quota) or a backlog of more than 20 s stops recording and keeps what was stored.
- **Management:** rename, notes, tags, delete, export, and `toAsset` (a 32-bit float WAV at the recorded rate, imported once and remembered as `assetId`).

### 28.3 Storage
`src/storage/recordings.ts`:
- `recordings` holds metadata.
- `recordingChunks` is keyed `[id, index]`; each value is `{frames, data: Blob}` of planar 32-bit float.
- Reading back is a chunk-at-a-time async generator.

Recordings are always kept as 32-bit float at the context rate, so any export format can be made later without loss.

### 28.4 WAV export
- **`wav.ts`:**
  - Headers per the RIFF/WAVE spec:
    - PCM (1) for 16-bit mono or stereo
    - `WAVE_FORMAT_EXTENSIBLE` for 24-bit or more than 2 channels, with valid bits and `dwChannelMask = 0` (discrete channels, no speaker positions)
    - IEEE float (3), or extensible with the float sub-format, plus the required `fact` chunk
  - TPDF dither for 16-bit; PCM clipping is counted. A pad byte is added for odd data lengths, and data beyond the 4 GiB RIFF limit is refused with a reason.
  - `parseWav` validates files: RIFF size, block align, byte rate, data length and the `fact` frame count.
- **`resample.ts`:** streaming Kaiser-windowed sinc (β = 9, 32 zero crossings, cutoff 0.95 × the lower Nyquist). History carries across chunks; output length is exactly floor(N × out / in), with error around −110 dB.
- **`export.ts`:** reads chunks, optionally resamples, selects channels, encodes, and writes to a sink.
  - The download sink wraps each encoded part in a Blob as it is made, so large files can live outside the JS heap.
  - "Save as…" (File System Access, Chrome/Edge) streams straight to disk.
  - The header's frame count is always honoured; a short recovered source is padded with silence.

### 28.5 Audio files
`AssetManager` gains `list`, `renameStored`, `remove` and listeners.
- **Commands:**
  - `relinkAsset(doc, oldId, ref)` replaces every reference in modules, module snapshots, patch snapshots and the asset list.
  - `renameAssetRef` renames a file as the patch shows it.
- **Actions:** `relinkAsset(oldId, file)`, `renameAssetRef`, and `loadIntoPlay(ref, moduleId?)`, which uses the first Play module or inserts one at the start.
- Files are still content-addressed (SHA-256), so a recording or file imported twice is stored once. Patch bundles (M5) carry the files alongside patches.

### 28.6 UI
- **Top bar:**
  - **● Rec** records at once (Shift+R toggles).
  - While recording, a pulsing indicator shows the time, with pause and stop.
  - **Audio** opens the Audio panel.
- **Audio panel, Recordings tab:**
  - source (output, bus, or any module), name, Record / Pause / Stop
  - time, per-channel peaks, warnings (over 0 dBFS, dropped frames, storage backlog) and estimated storage time left
  - export settings (16/24-bit PCM or 32-bit float, recorded rate or 44.1, 48, 88.2 or 96 kHz, 16-bit dither)
  - every recording with download, save as…, listen (16-bit preview of the first two channels), → Play, rename, notes and tags, and delete with confirmation
- **Audio panel, Files tab:** import files, find and remove unused files (scans every saved patch), missing files with what uses them and relink, and every stored file with its uses, → Play, rename, download the original and delete.

## 29. Milestone 8: performance and reliability notes

### 29.1 Where the main-thread time goes
The audio runs on the audio thread and doesn't depend on the UI. The main thread's work while playing is:
- **telemetry** (~30 messages/s: levels, CPU, modulation values) and **analysis** (~29/s per open Viz or scope), each drawn on canvases in a `requestAnimationFrame` loop that touches the DOM directly, never through React state;
- **React renders** only for patch changes (one commit for the document, at most one more for wire geometry) and for status that people read (engine state, recorder, save state): ~4 commits/s while playing.

Measured numbers are in TESTING.md §17.

### 29.2 Rules that keep it that way
- **Never read layout inside a drawing loop.** Canvas size comes from `cssSize()` (`src/ui/size.ts`): measured once, then updated by one shared `ResizeObserver`. Reading `clientWidth` after a previous frame's style writes forces a synchronous layout per canvas per frame.
- **Callback refs that set state must be stable** (`useCallback`). An inline one is detached (`null`) and re-attached on every render; in the workspace that changed the wire layers' container twice per edit and re-ran all their measurements.
- **Measured geometry is compared before it's set** (`sameGeom`, `sameLines`): the wire layers re-measure after every patch change because any edit can move a port, but they only re-render when something actually moved.
- **Per-frame visuals write styles directly** (`el.style.width`, `transform`) from refs; they never go through `setState`.
- Audio-thread rules (no allocation in `process()`, preallocated buffers) are in DEVELOPMENT.md and unchanged.

### 29.3 Audio context lifecycle
| Situation | What happens |
|---|---|
| First click or Space | `start()` → `init()` creates the context, loads the worklet, builds the node at the device's maximum width, then resumes |
| Stop | 40 ms fade, kernels reset, context suspended (instant restart) |
| The browser suspends the context (another app takes the device, power saving, device change) | `onstatechange` → state `suspended`; the transport reads **Resume audio**; DSP state is kept |
| The browser closes the context | state `closed`; Start calls `shutdown()` and builds a new context (M8). Asset buffers are reloaded by `AssetManager` on the new engine. |
| Worklet fails to load or the processor crashes | state `error` with the message; Start retries from scratch |
| Panic | safety gain to 0 on the audio clock and kernels reset; stays silent until **release** (50 ms fade in), even across Stop/Start; a rebuilt context starts released |
| Hidden tab | audio and recording keep running; timers (autosave, morph) are throttled; the page flushes the patch on `pagehide`/`visibilitychange` |

### 29.4 Deployment
`vite.config.ts` takes `base` from `BASE_PATH`. The worklet plugin emits `assets/<name>.worklet-<hash>.js` and exports its URL as `base + fileName`, so the worklet loads from the subpath without runtime path logic. `scripts/check-dist.mjs` fails the CI job if `index.html` or the bundle points anywhere else.
