# CHANGELOG

All notable changes are recorded here. Format: [Keep a Changelog](https://keepachangelog.com/). Versions follow milestones until 1.0.

## [Unreleased]

## [1.0.0] — 2026-12-01 — Milestone 8: release QA
#### Added
- **Space** starts and stops audio (when no control has focus); **?** opens help. In **+ Assign** mode, Enter or Space on a focused control assigns it, so modulation can be assigned without a mouse. Help lists fader, port and Tab keys and shows the version.
- The transport reads **Resume audio** when the browser has paused the audio, with an explanation on hover.
- `scripts/check-dist.mjs` (`npm run check:dist`), run in CI after the build: every asset and the audio worklet load from the GitHub Pages base path.
- Browser suites in the repository (`tests/browser/`, `npm run test:browser`, 240 checks) and an audit script for layout, accessibility and performance.
- RELEASE_CHECKLIST.md; TESTING.md §17 QA matrix (automated, browser, human, untested for every module and feature); recommended future development in PROJECT_STATUS.md.
- Inline favicon, `theme-color`, `color-scheme` and a `<noscript>` message.

#### Changed
- Editing a parameter re-renders far less: 2 React commits per change instead of 7 (a callback ref was re-attached on every render and re-ran both wire layers); wire layers skip updates when nothing moved.
- Meters and scopes no longer force a layout every frame to read their size (about 220 → 64 layouts a second with a dozen modules).
- Inactive Gen component tiles meet AA contrast; 9 px badges, tiles and channel chips are now 10 px.
- README rewritten for 1.0; DEVELOPMENT.md covers deployment to other hosts, the base path and the missing lockfile.

#### Fixed
- Start after the browser closed the audio context now builds a new one instead of failing.

### 0.9.0 — 2026-12-01 — Milestone 7: recording and WAV export
#### Added
- **Recording:** ● Rec in the top bar (Shift+R) starts recording at once, starting the audio if needed; pause, resume, stop; live time, per-channel peaks and warnings. Record the output as heard, the whole bus (every channel, before the output map) or any single module. Recording keeps running while you edit modules, modulation and the graph.
- **Capture on the audio thread** with a transferred buffer pool: no allocation while capturing, no effect on what is heard (bit-exact), lost frames counted rather than hidden.
- **Chunked storage:** recordings go to the browser's storage every ~2 s as 32-bit float, so length is limited by storage, not memory; a recording interrupted by closing the page is recovered on the next visit.
- **WAV export:** 16-bit PCM (optional TPDF dither), 24-bit PCM, 32-bit float; recorded rate or 44.1 / 48 / 88.2 / 96 kHz (high-quality resampling); every channel (multichannel files use WAVE_FORMAT_EXTENSIBLE with no speaker mask). Download, or "Save as…" straight to disk in Chrome/Edge.
- **Recording management:** rename, notes, tags, listen, download, delete; **→ Play** loads a recording into a Play module in one click.
- **Audio files:** import local files, see what uses each file, rename, download the original, delete, remove unused files; missing files are listed with what uses them and can be relinked.
- 33 new tests (359 total) including WAV validation with Python's wave module, scipy and ffprobe, and a simulated one-hour recording; a 28-check browser script.

### 0.8.0 — 2026-12-01 — Milestone 6: configurable discrete multichannel
#### Added
- **Channels panel:** bus width (mono, stereo, quad, 6, 8, 16, 24, 32 or any 1–32), hardware outputs (auto or a number), bus → outputs and input → bus maps (rules with a plain-language summary, or an editable matrix; channels that reach nothing are named), channel labels and colours, live output activity.
- **Per-channel parameter values** for the parameters each module processes per channel (Gen gain; Time time/feedback/mix/gain; Band shaping, shift, stretch, blur, mix, gain; Pitch transposition, shift, mix, gain; Comb tuning, decay, damping, structure, mix, gain): an editor on every card with one bar per channel and patterns (ramp, alternate, random, solo, invert).
- **Channel-scoped modulation:** a connection can reach selected channels only, and can run an independent instance per channel (each channel its own random path, phase and timing).
- **Channels module:** fold the bus to source channels, place them on output channels (ring with spread, duplicate, distribute, direct), rotate continuously (modulatable), per-channel gain; source × output grid and per-channel levels.
- Viz isolates any channel 1–32 and shows up to 16 side by side.
- Example patch `m6-eight-channel-field`; 32 new tests (326 total); a 31-check browser script that also renders the real engine at 1–32 channels.

#### Changed
- The worklet node is created as wide as the output device; the number of outputs in use is a runtime setting, so changing it (or the bus width) never rebuilds the node or interrupts sound.
- Patch schema 3 (outputs, labels, per-channel offsets, connection channel selection); older files migrate.

#### Fixed
- Input and output channel maps stored in a patch were never sent to the engine (they are now validated on load and synced).

### 0.7.0 — 2026-11-30 — Milestone 5: patches, snapshots, randomisation, morphing
#### Added
- **Patch library** in IndexedDB: any number of named patches with description, tags and revision; version history (20 per patch; Save always keeps one, autosave one every 10 minutes); restore an earlier version; stored patches from older formats are upgraded on open, with the original kept.
- **Patch browser:** new, open, rename, duplicate, delete (with Undo), search, history, import (.field.json or .field.zip) and export (JSON, or a bundle with the audio files).
- **Autosave:** 2 s after the last change (at least every 30 s while editing), slower while a morph runs, never when nothing changed; a copy is kept in localStorage if the tab closes before the write finishes. Save (Ctrl+S) bumps the revision.
- **Patch bundles** (`.field.zip`): the patch plus its original audio files; importing on another machine restores the files under the same IDs. Deflated archives are read too.
- **Snapshots:** module snapshots (parameters, settings, audio file, incoming modulation; export/import as files) and patch snapshots (the whole graph; export as a patch). Capture, recall, rename, duplicate, update, reorder, delete.
- **Randomisation:** a strategy per module (Time, Band, Pitch, Comb, Play, Gain, Agitation, Control, Peak) that keeps constraints true and leaves levels alone; intensity; seeds (reproducible; last seed recorded); parameter locks; modules left out; randomise selected parameters; modulation randomisation (vary existing, add new valid connections).
- **Morphing:** between the current state, patch snapshots and module snapshots; parameter-aware interpolation (geometric frequency and time, dB gain, stepped discrete values, gated levels that fade); structural changes switch once with a crossfade, never producing an invalid graph; slider, play/stop, duration, curve (linear, smooth, exponential), modes once / ping-pong / wander.
- Patch schema 2 with migration from 0 and 1; snapshots validated on load (foreign or unknown data set aside, not dropped).
- Example patch `m5-evolving-states`; 57 new tests (294 total); a 42-check browser script.

#### Changed
- New, Export and Import moved from the top bar into the patch browser. The pre-M5 session autosave is moved into the library on first start.

### 0.6.0 — 2026-11-30 — Milestone 4: Band, Pitch, Comb, Viz
#### Added
- **Band** (spectral processor): STFT 256–4096 with five windows and exact reconstruction; band selection (Freq, Width, In/Out gain, Softness), tilt, spectral gate (keep loud or quiet), blur, freeze, Hz shift and stretch (phase-locked), moving stripe mask (Stripes, Depth, Phase, Drift), phase diffusion, dry/wet (latency-aligned), output gain; live input/output spectrum with the applied gain curve; drag the display to move the band.
- **Pitch:** granular (correlation-aligned grains, jitter), spectral (phase-locked phase vocoder, 512–4096) and shift (single-sideband frequency shifter) modes; Transpose, Fine, Ratio, Shift Hz, Grain, Jitter, Mix, Gain; 30 ms mode crossfades; readout of the combined ratio.
- **Comb:** up to 8 resonant comb voices with seven frequency relationships, Decay (T60), Damping, Polarity, feedforward/feedback Structure, channel Spread and voice Distribute, Voice tilt, Drive, Mix, Gain; voice display.
- **Viz:** pass-through analysis: oscilloscope (timebase, trigger), waveform history, spectrum, spectrogram, meters (peak, RMS, clip latch, correlation); channel modes (all, sum, side, single); Freeze; analysis only while visible.
- Shared FFT/STFT and phase-vocoder code; analysis-frame subscriptions in the engine.
- Example patch `m4-spectral-lab`; 23 new tests (236 total); a 30-check browser script.

#### Fixed
- The module library was clipped by the workspace scroller once enough module types existed (it's now a fixed, scrolling panel by its + button), and could open underneath neighbouring cards.
- Long text could widen a card's parameter column and push controls under the next card.

### 0.5.0 — 2026-11-30 — Milestone 3B: modulation sources
#### Added
- **Agitation:** Randomness (step size from correlated to independent), Range (bipolar / positive / negative), Shape now acts on the output, **Seed** (reproducible per-destination trajectories; 0 = free) with a **Restart** button; mode names as in the brief (smooth wander, random walk, interpolated random, noise, slow drift, intermittent, rapid agitation, variable rate); a scope showing the source's movement and each destination's own trail.
- **Control:** Mapping (linear / exponential / logarithmic / S-curve / steps) with Scaling, Polarity (unipolar / bipolar, followed by connections at run time), Offset; a large Macro fader, live output meter and response-curve display.
- **Peak:** Peak level; Retrigger *ignore*; trigger sources: the **Trig audio input** (follower, Sensitivity threshold, hysteresis, Hold-off), **module events** (listen to Play's loop wraps or stops), **Trig in** (fire from any modulator), plus the button and the per-destination clock; Probability now applies per destination to every non-button trigger. Envelope contour, activity scope, input meter with threshold, trigger flash and a trigger-source panel.
- Engine: per-source preview instance and source telemetry (`modSourceHist`, `modSourceStats`, `modConnRaw`); sidechain audio and module-event routing to modulators; run-time source polarity.
- Three example patches (`m3b-1-agitation-field`, `m3b-2-macro`, `m3b-3-peak-triggers`).
- 18 new tests (214 total) and an 18-check browser script for the modulator views.

#### Changed
- Peak's Release is now the time from the current level to zero (it was a full-scale rate, so releasing from a sustain of 50% took half the time).
- Peak's audio trigger re-arms relative to each burst's peak, so close hits retrigger while a decaying tail doesn't.
- Parameter labels: Agitation depth → Amplitude, smooth → Smoothness, bias → Shape; Control curve → Scaling, glide → Smoothing (IDs unchanged; saved patches load as before).

### 0.4.0 — 2026-11-30 — Milestone 3: polyadic modulation engine
#### Added
- **Modulation engine** (ARCHITECTURE §7): a separate subsystem (pure model, maths and graph in `core/modulation`, audio-thread runtime in `audio/modulation`) with source registration, per-connection instances, accumulation, parameter-aware mapping, modulating modulators, validation with cycle detection, live settings updates, fades, serialisation and restoration.
- **Polyadic instances:** every connection has its own trajectory state (random stream, phase, envelope, rate scale), smoothing, scaling, mapping, polarity, offset and clip range; source parameters stay shared.
- **Mathematics:** bipolar/unipolar and invert, curves (linear, bend, stepped), relative modes in the parameter's own domain (octaves for frequency and time, dB for gain), normalised, linear or log spaces; absolute (replace) mode; sum accumulation; exact clamping, wrap and fold; hysteresis for discrete parameters; per-sample interpolation for audio-rate destinations.
- **Modulators:** Agitation (eight stochastic modes), Control (macro), Peak (envelope with a Trigger button and a per-destination clock with probability, jitter and variation).
- **UI:** ◎ handle on modulators (drag onto a control, or click to assign several); dashed coloured modulation lines (per modulator on hover/selection, or all); a band on modulated controls showing nominal, reachable range and live value; connection editor with every setting and live meters; destination lists on modulator cards; inactive connections shown with reasons; help panel section.
- Error boundary around the workspace (a display error can't blank the app).
- Three test patches in `tests/fixtures/patches/` (polyadic, accumulation, modulated modulator), `npm run fixtures`.
- 34 new tests (196 total) and a 26-check browser script for modulation.

#### Changed
- `ModConnection` gained `mapping`, `phase` and `rateScale` (older files get defaults). The patch loader validates modulation and sets invalid connections aside with warnings.
- `ModOutputSpec` (modulator outputs) declares its polarity.
- Gen: the Random button has its own row (it overlapped Headroom).

### 0.3.0 — 2026-11-30 — Milestone 2A: Gen, Play, Gain, Time
#### Added
- **Play** (new): local file loading (button or drag-and-drop; WAV, AIFF/AIFF-C, and whatever the browser decodes: MP3, FLAC, OGG, M4A…); play, pause, stop, restart, seek; speed 1/16×–16× (log), reverse, loop with loop in/out, start position, scan offset (continuous position offset, modulation-ready), crossfade length, gain. Two read heads with equal-power crossfades for every jump (seek, restart, loop wrap, reverse, start after stop); 4-point Hermite interpolation; plays at the file's own sample rate without a resampled copy. Zoomable waveform with loop region, start marker and live playhead; drag to scrub (audible, tape-like, also while paused), Alt+drag sets the loop, Shift+click sets the start, double-click seeks; file metadata.
- **Time** (new): multi-tap delay. Per-channel delay lines (max 1–30 s, 64 MB budget), 1–8 taps with on, ratio of the base time, level, position across channels and feedback send; feedback 0–120% with low cut, high cut, drive, diffusion (allpasses) and cross-channel feed inside the loop; DC blocker and bounded soft saturator so feedback can't run away; tape (glide, pitch bends) and jump (30 ms crossfade) delay-time behaviour; dry/wet and output gain.
- **Gen:** components can follow a lower-numbered component at a frequency ratio (harmonic, inharmonic, near-unison); global detune (symmetric cents spread); parameter-aware randomisation (harmonic, inharmonic, cluster, spread and sub families, amplitudes normalised); mixer overview (amplitude bar in each tile).
- **Gain:** dB level meter with peak hold and numeric readout.
- **Randomise** (⚄) on every module card: parameter-aware, seeded, one undo step; modules can supply their own strategy (Gen does).
- Asset pipeline: SHA-256 deduplication, original files stored in IndexedDB, waveform peaks cached, decoded audio transferred to the engine (no copy kept on the main thread), automatic reload after a page reload or engine restart, “missing file” state with relinking. AIFF decoder (PCM 8–32 bit, sowt, fl32/fl64).
- Commands: `setModuleAsset`, `randomizeModule`. Module views get engine services (commands, telemetry scalars, levels, assets).
- 24 new tests (unit 5, runtime 19), a browser check script for 2A, and a manual test procedure (TESTING §10).

#### Changed
- **Gain balance is now equal-power** (labelled Pan): g = min(1, √2·cos(π/4·(1 − b·loc))); −5.3 dB at half travel instead of the linear −6 dB.
- Parameter display gained a `ratio` format (×1.500).

### 0.2.0 — 2026-11-30 — Milestone 1B: audio graph, module framework, interactive workspace
#### Added
- **Gen** (oscillator core): up to 16 components; band-limited sine, triangle, saw, square, pulse; white and pink noise; per-component frequency, fine, amplitude, phase offset, pulse width, position; generator gain, spread, automatic headroom; click-free enable and waveform changes.
- **Gain:** input and output gain, balance, width, rotate, invert, dry/wet, per-channel trim and mute.
- Pure patch commands (insert, remove, duplicate, move, bypass, collapse, rename, config, connect, disconnect, routing mode, channels) with validation and user-facing errors.
- PatchStore with undo/redo and gesture coalescing; EngineSync with minimal-update diffing.
- Patch serialisation (versioned JSON, migrations, preserving restoration); session autosave and restore (IndexedDB); export and import.
- Workspace UI: module cards, library, insert slots, IN/OUT nodes, wires with drag and click connecting, validity highlighting, wire removal, connections list, card meters, top bar, engine drawer, help, notices, keyboard shortcuts, touch and narrow layouts.
- Per-module output peak telemetry (`moduleLevels`, revision-tagged).
- 64 new tests (138 total) and new Playwright specs for the workspace.

#### Changed
- The M1A test bench was replaced by the workspace; its engine details live in the "engine" drawer. The Test Signal remains in the library as a utility.
- `autoChain` skips endpoint pairs that are already manually connected.
- The boundary check now covers `src/app` and has a more precise window/document detection.
- `PatchDocument.settings.autoRoute` added (schema 1; the v0 → v1 migration fills it in).

### 0.1.0 — 2026-11-30 — Milestone 1A: real-time audio engine foundation
#### Added
- `AudioEngine` main-thread facade: lifecycle (init, start, stop, suspend, resume, shutdown), state machine with error handling, graph and parameter API, output settings, two-path panic, hardware input, device listing and output selection, status store and telemetry stream.
- `AudioPlatform` abstraction (browser implementation plus fakes for tests).
- `EngineRuntime` (audio thread): topological graph executor, crossfaded graph edits with kernel reuse, bypass crossfade, fault quarantine, structural and transport gates, N→M output mapping, DC blocker, linked peak limiter, final clip, metering, CPU estimate, telemetry.
- Engine worklet entry and a custom Vite plugin plus esbuild bundler for single-file, base-path-aware worklets.
- Parameter system: spec builders, mappings (linear, log, power, dB, stepped), modulation domains and range policies, formatting and parsing, `ParameterSet`, `ModuleParams` smoothing (linear, log-domain exponential, slew).
- Graph core: immutable ops, `autoChain`, validation with cycle paths, compiler and plan index. Channel-map resolution.
- Test Signal (sine or noise) as the engine verification source.
- Engine test panel UI with metadata-driven controls and canvas meters.
- 74 automated tests (Node) plus a Playwright e2e spec; manual browser procedure.

#### Changed
- Worklet loading uses a custom plugin instead of Vite's `?worker&url` (ARCHITECTURE §15).
- The output stage protects *after* the N→M map (ARCHITECTURE §6.1).
- Protocol: added `engine/transport`, `output/panic-release`, `transport/stopped`, a richer `ready`, and input meters, panic flag and fault count in telemetry. Channel rule `first-only` was replaced by `direct`, which never drops a lane.

#### Fixed (found by the new tests)
- Limiter release could exceed the ceiling on sustained input.
- Edges removed by a graph edit vanished instead of fading, and their module was never disposed.
- Log-domain smoothing settled one ulp away from the target.

### 0.0.1 — 2026-11-30 — Prompt 0: architecture and setup
#### Added
- Project scaffold: TypeScript, React, Vite. Strict, erasable-syntax tsconfig.
- GitHub Pages support: `BASE_PATH`-driven `base`, Actions workflow (test → boundary check → build → deploy).
- Type contracts: `src/types/` (parameters, channels, events, DSP kernel, modulation, module descriptor, graph and compiled plan, patch format, engine protocol, storage).
- `scripts/check-boundaries.mjs`, which enforces thread and layer boundaries.
- Playwright configuration for browser tests under a non-root base path.
- Documents: README, ARCHITECTURE, DEVELOPMENT, DSP_NOTES, TESTING, PROJECT_STATUS.

#### Not yet functional
- No audio engine, modules, storage or UI beyond a placeholder shell.
