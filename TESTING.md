# TESTING

Status: **Milestone 1B: 138 automated tests pass** (unit 88, runtime 50), plus browser runs in Chromium (30 workspace checks and the 4 Playwright specs). This file also records results and performance observations.

## 1. Layers

| Layer | Runs in | Tool | Covers |
|---|---|---|---|
| **Unit** (`tests/unit`) ✅ | Node ≥ 22.18 | `node --test` with native TypeScript type-stripping; no framework dependency | parameter mapping, modulation maths, graph ops, validation and cycle detection, compiler, channel maps, patch serialisation and migration, snapshots, randomiser, morph planning, WAV encoder, DSP building blocks |
| **Runtime** (`tests/runtime`) ✅ | Node | `node --test` | the full `EngineRuntime` driven block by block with synthetic messages, with no browser. Graph apply, edge crossfades, bypass, modulation evaluation, fault containment, panic, recorder tap, every module kernel's audio behaviour |
| **Browser integration** (`tests/e2e`) | Chromium via Playwright | `@playwright/test` | real AudioWorklet loading under a non-root base path, OfflineAudioContext renders through the real worklet bundle, IndexedDB persistence, file import and decoding, UI smoke test |
| **Listening** | a human | the checklist below | things numbers can't catch: zipper noise, harshness, musical usefulness |

The runtime is pure TypeScript with no worklet globals, so roughly 90% of audio behaviour can be tested in Node, quickly and deterministically.

## 2. Signal assertion helpers (`tests/helpers/signal.ts`, implemented: peak, rms, mean, maxStep, estimateFrequency, assertFinite)

- `assertFinite(buf)`: no NaN or Infinity
- `assertNoDC(buf, tolerance)`: mean below tolerance over a window
- `assertPeakBelow(buf, dBFS)` and `assertNotClipping`
- `assertNotSilent(buf, minRmsDb)` and `assertSilent`
- `assertNoDiscontinuity(buf, maxStep)`: the first-difference outlier test, used across parameter jumps, graph edits, loop points and bypass toggles
- `estimateFrequency(buf, sr)`: zero-crossing and FFT peak with parabolic interpolation, for oscillator and pitch accuracy
- `spectrumOf(buf)`, `aliasEnergy(buf, f0, sr)`: band-limiting checks
- `crossCorrelation(a, b)`: latency measurement for Band and Pitch
- `renderRuntime(plan, seconds, messages[])`: drives the runtime and returns per-lane buffers

## 3. Required test matrix (from Spec §22 and each module's testing section in the Reference)

| Area | Tests |
|---|---|
| Engine | init and shutdown; apply plan; modify plan (insert, remove, reorder) with no discontinuity; bypass crossfade; stale-revision commands dropped; panic zeroes output within one quantum and resets state |
| Graph | validation; cycle rejection; feedback-edge acceptance and gain cap; topological order; port checks; channel-map resolution for every rule |
| Parameters | every mapping round-trips (n → p → n); display formatting; smoothing reaches the target in the specified time with no overshoot |
| Modulation | polyadic independence (12 connections from one Agitation give 12 distinct, uncorrelated trajectories); determinism with the same seeds; accumulation (relative sum, absolute mean); scaling, offset, polarity, invert; domain mapping (an octave span on frequency is a true octave); range clamps; per-connection smoothing; modulator-parameter modulation; cycle detection with path; serialisation of connection state |
| Gen | frequency accuracy (< 0.1 cent at 440 Hz); waveform shapes; aliasing (BLEP saw at 5 kHz/48 kHz has alias energy below −40 dB); FM sidebands at the predicted frequencies; AM depth; mute and solo; ratio references; headroom (32 components at full amplitude never exceed −1 dBFS before the limiter); randomiser constraints; serialisation; lane distribution |
| Play | load, play, pause, stop, reverse, rate; loop boundaries without clicks; scrub crossfades; shared asset across instances; large file (10 min) memory; relink missing asset; serialisation of position |
| Band | identity reconstruction error < −90 dB; window normalisation for every window; band gain accuracy; latency equals the reported value; FFT size change without discontinuity; CPU per lane per size |
| Pitch | ratio accuracy for each mode (measured peak frequency); continuous sweeps without clicks; reported latency; CPU |
| Time | delay accuracy; time changes in tape and jump modes; feedback > 1 stays bounded (peak < 0 dBFS over 60 s); feedback-filter response; multi-tap timing; memory budget |
| Gain | dB accuracy; ramp smoothness; per-lane gain; position law (equal power) |
| Comb | resonant peaks at k·f; T60 accuracy within ±10%; stability with maximum resonance and loud input |
| Viz | spectrum peak at the correct bin; meters match the reference RMS and peak; telemetry rate respects the cap |
| Peak | trigger and retrigger modes; stage timing within ±1 quantum; event-source triggering; sidechain threshold and hysteresis |
| Patch | round-trip serialisation (deep equality); migration v0 → v1 fixtures; unknown fields preserved; incompatible-version handling (never silently discards) |
| Snapshots and morph | create, recall, duplicate, delete; morph endpoints exact; log parameters interpolate geometrically; discrete step points; incompatible-snapshot transitions keep the graph valid |
| Recording | WAV headers (16, 24 and 32f, RF64); multichannel interleave; chunk streaming; re-import identity |
| Safety | limiter ceiling; DC blocker; NaN-injecting test kernel is quarantined while the rest of the patch keeps playing |

## 4. Test patches (`tests/fixtures/patches/`, planned)

`gen-only.json`, `gen-time-feedback.json`, `play-loop.json`, `polyadic-agitation-12.json`, `macro-control.json`, `peak-sidechain.json`, `band-sizes.json`, `pitch-modes.json`, `comb-noise.json`, `multichannel-8.json`, `migration-v0.json`, `stress-cpu.json`.

## 5. Manual browser test procedure (Milestone 1A)

Run it in Chrome with headphones or monitors at a **low volume**.

**A. Dev server**
1. `npm install`, then `npm run dev`, then open `http://localhost:5173/`.
2. The status shows `uninitialized`. Click **Start audio**. Expect state `running`, a sample rate (44100 or 48000), latency figures, `bus 2 → hardware 2`, and `revision 1 · applied 1` (2 under React StrictMode). You hear a quiet 220 Hz sine.
3. Open DevTools → Network. `@atelier-worklet/engine.js` loaded with status 200. The console has no errors.

**B. Parameters (listen for clicks and zipper noise; there should be none)**
4. Sweep **Frequency** quickly end to end: a smooth glide. Wheel over the slider: steps. Shift+wheel: fine steps. Double-click: back to 220 Hz.
5. Sweep **Level**: smooth. At the far left the readout shows `−∞ dB` and the sound is silent.
6. Switch **Waveform** sine ↔ noise: a short crossfade, no click.

**C. Graph**
7. **Remove from graph**: the sound fades out over about 15 ms, with no click. **Insert into graph**: it fades in.
8. **Bypass** on and off: a short fade both ways.
9. **Bus channels** 2 → 8 → 1 → 2: a brief dip, no click. The status shows the new bus width, and the meters always show 2 hardware lanes.

**D. Output and safety**
10. **Master** to +6 dB and Level to 0 dB: the meters sit at the ceiling (−1 dBFS), the red clip boxes latch (click the meter to clear), and nothing gets louder than the ceiling. Move **Limiter ceiling** down to −12: the level drops accordingly.
11. **Mute**: a fade to silence. Unmute: a fade back in.
12. Press **Esc** anywhere: instant silence, and the button becomes **Release panic**. Click it: a short fade-in.
13. Uncheck **Limiter**, keep master at 0 dB and Level −18: the sound is unchanged. (With the limiter off, only the final ±1 clip protects you, so keep levels low.) Re-check it.

**E. Lifecycle**
14. **Stop**: a fade-out, state `stopped`. **Start audio**: sound returns (oscillator phase restarts).
15. **Suspend**: an immediate freeze, state `suspended`. **Resume**: continues.
16. **Shut down**: state `closed`, silence. **Start audio** again: a fresh context, and sound returns.

**F. Input (use headphones)**
17. **Enable input**: the browser asks for microphone permission. The input meter moves with sound.
18. **Monitor input**: the input is heard through the output (watch for feedback). The monitor level slider changes it smoothly.
19. **List devices**: choose a different input, and in Chrome a different output device.

**G. GitHub Pages subpath**
20. `BASE_PATH=/combobulator/ npm run build && npx vite preview`, then open `http://localhost:4173/combobulator/` and repeat steps 2–3. The worklet URL is `/combobulator/assets/engine.worklet-<hash>.js`.

Automated equivalent: `npm run test:e2e` (tests/e2e/engine.spec.ts).

## 6. Performance observations

- Engine with one Test Signal, 2 lanes, in headless Chromium at 44.1 kHz: reported load about 1–3% (coarse `Date.now()` timer; see ARCHITECTURE §20.3).
- `performance.now()` is not exposed in Chromium's AudioWorkletGlobalScope in the tested build, so precise per-quantum timing needs another method (planned for the performance pass).
- The worklet bundle is 28 KB minified, with 16 source files inlined (M1A). At 1.0.0 it is 134 KB with 52 inputs.
- M8 measurements (React commits, forced layouts, message rates, engine load): §17.

## 7. Results log

| Date | Milestone | Unit | Runtime | E2E | Notes |
|---|---|---|---|---|---|
| 2026-11-30 | Prompt 0 | — | — | — | Strategy only. Interface typecheck passes; Node loads the `.ts` sources directly (type stripping verified). |
| 2026-11-30 | M1A | 50 ✅ | 24 ✅ | 24/24 checks ✅ (sandbox Chromium) | Unit: parameters 13, channels 6, graph 12, AudioEngine 18, worklet bundle 1 (= 50). Runtime: 24. The browser run used an esbuild build standing in for Vite (Vite could not be installed in the build environment), served under `/atelier-field/` with root paths returning 404. `tests/e2e/engine.spec.ts` encodes the same checks for `npm run test:e2e` but hasn't been run through @playwright/test yet. Bugs found and fixed by the tests: limiter release could overshoot the ceiling on sustained input; removed edges were dropped instead of faded and their module never disposed; log-domain smoothing settled 1 ulp off target. |
| 2026-11-30 | M1B | 88 ✅ | 50 ✅ | 30/30 workspace checks + 4/4 specs ✅ (sandbox Chromium) | New unit suites: commands 17, serialisation 11, store and sync 10. New runtime suites: Gen and Gain DSP 21, workspace integration 5. The repository specs (`tests/e2e/engine.spec.ts`, `workspace.spec.ts`) were run through a small stand-in for `@playwright/test`. Bugs found by the browser run: the wire layer measured before its container existed (no wires drawn); wire hit areas, then insert slots, covered the ports; wires behind cards were hidden. Test-design corrections: the Hann window masked triangle aliasing (switched to Blackman–Harris); the safety clip masked "headroom off" and narrow-pulse DC. |
| 2026-11-30 | M2A | 93 ✅ | 69 ✅ | 19/19 M2A checks + 30/30 workspace checks ✅ (sandbox Chromium) | New: `runtime/modules2a` (Play 9, Time 6, Gen 2, randomise 2), `unit/assets` (AIFF 2, WAV header, peaks, asset command). Bugs found by the tests: the feedback saturator compressed moderate levels (0.6 feedback measured as 0.31 per repeat; replaced with a sharper-knee curve); zero-intensity randomise drifted by float rounding; Play advanced before reading (one-sample offset). |

| 2026-11-30 | M3 | 110 ✅ | 86 ✅ | 26/26 modulation + 19/19 M2A + 30/30 workspace checks ✅ (sandbox Chromium) | New: `unit/modulation` (17: shaping, scaling, mapping spaces, domain-aware evaluation, accumulation, absolute mode, clipping and range policies, discrete values, reachable range, sanitising, commands, validation and cycles with path, traversal and order, inactive connections, serialisation, saved patches), `runtime/modulation` (17: the three test patches, independent random states/phases/trajectories, shared source parameters, destination-specific settings, fades, live updates keeping state, bypass, audio-rate interpolation, discrete hysteresis, 30 s stability, all Agitation modes, 400 connections). Bugs found: the live drag line read a cleared reference after a drop (crashed the workspace: fixed, and an error boundary added); a clamp at a log range edge returned 19999.99999 instead of 20000; a hand-made cycle disabled every modulator in it (now only the closing connection is excluded); per-sample `pow` at modulated log parameters (now one per quantum: about 2× faster). |

| 2026-11-30 | M3B | 110 ✅ | 104 ✅ | 18/18 modulator views + 26/26 modulation + 19/19 M2A + 30/30 workspace ✅ (sandbox Chromium) | New `runtime/modulators` (18): Agitation seed reproducibility (runs, Restart), seed change and free seed, all modes bounded/moving/aperiodic, Variability (interval spread), Randomness (step size), Shape, Range, Amplitude; Control curves, range/polarity/offset, shared smoothing, one macro on six destination kinds in their own units; Peak stages and level, retrigger modes, audio triggers (sensitivity, hysteresis, hold-off, off), module events, Trig in, modulated attack, per-destination probability; example patches. Bugs found: Peak's release was a full-scale rate (now time to zero); the audio trigger couldn't retrigger on hits closer than ~140 ms (now re-arms relative to the burst's peak) and then double-fired on a burst's tail (now needs a new 6 dB rise). |

| 2026-11-30 | M4 | 110 ✅ | 127 ✅ | 30/30 M4 + all earlier suites ✅ (sandbox Chromium) | New `runtime/processors4` (23): FFT inverse/Parseval; STFT exact reconstruction for 5 windows × 3 sizes; Band identity (exact, delayed N; coherent mix), selection, tilt, shift/stretch (frequency and level), freeze/release, gate both modes, modulated band sweep, analysis frames only when subscribed; Pitch granular and spectral transposition (pitch < 0.2%, level < 1.5 dB), SSB shift with image suppression, ratio × fine, modulated transpose, click-free mode switches, jitter, extreme ratios; Comb peaks (positive/negative), feedforward notches, T60, relationships, 20 s stability, fast delay/decay modulation, distribution and spread; Viz bit-exact pass-through, meter/spectrum/scope accuracy, channel modes and correlation, subscription and freeze, frame cost; all four: modulatable parameters, serialisation, duplicate, bypass; the example patch. Bugs found: STFT latency was N (not N − hop); granular pitch drifted 1.5% from grain handover phase jumps (fixed with correlation alignment); per-bin remapping lost 3.5 dB on upward shifts (fixed with phase locking); SSB sign; library clipped / under cards; card grid widened by content. |

| 2026-11-30 | M5 | 162 ✅ | 132 ✅ | 42/42 M5 + all earlier suites ✅ (sandbox Chromium) | New `unit/library` (21): storage round trip and summaries, list order, rename, duplicate, delete with backup and undo, history limit and reversible restore, migration of a stored schema-1 patch (original kept, unknown fields preserved, no double migration), import ID clash; autosave debounce, 30 s maximum wait, transient (morph) waits longer, skip when unchanged, written content, Save revision and backup, storage error reported once; legacy session moved into the library, reopen last patch; create/open (flushes first)/rename/duplicate/delete current/undo/last patch; version restore; JSON export/import round trip with snapshots, seeds and constraints; broken file; ZIP CRC and round trip, deflated archive from `zip`; bundle export and import restores audio under the same ID; JSON without audio keeps the reference and reports it; missing files listed in the manifest; unload rescue. New `unit/states` (31): module snapshot capture/recall incl. modulation, removed modulator skipped with warning, rename/duplicate/update/delete, export/import and refusals; patch snapshot recall (structure, channels, own lists kept), snapshot management and export as patch; snapshot schema validation (foreign/unknown data set aside and written back); settings clamping; snapshot-only asset references; randomise determinism, order independence, intensity scaling, locks/skips/levels, selected parameters, every strategy in range with constraints on 40 seeds (graph valid), modulation vary/add (valid, locks honoured), undo and seed recording; interpolation (geometric frequency/time, dB gain, linear, monotonic, exact ends), discrete steps, curves; plans (parameter-only, gated fade-in, structural switch once with valid states throughout, invalid states refused); MorphController (timed run, one undo step, no graph rebuilds; structural run rebuilds once with crossfade; scrub, ping-pong, stop; wander; user edit halts; module morph; impossible pair refused; run vs slider undo). New `runtime/morph` (5): gain morph glides evenly in dB without clicks; frequency sweep continuous; structural morph crossfades without a burst; full randomised patch morph finite; example patch wander legs. Bugs found: a slider move just before Play shared the morph's undo step (each run now has its own); a tab closed within the autosave delay could lose the last edits (localStorage rescue added). |

| 2026-12-01 | M6 | 170 ✅ | 156 ✅ | 31/31 M6 + all earlier suites ✅ (sandbox Chromium) | New `runtime/multichannel` (24): bus widths 1, 2, 4, 6, 8, 16, 32 with every channel discrete and addressable; expansion (duplicate, ring placement of a stereo pair); equal-power distribution; modulated rotation without clicks; folding 8 → 2 inside the graph (per-channel levels within 0.5 dB); output map fold and matrix; output count switch; per-channel gain (Gen), processing (Pitch shift, Comb tuning), live offset changes; channel-scoped modulation; independent per-channel instances (decorrelated, reproducible); scope on non-per-channel parameters; width transitions while playing; serialisation, migration, set-aside data; restoration renders identically; example patch. New `unit/multichannel` (6): placement power for every layout and width, map descriptions and unrouted detection, labels and colours, patterns, commands, snapshots/morph of offsets, engine sync. `unit/engine` +2: outputs follow the bus or the patch without rebuilding, stereo device cap. Browser: Chromium limits measured; the real worklet rendered at 1–32 channels offline. Bugs found: patch channel maps were never sent to the engine; per-channel modulation flags were written into an array that was being replaced (fixed: index after allocating). |

| 2026-12-01 | M7 | 198 ✅ | 161 ✅ | 28/28 M7 + all earlier suites ✅ (sandbox Chromium) | New `unit/recording` (28): WAV 16/24/32f × 1, 2, 6, 16 channels (header, layout, round trip); independent readers (Python `wave`, scipy, ffprobe); clipping, NaN, dither (deterministic, ~0.41 LSB), 4 GiB limit; resampling (exact length, ≈ −110 dB, chunk-size independent, no aliasing); streamed export equals one-shot; rate conversion, channel selection, padding; chunk storage, delete, recovery; recorder start (auto-starts audio), stop, duration, peaks, exact stored audio, buffers returned; pause; sources and labels; quota failure keeps what was stored; rename/notes/tags/delete; re-import as float WAV once; 1 h simulated recording and 1 h export with flat memory. New `runtime/recording` (5): recorded output bit-identical to what was heard through parameter and structural edits; bus and module sources; pause and stop; pool exhaustion counts dropped frames; recording doesn't change the sound. Bugs found: an older recordings-list refresh could finish after a newer one and show a stale list (fixed: latest wins); the live recording's row showed stale numbers (now 'recording…'). |

| 2026-12-01 | M8 | 198 ✅ | 161 ✅ | 240/240 checks in 9 browser suites ✅ (sandbox Chromium) | Release QA. Suites moved into the repository (`tests/browser/`, `npm run test:browser`) and run from there. New `m8-release` (23): Space and ? keys (and not while a control or text field has focus), assign mode by keyboard, suspend → Resume audio, closed context rebuilt, ≤ 3 commits per parameter change, wire layers don't re-render on unchanged layout, tile contrast, no failed requests under the subpath, no console errors. Audit (`audit.mjs`): accessible names, focus rings, contrast, sizes, overflow at four viewports, performance. Bugs found: an inline callback ref re-ran both wire layers on every edit (7 React commits per fader move, now 2); every canvas forced a layout per frame by reading its size (220 → 64 layouts/s); a context closed by the browser couldn't be restarted; assign mode had no keyboard path. |

## 8. What the M1A tests cover

| Requested area | Where |
|---|---|
| Engine initialisation logic | `unit/engine.test.ts`: init, idempotence, worklet URL, load failure, ready timeout, re-init after shutdown |
| Parameter metadata | `unit/parameters.test.ts`: structural validity of every registered parameter, required fields present |
| Parameter mapping | linear, log, power, dB, stepped round trips; modulation domains; range policies; formatting |
| Parameter updates | `runtime.test.ts`: smoothing (no steps), log-domain glide, exact settling, stale revisions dropped, sanitising; `engine.test.ts`: index fast path |
| Engine state | `engine.test.ts`: every transition including external context suspend and processor crash |
| Audio graph construction | `unit/graph.test.ts`: ops, autoChain, validation, cycles and feedback, compile order and indices; `runtime.test.ts`: routing, crossfaded edits, reorder, bypass, disposal |
| Worklet communication | `engine.test.ts` (loopback to a real runtime); `worklet-bundle.test.ts` (the real bundle in a simulated worklet scope); browser smoke run |
| Audio output checks | NaN/Inf (`assertFinite`), DC (blocker test), clipping (limiter and hard clip), silence (panic, mute, removal), discontinuities (`maxStep` on every edit) |

## 9. What the M1B tests cover

| Requested area | Where |
|---|---|
| Module insertion | `unit/commands` (position, naming, chaining, generator summing); `runtime/workspace` (live audio); browser (library) |
| Module removal | commands; workspace (no click, level); browser |
| Module duplication | commands (auto: series; manual: parallel copy of connections); workspace; browser |
| Module reordering | commands (auto vs manual semantics); workspace (continuous, order updated); browser (buttons and drag-and-drop) |
| Bypass | commands; store and sync (fast path); workspace (+6 dB, no click); browser |
| Connection creation | commands (manual, parallel, duplicate and loop refusal, `canConnect`); workspace (parallel sum level); browser (drag with live validity, click-to-connect) |
| Connection removal | commands (manual, auto → manual switch); workspace (silence, no click); browser (wire click plus Delete, × button, undo) |
| Graph validation | graph and commands (ports, direction, duplicates, self-loop, cycles with path, feedback cap); serialisation repair |
| Graph serialisation and restoration | `unit/serialize` (round trip, identical compiled plan, unknown data preserved, migration, newer versions, repair); `runtime/workspace` (bit-identical audio after restore); browser (reload restore, export/import) |
| Generator output | `runtime/modules`: frequency, waveform RMS, DC, aliasing against naive, noise spectra and seeding, amplitude, distribution, spread, headroom, click-free edits, phase offset, state |
| Gain processing | `runtime/modules`: bit-exact unity, dB accuracy, smoothing, per-channel trim and mute (with wrap), balance law, width, rotate, invert, mix |
| Audio while editing | `runtime/workspace`: every edit while rendering, with maxStep < 0.02 and levels as predicted |

### Manual listening checklist (M1B)
1. `npm run dev`, Start audio: a quiet 110 Hz tone (Gen → Gain).
2. In Gen, double-click tiles 2–4 to enable more components, change their waveforms and frequencies, and drag Spread. Listen for clicks: there should be none.
3. Insert a Gain between them and sweep its Gain fader quickly. Smooth.
4. Duplicate, move (◂ ▸ and by dragging the ⠿ grip onto a +), bypass and remove modules while the sound plays. Each change should glide, not click.
5. Drag from Gen's output port to OUT: the dry signal adds to the processed one. Click the new cyan wire, then press Delete.
6. Try Gain's output to its own input: refused, with a message.
7. Ctrl+Z repeatedly: every step undoes cleanly.
8. Reload the page: the patch returns. Export, then New, then Import: the patch returns.

## 10. Milestone 2A: coverage and test procedure

| Requested area | Where |
|---|---|
| Graph interaction | `runtime/modules2a` (Play → Time chains, shared assets), browser (insert, chain order, bypass) |
| Transitions | Play seek/restart/loop/reverse crossfades (maxStep bounds); Time tape/jump changes; Gen ratio following while the reference moves |
| Safety | Time 120% feedback for 30 s bounded and finite; decay after lowering; no faults with missing assets |
| Sample loading | `unit/assets` (AIFF 16/24-bit, sowt, fl32, refused ima4; WAV rate; peaks; asset command and save/load); browser (WAV and AIFF via the file input, metadata, IndexedDB restore after reload) |
| Delay stability | Time: sample-accurate delay, tap ratios and positions, feedback ratio per repeat, high-cut darkening, mix 0 = dry |
| Playback | sample-exact at speed 1; speeds 0.5/1/2; 24 kHz file at its own pitch; reverse; end-of-file stop; scrub while paused; mono → every lane, stereo kept |
| Bypass | M1B bypass tests apply to every module; browser toggles Time's bypass while playing |
| Parameter changes | Gen detune and ratio; Time time changes in both modes; randomise determinism, ranges, exclusions, intensity 0 |

### Manual test procedure (M2A)
Open https://j0yfm.github.io/combobulator/ (Ctrl+F5 after a deploy). Keep the volume low at first.
1. **Start audio.** The default patch (Gen → Gain) plays a quiet tone; Gain's dB meter moves and shows a reading.
2. **Gen.** Press ⚄ Random a few times: you hear different harmonic, inharmonic and cluster chords; Ctrl+Z steps back. Select tile 2, set *Follows* to C1 and change Ratio: it tracks component 1. Raise Detune: the chord beats and widens.
3. **Gain.** Drag Pan fully left and right: one side goes silent, the centre stays at full level, no clicks.
4. **Play.** From the library (+), insert Play at the start and remove Gen (or bypass it). Load a WAV, then an AIFF (button or drag a file onto the card). Check the metadata line, the waveform and the moving playhead.
   - ▶ ❚❚ ■ ⟲ work without clicks; ■ returns to the start marker.
   - Drag across the waveform while paused: you hear the scrub. Alt+drag sets a loop (amber), Shift+click moves the start marker, double-click seeks, the wheel zooms (+ − ↔ also).
   - Turn Loop on and shorten the loop to well under a second: the wraps are smooth; change X-fade to hear the difference.
   - Speed 0.25×–4× (pitch and duration together), Reverse (switches smoothly), Scan (moves the read point).
5. **Time.** Insert Time after Play. Change Time (tape mode glides with a pitch bend; jump mode changes without one). Turn up Feedback to 120% with Drive and Diffuse: it sustains and saturates but stays bounded; lower it and the tail dies away. Try Low/High cut, Cross (ping-pong) and the tap tiles (ratio, level, position, send).
6. **Bypass, duplicate, remove** each module while playing: no clicks. Press Esc at any time to silence everything.
7. **Reload the page** and start audio: the patch and the loaded file come back without reloading the file.

## 11. Milestone 3: modulation coverage and test procedure

| Requested test | Where |
|---|---|
| Source evaluation | runtime: every Agitation mode bounded and moving; Control and Peak values; Peak clock and Trigger |
| Scaling, polarity, mapping, normalisation | unit: shaping, scaling, mapping spaces, domain-aware evaluation; runtime: destination-specific settings |
| Accumulation | unit: sums per space, absolute blending; runtime: patch 2 (exact 2^(Σ) result, disabling one, mixed spaces) |
| Clipping | unit: clamp exact, wrap, fold, ±∞ and NaN; runtime: piled-up contributions stay at the range edge |
| Destination-specific state | runtime: patch 1, identical connections differ, phases (Peak clock), trajectories (rate ×), smoothing per connection |
| Source parameter changes | runtime: depth 0 silences every instance; rate change speeds every instance |
| Serialisation | unit: exact round trip, invalid set aside with warnings, old files get defaults; browser: restore after reload |
| Graph traversal, cycle detection | unit: order with dependencies, compiled grouping, cycle path; runtime: patch 3 order, hand-made cycle evaluates finitely |
| Modulator parameter modulation | runtime: patch 3 (Control → Agitation rate → Gen); browser: Agitation 2 → Agitation 1 |
| Stability | runtime: 30 s of 50 Hz agitate on five destinations; 400 connections in real time |

**Test patches** (`tests/fixtures/patches/`, load with Import): `m3-1-polyadic` (one Agitation → Gen frequency, spread, detune, Gain pan, gain), `m3-2-accumulation` (Control A + Control B + Agitation → Gen frequency), `m3-3-modulated-modulator` (Control → Agitation rate → Gen frequency).

### Manual test procedure (M3)
Open the site (Ctrl+F5 after a deploy), keep the volume low, press Start.
1. **Polyadic.** Import `m3-1-polyadic.field.json`. Hover the Agitation card: five dashed lines. Listen: pitch, stereo position and level wander *independently*. Open a band's ◈ and watch the live meters differ. Lower the Agitation's Rate: everything slows together.
2. **Create.** Insert Peak from the library. Drag its ◎ onto Gain's Mix: a band appears. Press Trigger: the level dips and recovers. Click ◎ and click three more controls; press Done. Change Rate × on one connection in the editor: that destination pulses at a different speed from the others.
3. **Editor.** On a band, open ◈ and try Invert, unipolar, Mapping (log on a frequency vs linear: linear sounds lopsided), Curve stepped (quantised steps), Clip, Smooth and Mode absolute (the fader no longer matters; the modulator sweeps the chosen range). Ctrl+Z undoes each change.
4. **Accumulation.** Import `m3-2-accumulation.field.json`. Gen's frequency is Control A (+1 octave) plus Control B (−½ octave). Move each Control's Value and watch the band and pitch combine; raise the Agitation's Depth to add motion around that point.
5. **Modulated modulator.** Import `m3-3-modulated-modulator.field.json`. Move the Control's Value: the Agitation's Rate band moves, and the pitch wandering speeds up.
6. **Cycles.** Try dragging the Agitation's ◎ onto the Control's Value: refused with "That would create a modulation loop…".
7. **Safety.** Bypass, duplicate and remove modulators while playing: no clicks; lines and bands update. Esc silences everything.

## 12. Milestone 3B: modulation sources — coverage and test procedure

| Requested test | Where (`runtime/modulators`) |
|---|---|
| Agitation trajectories | every mode bounded, moving, aperiodic |
| Seed reproducibility | identical traces across runs and after Restart; Seed change; Seed 0 free |
| Variability | interval coefficient of variation 0 at 0%, > 0.25 at 100% |
| Independent connections | per-destination traces uncorrelated (also in the example patch) |
| Control scaling, range, mapping | curve tests; min/max/inverted/polarity/offset; six destination kinds in octaves, dB, ms, Hz |
| Peak triggering | button, audio (sensitivity, hysteresis, hold-off), events, Trig in, clock with per-destination probability |
| Retrigger | restart drops to 0, legato continues, ignore keeps the running envelope |
| Envelope | stage timings, sustain, release from sustain, shape, peak level |
| Modulator parameter modulation | Control → Peak attack (rise time 20 → 160 ms) |
| Connection behaviour | example patches load cleanly, run finite; audio Peak follows the Pulse bursts one-for-one |

**Example patches** (`tests/fixtures/patches/`, load with Import): `m3b-1-agitation-field` (seeded Agitation, six destinations with their own rate, phase, smoothing), `m3b-2-macro` (one Control: pitch, level, delay time, delay tone, modulation rate, stepped playback rate), `m3b-3-peak-triggers` (a Pulse Peak makes Gen burst; a Peak follows those bursts from its Trig input; a Peak fires on Play's loop wraps once you load a file; a Peak fires from an Agitation through Trig in).

### Manual test procedure (M3B)
1. **Agitation.** Import `m3b-1-agitation-field`, Start. The scope shows the source (white) and six coloured trails that move differently. Change Mode, Randomness and Shape and watch the scope. Press Restart twice: the same movement replays (Seed 23). Set Seed to 0 and Restart: different every time. Set Range to positive: all trails stay above the centre line.
2. **Control.** Import `m3b-2-macro`. Drag the big Macro fader slowly: pitch rises, the delay shortens and darkens, the Agitation speeds up and Play's speed steps (load a file into Play to hear it). Try Mapping S-curve vs exponential and watch the curve; switch Polarity to bipolar (the centre becomes neutral) and add Offset.
3. **Peak.** Import `m3b-3-peak-triggers`. "Pulse" fires on its clock and makes Gen burst; "Peak (audio)" flashes with each burst; its meter shows the input against the yellow threshold line, so raise Sensitivity or Hold-off and hear it react. Load a short file into Play: "Peak (events)" flashes on each loop wrap. "Peak (Trig in)" fires when its Agitation rises. Try Retrigger restart / legato / ignore while pressing Trigger quickly.

## 13. Milestone 4: coverage and test procedure

| Requested test | Where (`runtime/processors4`, browser `e2e-m4`) |
|---|---|
| Spectral processing | Band selection, tilt, gate, freeze, shift, stretch (frequencies and levels) |
| FFT reconstruction | FFT round trip and Parseval; STFT exact for every window and size; Band identity exact |
| Spectral parameter modulation | Control sweeps Band's Freq: the tone falls out of the band; browser: Agitation → stripe phase |
| Pitch processing / modulation | granular, spectral, shift accuracy; Control → transpose; mode switches click-free |
| Comb stability / modulation | 20 s extreme settings; 10 s of fast Agitation on Freq and Decay |
| Analysis accuracy, channel analysis | Viz peak, RMS, spectrum peak and level, trigger; all/sum/side/single channel; correlation ±1 |
| Visualisation performance | frame cost < 3 ms (Node), frame size < 8 kB, draw ≈ 0.15 ms (browser), no frames while hidden or frozen |
| Bypass, serialisation | all four: bypass passes the dry signal; params and config round-trip; duplicate runs |

**Example patch:** `tests/fixtures/patches/m4-spectral-lab.field.json` (Gen saw + noise → Band with drifting stripes → Pitch spectral +7 st at 50% → stretched Comb → Viz spectrogram; a slow Agitation moves Band's frequency, Comb's frequency and Pitch's fine tuning).

### Manual test procedure (M4)
1. Import `m4-spectral-lab`, Start. Watch the Viz spectrogram; the Band stripes drift; the comb rings in a bell-like stretched series.
2. **Band:** drag across its display (left/right moves the band, up/down its gain); turn Out band down to −60; try Shift, Stretch, Blur, then Freeze while it plays and lower Gen's gain: the frozen spectrum sustains. Open Shaping: Gate −20 (thinning), Gate keeps quiet (residue), Diffuse. Change the FFT size and window.
3. **Pitch:** switch granular / spectral / shift on a sustained sound; Transpose ±12; Shift ±300 Hz in shift mode (bell-like, inharmonic); Grain and Jitter in granular.
4. **Comb:** Relation harmonic → odd → stretched; Decay 200 ms → 10 s; Polarity negative (hollow); Structure 0 (notches) → 1 (resonance); Distribute and Spread on headphones.
5. **Viz:** all five tabs; Channel sum / side / 1 / 2; Timebase and Trigger on the scope; Freeze; collapse the card (analysis stops) and expand it.
6. **Modulation:** drag an Agitation ◎ onto Band › Stripe phase, Pitch › Transpose, Comb › Freq; bypass, duplicate, remove and undo any of the four while playing.

## 14. Milestone 5: coverage and test procedure

| Requested test | Where (`unit/library`, `unit/states`, `runtime/morph`, browser `e2e-m5`) |
|---|---|
| Patch creation, saving, loading, deletion, duplication | library: save/list/load, rename/duplicate, delete + undo; controller create/open/delete current; browser: New, open, duplicate, delete + Undo |
| Patch import / export | JSON round trip (snapshots, seeds, constraints); broken file; ID clash; browser export → import; bundles |
| Autosave | debounce, max wait, transient, unchanged, content, errors, unload rescue; browser: one write per burst, content in IndexedDB, reload |
| Schema validation, migration | settings clamping, snapshot validation (set aside, written back); stored schema-1 migration with backup; schema-0 step-by-step; browser: schema-1 file upgraded |
| Snapshots, restoration | module and patch snapshots (capture, recall, edits, export/import), modulation restore and skipped connections; browser: recall, persistence after reload |
| Randomisation, seeds, constraints | determinism, order independence, intensity, locks, skips, levels, selected, strategy constraints, modulation vary/add; browser: locks hold, selected only, same seed same result |
| Morphing, parameter interpolation | interpolation per mapping, discrete steps, curves, gated levels; MorphController; audio continuity (runtime); browser: slider, timed run, ping-pong, Esc |
| Graph changes during morphing | structural plan: one switch, every state valid, shared modules keep gliding, modulation fades; one crossfaded rebuild; audio without a burst; browser: one graph change, no faults |
| Audio-file references | snapshot-only refs kept; bundle restores files under the same IDs; JSON without audio keeps the reference and reports it; manifest missing list |

**Example patch:** `tests/fixtures/patches/m5-evolving-states.field.json`: Gen → Band → Comb → Time with a slow Drift, three patch snapshots ("Dark drone", "Bright bells", "Under (adds Pitch)": the third removes Time and adds Pitch), two Comb module snapshots, morph set to wander over 8 s, Gen's fundamental locked against randomisation.

### Manual test procedure (M5)
1. **Patches:** open Patches. Import `m5-evolving-states.field.json`. Edit something: the top bar shows *unsaved*, then *saved* about 2 s later. Press Ctrl+S: revision 1, and the version appears under *history*. Add a description and tags; search for a tag. New, rename, duplicate; delete one and press **Undo** in the notice. Restore an earlier version from history.
2. **Reload** the page: the same patch opens with everything in place. Close the tab right after an edit and reopen it: the edit is still there.
3. **States & morph:** Start audio. Press **▶ morph** (mode wander): the patch drifts between the three states, 8 s each; the move into "Under" removes Time and adds Pitch with a crossfade. Esc stops (and panics). Pick A and B and drag the slider; try ping-pong and the curves; capture a state of your own, then update, duplicate, reorder, export it.
4. **Module:** choose Comb: recall "Plucked" and "Bell", **morph →** to one, export a snapshot and import it into a second Comb. Lock *Freq* (🔒) and press ⚄ Module repeatedly: Freq stays. Tick two parameters and press ⚄ Selected.
5. **Randomise:** set intensity 20%, then 90%, and compare. Type a seed, randomise, undo, randomise again: identical. Untick modules to leave them out; set *add new* above 0 and randomise modulation (new ◎ lines appear).
6. **Bundles:** load a file into a Play module, then **Export + audio**. In another browser (or a private window), import the `.field.zip`: the Play module has its file. Import the plain `.field.json` there instead: a notice says the file isn't stored on this machine.

## 15. Milestone 6: coverage and test procedure

| Requested test | Where (`runtime/multichannel`, `unit/multichannel`, `unit/engine`, browser `e2e-m6`) |
|---|---|
| Mono, stereo, quad, 6, 8, 16 (and 24, 32) | runtime: every width discrete and addressable; browser: real worklet rendered offline at each width, real-time width changes up to 32 |
| Channel mapping | output map fold and matrix; output count; map descriptions and unrouted channels; panel matrix editing |
| Expansion, folding, distribution | Channels module: duplicate, ring, distribute, direct; folding 8 → 2; equal-power rotation; moving rotation |
| Channel-specific gain and processing | Gen gain offsets; Pitch per-channel shift; Comb per-channel tuning; live offsets |
| Channel-specific modulation | selected channels; independent per-channel instances; non-per-channel targets |
| Channel visualisation | per-channel module meters, output activity, Channels grid/levels (browser) |
| Configuration transitions | width changes while playing (runtime and browser); output count changes without rebuilding (engine) |
| Serialisation, restoration | round trip, schema 2 migration, set-aside data, identical rendering after reload, browser reload |

**Example patch:** `tests/fixtures/patches/m6-eight-channel-field.field.json`: an 8-channel bus. Noise and a low saw alternate around the channels (Channels, duplicate) and slowly rotate (Agitation). Comb is tuned higher on each channel. Band's frequency wanders independently on every channel. Channels are labelled ring 1–8.

### Manual test procedure (M6)
1. Open **8→2** (top bar) to see the Channels panel: try the bus presets, then type 3 or 12. Outputs: auto vs a number (the device's maximum is shown). The bus → outputs summary says how channels fold on your device; click matrix cells to route by hand (a channel left with no destination is named in red); go back to rules. Name a few channels.
2. **With a multichannel interface** (please report): set the bus to the interface's channel count and Outputs to auto; check that each channel reaches its own output (Channels module, layout direct, Inputs 1, move Rotate).
3. Import `m6-eight-channel-field`: on stereo hardware the 8 channels fold to 2; Viz → meters (channel "all") shows all 8. Open **per channel ▸** on Comb: the ramp of tunings; try alternate, random, solo; drag a bar.
4. Open a modulation connection (the Drift → Band ◎): channel chips and "independent per channel"; untick some channels.
5. Change the bus width while playing (2 → 16 → 1): the sound continues without clicks.
6. Load an older stereo patch: it opens and sounds as before.

## 16. Milestone 7: coverage and test procedure

| Requested test | Where (`unit/recording`, `runtime/recording`, browser `e2e-m7`) |
|---|---|
| Recording initialisation, recording, stop | recorder start/stop (unit); capture bit-exact through edits (runtime); ● Rec in the browser |
| Recording duration, pause | duration from frames; pause excludes frames (unit, runtime, browser: 4.2 s with 1.5 s paused) |
| WAV export, 16-bit, 24-bit, 32-bit float | header and samples for each format and width; independent readers; browser exports validated by scipy, ffprobe and Chromium |
| Multichannel export | 6 and 16 channels (unit); 8-channel bus recording → extensible WAV (browser) |
| Long-duration recording, memory | simulated 1 h recording and 1 h export (unit); 40 s real-time recording with heap measured (browser) |
| Re-import | toAsset (float WAV, once); → Play in the browser loads the recording into a Play module |
| Recording management | rename, notes, tags, delete (unit, browser); recovery after reload (unit, browser) |
| Audio files | import, missing-file warning, relink, list (browser); relink command (unit, via snapshots and bindings) |

### Manual test procedure (M7)
1. Press **● Rec** (or Shift+R) with the audio stopped: the audio starts and the red indicator counts. Change parameters, add a module, drag modulation; pause for a few seconds, resume, stop.
2. Open **Audio › Recordings**: the recording is there with its duration (without the pause), peaks and source. Download it as 16-bit, 24-bit and 32-bit float; open the files in your DAW or audio editor and check channel count, rate and length. Try 96 kHz.
3. Set the bus to 8 channels, choose *record: bus*, record a few seconds, export 32-bit float: an 8-channel file.
4. Press **→ Play** on a recording: a Play module appears (or the first one is used) with the recording loaded. Process it.
5. **Audio files:** import a file, rename one, download an original. Import a patch whose file isn't on this machine (or delete the file): it's listed as missing with what uses it. **relink…** to another file.
6. Start a recording and close the tab after ~10 s. Reopen: the recording is marked *recovered* and exports normally.
7. Record for a long time (an hour, if you can) and check the storage estimate in the panel; report any dropped frames.

## 17. Milestone 8: release QA

### How to read the matrix
| Mark | Meaning |
|---|---|
| **U** | automated, in `npm test` (Node; unit and runtime tests of the real DSP and logic). Runs in CI on every push. |
| **B** | automated in a real browser: `tests/browser/` (headless Chromium driving the built app). Run in the build environment for every milestone; not in CI. |
| **H** | checked by a person on a real machine. |
| — | not tested. |

"H" is rare on purpose: the only formal human check so far is Milestone 1A (dev server, tests, build and listening on your machine). The app has been used by hand since then, but no feature below has a recorded manual pass; that is what [RELEASE_CHECKLIST.md](RELEASE_CHECKLIST.md) §3–5 is for. **Nothing has been tested in Firefox, Safari, on a real tablet or on a multichannel interface.**

### Modules
| Module | Audio/DSP correctness | Parameters & modulation | UI & interaction | Save/restore | Per-channel | Listening |
|---|---|---|---|---|---|---|
| Gen | U (aliasing, ratios, detune, spread, randomise) | U, B | B | U, B | U (gain) | H (M1A) |
| Play | U (playback, loop, reverse, speed, AIFF/WAV) | U | B (load, transport, scrub, file replace) | U, B (file restored from storage) | — (not per-channel by design) | — |
| Time | U (taps, feedback bounded at 120%, modes) | U | B | U, B | U | — |
| Gain | U (level, pan, width, trims) | U, B | B (meter) | U, B | U (trims) | H (M1A) |
| Band | U (STFT reconstruction, selection, tilt, shift, freeze, gate) | U, B | B (frames, drag) | U, B | U | — |
| Pitch | U (granular/spectral accuracy < 0.2%, SSB shift) | U, B | B | U, B | U | — |
| Comb | U (peaks, notches, T60, stability) | U, B | B | U, B | U, B (per-channel editor) | — |
| Viz | U (bit-exact pass-through, meters, spectrum, scope) | U | B (all displays, frame rate, freeze, cost) | U, B | — (multichannel display not checked separately) | n/a |
| Channels | U (placement power, fold, expand, rotate) | U | B (grid) | U, B | U | — |
| Agitation | U (all modes bounded, seeds, variability) | U, B | B (scope, Restart) | U, B | U, B | — |
| Control | U (curves, range, polarity, smoothing) | U, B | B (macro) | U, B | — | — |
| Peak | U (stages, retrigger, audio/event/Trig-in triggers) | U, B | B (Trigger, audio-triggered) | U, B | — | — |

### Features
| Feature | Automated | Browser | Human | Notes |
|---|---|---|---|---|
| Engine start/stop, init failure, re-init | U | B | H (M1A) | |
| Panic and release | U | B | H (M1A) | |
| Browser suspension → Resume audio | U (state handling) | B (simulated with `suspend()`) | — | a real interruption (device change, phone call) is untested |
| Closed context → rebuilt by Start | — | B | — | new in M8 |
| Output limiter, DC block, feedback safety | U | — | — | no listening test at extremes |
| Click-free graph edits | U (numerical: step < 0.02) | — | — | needs ears (RELEASE_CHECKLIST §3) |
| Insert, remove, duplicate, reorder, bypass, collapse, rename | U | B | — | |
| Wires: drag, click-to-connect, delete, auto-route | U | B | — | |
| Undo/redo, coalesced gestures | U | B | — | |
| Polyadic modulation, editor, cycles refused | U | B | — | |
| Per-channel modulation instances | U | B | — | |
| Patch library, autosave, history, rescue on close | U | B | — | |
| JSON/ZIP export and import (with audio) | U | B (fresh profile) | — | |
| Snapshots (module, patch) | U | B | — | |
| Randomise (seeds, locks, strategies) | U | B | — | |
| Morph (slider, timed, ping-pong, wander, structural) | U | B | — | |
| Bus 1–32, maps, labels | U | B (offline discrete render 1–32) | — | > 2 hardware outputs untested |
| Recording (output, bus, module), pause, recovery | U | B | — | hour-long recording simulated in Node, 40 s real-time in browser |
| WAV export 16/24/32f, 44.1–96 kHz, multichannel | U (parser, Python `wave`, scipy, ffprobe) | B | — | not yet opened in a DAW by a person |
| Audio files: import, relink, rename, delete, unused | U | B | — | |
| Keyboard shortcuts (Space, Esc, ?, undo, save, Shift+R, card keys), keyboard assign | — | B | — | |
| GitHub Pages subpath (assets, worklet) | CI (`check-dist`) | B (served under `/combobulator/`) | — | live site not checked from the build environment (no browser access to it) |
| Layout: desktop, laptop, tablet viewports | — | B (screenshots, overflow at 1920, 1366, 1180, 820 px) | — | emulated only |
| Accessibility: names, focus ring, contrast, Tab order | — | B (audit) | — | no screen-reader test |

### M8 audit (headless Chromium, `tests/browser/audit.mjs`)
| Check | Before | After |
|---|---|---|
| Controls without an accessible name (400 visible controls) | 0 | 0 |
| Tab stops without a visible focus ring (first 70 stops) | 0 | 0 |
| Text below WCAG AA contrast | 18 elements (inactive Gen component tiles, 3.4:1) | 0 |
| 9 px text | 27 elements | 3 (modulation-count superscripts) |
| Horizontal page overflow at 1920 / 1366 / 1180 / 820 px | none | none |
| Top bar height (rows) at 1920 / 1366 / 820 px | 41 / 73 / 105 px (1 / 2 / 3 rows) | unchanged (wraps by design) |
| Controls under 24 × 20 px at desktop | 161 (ports 15 px, link buttons 13–14 px tall, badges) | unchanged: ports grow to 22 px on touch screens; see PROJECT_STATUS known limitations |

### M8 performance (headless Chromium, software rendering; relative numbers matter more than absolute)
| Scenario | React commits/s | Forced layouts/s | Main-thread busy | Engine load | Messages/s from the engine |
|---|---|---|---|---|---|
| Idle, audio off | 0 | 0 | 2.5% | — | 0 |
| Default patch playing | 3.6 | 2.6 | 3.4% | 2.4% | 29 telemetry |
| 12 modules, 4 modulations, 2 channels (before → after) | 4.2 | 220 → 64 | 34.5% → 29% | 14% | 86 analysis, 29 telemetry |
| Same at 16 channels | 4.2 | 64 | 40% | 57% | 87, 29 |
| One parameter change (fader drag), commits per move (before → after) | 7.25 → 2.2 | | | | |
| Insert a module → applied in the worklet | | | | | 16–22 ms |

The remaining ~64 layouts/s are one per frame, caused by meters moving bars with percentage widths; they're not forced (no read after write). Engine load is the coarse estimate of ARCHITECTURE §20.3; in this sandbox there is no audio hardware and the browser renders in software, so a real machine should do better.

### M8 results
- `npm test`: 359/359 in the build environment; in CI (run 46731348369) 358 pass and 1 skips (independent WAV readers not installed on the runner). `check:boundaries` and `check:dist` pass, the latter also on the real Vite build in CI.
- Browser suites (`npm run test:browser`, from the repository): 9/9 suites, **240/240 checks**, run in the build environment against the esbuild build under `/combobulator/`. (Earlier results tables gave M3B as 18 and M4 as 30 checks; the suites as committed report 17 and 24 PASS lines because some lines cover several assertions.)
- Not run: `npm run test:e2e` with the real `@playwright/test`; Firefox; WebKit; the live site.
