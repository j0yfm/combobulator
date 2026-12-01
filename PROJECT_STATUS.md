# PROJECT_STATUS

_Last updated: 2026-12-01, Milestone 8 (release QA), version 1.0.0._

## Current state
**1.0.0: feature-complete for the planned milestones.** Twelve modules (Gen, Play, Time, Gain, Band, Pitch, Comb, Viz, Channels, Agitation, Control, Peak), polyadic modulation with per-connection and per-channel instances, a patch library with autosave and history, snapshots, randomisation and morphing, a 1–32 channel bus with output maps, and recording with WAV export. It deploys to GitHub Pages from `main`.

**How sure we are** (details in TESTING.md §17): 359 automated tests (in CI, 358 run and the WAV independent-reader test skips because the runner lacks scipy and ffprobe); 240 browser checks in headless Chromium; one formal human check (M1A). **Untested:** Firefox, Safari, real tablets, multichannel hardware, and a recorded listening pass of the later modules. The biggest functional gap is Gen's audio-rate FM/AM between components (see "Known limitations").

## Implemented in M8 (release QA)
| Area | What changed | Where |
|---|---|---|
| Performance | stable callback ref for the workspace chain (an inline one re-ran both wire layers on every edit: 7 → 2 React commits per fader move); wire layers skip re-renders when nothing moved; canvases read their size from a shared `ResizeObserver` cache instead of forcing a layout every frame (220 → 64 layouts/s with 12 modules) | `Workspace.tsx`, `WireLayer.tsx`, `ModWireLayer.tsx`, `src/ui/size.ts` |
| Reliability | Start rebuilds an audio context the browser closed; the transport says **Resume audio** when the browser paused it | `AudioEngine.ts`, `TopBar.tsx` |
| Workspace | **Space** starts/stops audio (ignored while a control or text field has focus); **?** opens help; help lists fader, port and Tab keys and shows the version; in assign mode, Enter or Space on a focused control connects it (assign was mouse-only) | `App.tsx`, `HelpPanel.tsx` |
| Accessibility | inactive Gen component tiles raised from 3.4:1 to AA contrast; 9 px badges, tiles and channel chips raised to 10 px; audit: every visible control has an accessible name and every Tab stop a focus ring | `styles.css`, `tests/browser/audit.mjs` |
| Deployment | `scripts/check-dist.mjs` (assets and worklet under the base path) runs in CI after the build; inline favicon (no `/favicon.ico` 404 under a subpath); `theme-color`, `color-scheme`, `<noscript>` | `.github/workflows/deploy.yml`, `index.html` |
| Tests | browser suites moved into the repository with a runner (`npm run test:browser`); new M8 suite and audit | `tests/browser/` |
| Docs | README rewritten; DEVELOPMENT deployment, other hosts and lockfile; RELEASE_CHECKLIST; TESTING §17 QA matrix; this file | |

## Implemented in M7
| Area | What exists | Where |
|---|---|---|
| Capture | audio-thread tap after the output stage; sources output / bus / module; transferred buffer pool, no allocation; pause; dropped-frame accounting | `src/audio/recording/capture.ts`, `EngineRuntime.ts` |
| Recorder | state machine, immediate start (starts audio), staging → chunked writes, peaks/overs, backlog and quota protection, crash recovery | `src/app/recorder.ts` |
| Storage | `recordings` metadata + `recordingChunks` (~2 s planar float32 Blobs) | `src/storage/recordings.ts` |
| WAV | 16-bit (TPDF dither), 24-bit, 32-bit float; PCM / extensible / float headers, fact chunk, pad byte, 4 GiB check; validating parser | `src/audio/recording/wav.ts` |
| Export | streaming, sample-rate conversion (44.1/48/88.2/96 kHz), channel selection; download or Save as… to disk | `export.ts`, `resample.ts`, `AudioPanel.tsx` |
| Management | rename, notes, tags, listen, download, delete, → Play | `AudioPanel.tsx`, `recorder.ts` |
| Audio files | import, list with uses, rename, download original, delete, find/remove unused, missing files with relink | `assets.ts`, `commands.ts` (`relinkAsset`), `AudioPanel.tsx` |
| UI | ● Rec / live indicator / Shift+R, Audio panel | `RecIndicator.tsx`, `AudioPanel.tsx` |

### Recording: measured in this sandbox
| What | Result |
|---|---|
| Real-time recording, 40 s, while editing | 40.2 s recorded in 40.3 s wall time, 0 frames dropped, storage backlog 0 s, JS heap growth ≤ 2.3 MB |
| Simulated 1 h stereo recording (Node) | heap growth 1.9 MB while 1.3 GB were stored in 1758 chunks |
| 1 h stereo 24-bit export (streamed) | heap growth 1.2 MB for a 0.97 GB file |
| Exported WAVs | accepted by our parser, Python's `wave`, scipy, ffprobe and Chromium's decoder: 16/24/32f, 1–16 channels, 44.1–96 kHz |

## Implemented in M6
| Area | What exists | Where |
|---|---|---|
| Channel model | bus 1–32 (presets mono … 32, custom), labels, colours, outputs auto/explicit, schema 3 | `src/types/patch.ts`, `src/ui/channels.ts` |
| Engine | node as wide as the device; `output/channels` selects outputs in use (no rebuild); maps validated and synced | `AudioEngine.ts`, `EngineRuntime.ts`, `EngineSync.ts` |
| Mapping | bus → outputs and input → bus: rules or matrix, unrouted channels named; Channels module for in-graph fold/expand/place/rotate | `ChannelsPanel.tsx`, `modules/processors/channels/` |
| Per-channel parameters | offsets (normalised) and per-channel modulation in `ModuleParams`; kernels read per lane (Gen, Time, Band, Pitch, Comb, Channels) | `ModuleParams.ts`, kernels, `descriptor.channelParams` |
| Channel-specific modulation | channel selection and independent per-channel instances | `ModulationRuntime.ts`, `ModEditor.tsx` |
| Channel UI | Channels panel, per-channel editor with patterns, connection channel chips, quick bus selector, N→M indicator | `ChannelsPanel.tsx`, `ChannelParams.tsx`, `TopBar.tsx` |
| Visualisation | per-channel module meters, output activity, Channels grid + levels, Viz up to 16 side by side / any of 32 | |

## Browser and hardware support (measured in this sandbox)
| Configuration | Status |
|---|---|
| 1, 2, 4, 6, 8, 16, 24, 32 bus channels | **verified** in real time on stereo output (folded to 2) and **verified discrete** by rendering the real engine worklet into a Chromium OfflineAudioContext with that many outputs (each channel carries its own frequency) |
| 33 or more channels | **not supported**: Chromium refuses more than 32 channels per node or context (`NotSupportedError`, measured); the engine caps at 32 |
| More than 2 hardware outputs in real time | **not verified here**: this sandbox's output device reports `maxChannelCount = 2`. The code path (destination `channelCount`, discrete interpretation, `output/channels`) is unit-tested with a fake 8-output device. Needs a check on a multichannel interface. |
| Hardware input above 2 channels | **not verified**: Chromium's `getUserMedia` usually delivers ≤ 2 channels; the input map handles whatever count arrives |
| Firefox, Safari | **not tested** (Safari commonly reports 2 output channels) |
| Load | 32-channel bus with Gen, Channels and Agitation: 12% engine load in the sandbox |

## Implemented in M5
| Area | What exists | Where |
|---|---|---|
| Patch storage | IndexedDB library (summaries + JSON), history (20 per patch, reasons), migration on load with backup, delete with undo, restore, import with ID-clash handling | `src/storage/library.ts`, `kv.ts`, `idb.ts` |
| Autosave | debounced 2 s / max 30 s, transient-aware, skip-if-unchanged, backups every 10 min, flush + localStorage rescue on page hide, error state | `src/app/library.ts` |
| Patch browser | new, open, rename, duplicate, delete+undo, search, history/restore, description/tags, import JSON/zip, export JSON/zip | `src/ui/panels/PatchBrowser.tsx` |
| Bundles | `.field.zip` with original audio, manifest, missing list; reads stored and deflated zips | `src/storage/bundle.ts`, `zip.ts` |
| Schema | version 2 (meta, random settings, morph settings, snapshot assets); migrations 0→1→2; snapshot validation (set aside, never dropped) | `src/core/patch/serialize.ts` |
| Snapshots | module (params, config, state, audio, incoming modulation; file export/import) and patch (whole graph; export as patch); capture, recall, rename, duplicate, update, reorder, delete | `src/core/patch/snapshots.ts` |
| Randomisation | per-module strategies, intensity, seeds, locks, skipped modules, selected parameters, modulation vary/add | `src/core/patch/randomize.ts`, `randomTools.ts`, `src/modules/strategies/randomize.ts` |
| Morphing | parameter-aware interpolation, gated levels, structural switch with crossfade, validated plans; slider, play/stop, duration, curve, once/ping-pong/wander; module morph | `src/core/patch/morph.ts`, `src/app/morph.ts` |
| States panel | States & morph, Module (snapshots, locks, selected randomise), Randomise | `src/ui/panels/StatesPanel.tsx` |

## Implemented in M4
| Module | What exists |
|---|---|
| **Band** | STFT (256–4096, 5 windows, exact reconstruction, latency N, aligned dry); band select, tilt, gate, blur, freeze, shift, stretch, stripes with drift, diffuse, mix, gain; spectrum + gain-curve display |
| **Pitch** | granular (WSOLA-aligned), spectral (phase-locked PV), shift (SSB); transpose, fine, ratio, shift Hz, grain, jitter, mix, gain; mode crossfade |
| **Comb** | 8 voices, 7 relationships, decay (T60), damping, polarity, structure (ff/fb), spread, distribute, voice tilt, drive, mix, gain; voice display |
| **Viz** | scope, waveform, spectrum, spectrogram, meters + correlation; channel modes; freeze; subscription-based analysis |

## Implemented in M3B
| Module | What exists |
|---|---|
| **Agitation** | 8 stochastic modes; Rate, Amplitude, Smoothness, Variability, Randomness, Shape, Range, Distribution, Mode, Seed (+ Restart); per-destination trajectories; scope with destination trails |
| **Control** | Macro value, Min, Max, Mapping + Scaling, Polarity, Offset, Smoothing; per-destination scaling on connections; macro fader, output meter, response curve |
| **Peak** | Attack, Hold, Decay, Sustain, Gate, Release, Shape, Peak level, Retrigger (restart / legato / ignore), Variation; triggers: button, audio input (Sensitivity, Hold-off), module events, Trig in (modulation), clock (Probability, Jitter); contour, activity scope, input meter, trigger flash |

## Implemented in M3
| Area | What exists | Where |
|---|---|---|
| Modulation model and maths | connections with amount, polarity, invert, curve, mapping (parameter / normalised / linear / log), mode (relative / absolute), offset, clip range, smoothing, enabled, phase, rate ×, seed; shaping, mapping spaces, accumulation, range policies, reachable-range computation | `src/types/modulation.ts`, `src/core/modulation/` |
| Graph | destination discovery, traversal, validation (7 refusal reasons with messages), cycle detection with path, topological order, inactive-connection reporting | `src/core/modulation/graph.ts` |
| Runtime | per-connection instances, shared source params, ordered evaluation (modulators of modulators), accumulators, fades, live updates, bypass, faults, telemetry | `src/audio/modulation/ModulationRuntime.ts`, `ModuleParams` |
| Sources | Agitation (8 modes), Control, Peak (manual + per-destination clock) | `src/modules/modulators/` |
| UI | handles, drag/assign, lines, parameter bands, editor, destination lists | `src/ui/modulation/` |
| Persistence | connections serialise and restore; invalid ones set aside with warnings; undo/redo | `serialize.ts`, `PatchStore` |

## Implemented in M2A
| Area | What exists | Where |
|---|---|---|
| **Play** | file loading (button, drop), WAV/AIFF/browser formats, metadata, zoomable waveform (loop region, start marker, playhead), scrub/seek/loop/start gestures; transport play/pause/stop/restart; speed (log 1/16–16×), reverse, loop in/out, start, scan, crossfade, gain; two-head crossfades, Hermite reads, native-rate playback | `src/modules/generators/play/`, `src/app/assets.ts`, `src/audio/io/aiff.ts`, `src/core/assets/peaks.ts` |
| **Time** | per-lane delay lines, 1–8 taps (ratio, level, position, send), feedback ≤120% through low/high cut, drive, diffusion, cross-feed, DC block and bounded saturator; tape/jump time changes; mix, gain; configurable max time with memory budget | `src/modules/processors/time/` |
| **Gen** additions | ratio following (`ref` + `ratio`), detune, randomisation strategy, mixer overview | `src/modules/generators/gen/` |
| **Gain** additions | equal-power pan/balance, dB meter with peak hold | `src/modules/processors/gain/`, `src/ui/visualization/DbMeter.tsx` |
| Randomise | ⚄ on every card; seeded, parameter-aware, exclusions, intensity; one undo step | `src/core/patch/randomize.ts` |
| Assets | hashing, IndexedDB storage, peaks cache, decode, transfer to engine, reload on engine restart, missing-file relinking | `src/app/assets.ts` |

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
- `npm test`: **359/359** (unit 198, runtime 161) on Node 22 in the build environment; in CI 358 pass and 1 skips (the WAV independent-reader test needs scipy and ffprobe).
- **M8 in Chromium (sandbox build):** all nine browser suites from the repository (`npm run test:browser`): 240/240 checks, including the new 23-check M8 suite. Audit at 1920×1080, 1366×768, 1180×820 and 820×1180: no page overflow, no unnamed controls, no missing focus rings, no AA contrast failures. `check-dist` passes on the build.
- **M7 in Chromium (sandbox build):** 28/28 checks: ● Rec starts audio and recording; pause holds the time; duration excludes the pause; metadata; six export formats/rates validated by our parser, scipy, ffprobe and the browser's decoder; exported audio equals the recording; panel download (24-bit); rename; → Play loads the recording into Play; 8-channel bus recording → 8-channel extensible WAV; Audio files list, import, missing-file warning and relink; delete removes stored audio; 40 s recording via Shift+R with flat memory and no drops; recovery after a reload mid-recording; no console errors. All earlier browser suites pass.
- **M6 in Chromium (sandbox build):** 31/31 checks: browser limits (maxChannelCount, 32 ok / 33 refused); the real worklet rendered offline at 1, 2, 4, 6, 8, 16, 24, 32 channels with a distinct frequency per channel; Channels panel (presets, outputs auto/explicit, map summary, matrix switch, unrouted warning, labels, activity); Channels module grid; per-channel editor (bars, ramp, drag); per-channel module meters; channel-scoped independent modulation; width changes while running (2 → 16 → 1 → 6 → 32 → 4); 32-channel real-time load; persistence after reload; an M5 stereo patch upgraded and playing; no console errors. All earlier browser suites pass.
- **M5 in Chromium (sandbox build):** 42/42 checks (library start, autosave debounce and content, Ctrl+S revision, browser: description/tags, new, rename, open, duplicate, search, delete with confirm and Undo, history; module snapshot recall, locks hold under randomise, selected-parameter randomise; seeded patch randomise reproducible; patch snapshots, morph slider (linear mix, geometric decay), timed morph and progress, one undo step, ping-pong, Esc stops; structural morph with one graph change and no burst; everything survives a reload; audio bundle export and import into a fresh browser profile (file restored, Play shows it); JSON without audio reports the missing file; schema-1 file upgraded; no faults, no console errors), plus all earlier browser suites.
- **M4 in Chromium (sandbox build):** 30/30 checks (insert all four from the library, audio through the chain, Band frames and drag, Pitch readout and mode controls, Comb voices, all five Viz displays, frame rate, Freeze, draw cost ~0.15 ms, no frames while collapsed, modulation of Band/Pitch/Comb, bypass, duplicate, remove, undo, restore after reload, CPU, no faults or console errors), plus all earlier browser suites.
- **M3B in Chromium (sandbox build):** 18/18 modulator-view checks with the three example patches (Agitation scope stream, six distinct trajectories, seed note, Restart; macro fader drives output and every destination; Peak contour/scope, audio-triggered Peak follows the bursting Gen, Trig-in Peak fires, event-source list, Trigger button counted; no faults or console errors), plus all earlier browser checks.
- **M3 in Chromium (sandbox build):** 26/26 modulation checks (drag-to-connect with a live line, band and badge, live effective values, assign mode to five destinations without moving the clicked controls, lines on hover, five distinct live instance values, editor edits applied live without recompiling, undo, modulator-of-modulator, cycle and self-modulation refused with messages, Peak trigger, Show all, restore after reload, no faults or console errors), plus the M1B (30) and M2A (19) checks.
- **M2A in Chromium (sandbox build under `/combobulator/`):** 19/19 checks: WAV and AIFF loading with metadata, playback, playhead, pause, scrub while paused, resume, file replacement, Time insertion and chaining, 120% feedback bounded, Gain meter, randomise + undo, bypass, no faults, file restored from IndexedDB after reload, no console errors. Plus the 30 M1B workspace checks.
- Strict type check of all sources and tests. React components were checked against a minimal React type stand-in (the real `@types/react` wasn't installable in the build environment), so JSX attribute names were not type-checked here.
- Architecture boundary check passes.
- **Chromium under `/atelier-field/`:** 30/30 workspace checks plus the 4 repository Playwright specs (`tests/e2e/*.spec.ts`), run through a stand-in for `@playwright/test`.
- Milestone 1A was confirmed on your machine (dev server, tests, build, listening).

## Not verified
- **The live site after this release** (the build environment can't open it): use RELEASE_CHECKLIST §2.
- **Firefox and Safari:** not run at all (only Chromium is available in the build environment).
- **Real tablets and touch:** layouts checked at tablet sizes with touch emulation only.
- **Multichannel hardware:** more than 2 outputs in real time (offline rendering to 32 discrete channels is verified).
- **Listening:** click-free edits are checked numerically (every edit in the integration tests stays below a 0.02 sample-to-sample step); no recorded listening pass since M1A. RELEASE_CHECKLIST §3 lists what to listen for.
- **A real browser interruption** (device change, phone call, OS audio policy) leading to Resume audio: simulated with `suspend()` only.
- `npm run dev` beyond M1A, `npm run test:e2e` with the real `@playwright/test`, and the browser suites under `vite preview`; screen readers.

## Module acceptance checklist (Ref §22)
Legend: ✗ not started · ◐ partial · ✓ done

| Module | Functional | Real DSP | Params work | Discoverable | Serialises | Restores | Audio tested | Mod tested | Perf | Limits documented |
|---|---|---|---|---|---|---|---|---|---|---|
| Gen | ◐ (FM/AM/solo left) | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ◐ | ✓ |
| Play | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ◐ (eligible; not individually tested) | ◐ | ✓ |
| Gain | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ◐ | ✓ |
| Time | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ◐ (eligible; not individually tested) | ◐ | ✓ |
| Band | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| Pitch | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| Comb | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| Viz | ✓ | (analysis) | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| Agitation | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| Control | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| Peak | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |

**Gen: what's left:** audio-rate FM/AM/PM between components and from a sidechain input (Ref §2.8–2.9) and solo. Ratio following and randomisation are done.

**Differences from the Reference (deliberate, M2A):** see DSP_NOTES §3 (Play) and §6 (Time) "As implemented". In short: Play's reverse is a crossfaded switch rather than a signed rate passing through zero; one peak resolution (2048 buckets) instead of three; no 6-point high-quality interpolation; files with more channels than the bus wrap (lane l reads file channel l mod F). Time has up to 8 taps (Reference: 16) whose times are ratios of one base time, sends 0–1 (not −1..1), one-pole low/high cut instead of a resonant multimode SVF, 2 allpasses instead of 4, and a fixed cross-feed to the neighbouring lane instead of a rotate amount.

## Known limitations
- **Recording length is limited by the browser's storage quota**, not memory. Chromium typically allows a large share of free disk per site; Safari is stricter and may ask or evict. 32-bit float costs 4 bytes × channels × sample rate per second: about 1.3 GB per hour for stereo at 48 kHz, 5.3 GB per hour for 8 channels. The panel shows an estimate of the time left. Browsers can evict site storage under pressure unless persistence is granted (requested automatically); download important recordings.
- **A single WAV is limited to 4 GiB of audio data** (a RIFF format limit): about 3 h 6 min of stereo 32-bit float at 48 kHz, or 6 h at 16-bit. Longer exports are refused with a reason (export fewer channels or 16-bit). RF64 isn't written.
- **Download vs Save as…:** "download" assembles the file as a Blob (Chromium keeps large Blobs on disk, but other browsers may hold them in memory); "save as…" streams to disk and only exists in Chromium-based browsers (File System Access API).
- **Sample rate:** recordings are made at the audio context's rate (the device's, e.g. 44.1 or 48 kHz). Other rates are produced at export by resampling. The context can't be switched to an arbitrary rate while running.
- **What "output" records:** what you hear, after volume, mute and the limiter (Esc/panic records silence). "Bus" is before the output map and volume, so it can exceed 0 dBFS: kept in float, clipped (and counted) in PCM exports.
- **If the main thread stalls for more than ~3 s** (the buffer pool), frames are lost; they are counted and shown on the recording. Hidden or throttled tabs still record (the audio thread runs; messages are delivered).
- **Closing the tab while recording** keeps everything already stored (written every ~2 s). The last seconds may be missing, and the recording is marked "recovered".
- **→ Play** decodes the whole recording into memory (limit 768 MB as 32-bit audio, about 35 min of stereo at 48 kHz). Longer recordings can still be exported.
- **Listen** previews the first two channels as 16-bit, made on demand.
- **Find unused** scans every saved patch in this browser; files used only by patches elsewhere (exported but not imported here) look unused.
- **Multichannel hardware is unverified in real time** (see the support table): only stereo output exists in the test environment.
- **Per-channel values cover the listed parameters only.** Play's gain and the Gain module's output gain aren't varied per channel (Gain has per-channel trims and mutes; Channels has per-channel gain). Gen components are distributed by position rather than per-channel values.
- **Time:** per-channel delay time scales the shared delay clock (tape glide and the jump crossfade are shared), so very different times per channel in jump mode move in small steps rather than crossfading.
- **Per-channel modulation is control-rate** (every 2.7 ms, smoothed over 8 ms); very fast per-channel modulation is softened.
- **Band** recomputes its gain curve per channel only when a curve parameter differs per channel, which costs more CPU then.
- **Matrix maps** can leave a channel unrouted on purpose; the panel names it, but doesn't prevent it. Maps larger than 256 cells aren't drawn (the summary still applies).
- **Labels are names only:** there are no speaker positions or layouts, by design.
- The input → bus map is shown only while the audio input is on.
- **Morph runs on the main thread** (ARCHITECTURE §26.6): about 60 steps a second, joined by the engine's parameter smoothing. A busy main thread or a hidden tab (timers throttled to ~1 Hz) makes it step coarsely; it never clicks, but a background-tab morph is audibly stepped. Structural differences switch once, at the midpoint, with a crossfade; modules that exist only on one side are not "half present" in between.
- **Morph end A** is the state the morph starts from: choosing a snapshot as A doesn't change the sound until you move the slider or press play, which first moves the patch to A (like Recall) and then glides. Changing morph settings while a morph runs stops it.
- **Module snapshots store the module's saved state** (Play's transport position etc. as in the patch), not a live capture of kernel internals such as delay-line contents or a running envelope.
- **Randomisation is relative to the current state:** the same seed reproduces a result only from the same starting state and intensity. Modulation randomisation adds or varies connections but never removes them (remove by hand; undo reverts a pass).
- **Storage is per browser:** patches and audio live in this browser's IndexedDB. Moving to another browser or machine needs a `.field.zip` (with audio) or `.field.json` (audio relinked by loading the file again). Browsers may evict storage under pressure unless persistence is granted (requested automatically). The unload rescue copy uses localStorage (about 5 MB); a larger patch relies on the IndexedDB write alone.
- **Bundles are uncompressed** (audio is already dense); there's no size limit beyond memory, so a bundle with very long files is large.
- **History** keeps 20 versions per patch; deleted patches keep their history until purged (there is no UI to purge it yet).
- **Latency between parallel paths isn't compensated by the engine.** Band (FFT size) and Pitch spectral mode (FFT size) delay their output; in series that's harmless, but two branches with different latencies mixed together will be offset. Each module aligns its own dry path.
- **Band:** parameters update once per hop (~94 Hz at 2048); an FFT-size change briefly gaps the sound; one shaping band (plus tilt and stripes) rather than a multi-band shaper; no bin redistribution; Freeze captures whatever the current frame is (switch it on while sound is playing).
- **Pitch:** see DSP_NOTES §5: granular doubles transients at large downward ratios and aligns sub-67 Hz material less well; spectral smears transients and has FFT-size latency, no formant preservation; shift mode is inharmonic by design and degrades below ~30 Hz.
- **Comb:** no dispersion allpass; voices above 0.45 × sample rate are silent; very low frequencies with many voices at high decay are loud by nature (the output stays bounded).
- **Viz:** 30 frames per second; scope window ≤ 500 ms; spectrum resolution ≈ 11.7 Hz at 48 kHz (the lowest log bins repeat FFT bins); up to 8 channels shown; spectrogram and waveform history are kept only while the view is open.
- **Modulation, not built** (ARCHITECTURE §7.8): true audio-rate sources (all sources are control-rate, 375 Hz at 48 kHz, interpolated per sample at audio-rate destinations, so very fast modulation, above about 100 Hz, is smoothed); exact resume of trajectories after a reload (they restart from their seeds, so the patch is reproducible but not continued); combine policies other than sum; (Peak's triggers are complete as of M3B.)
- **Per-connection Phase** shifts a trajectory's timing for periodic or interval-based behaviour (Peak's clock, Agitation's glide and pulse-rate); for the continuous random modes it has no audible effect because each instance already has its own random stream.
- **Smoothing on a connection** smooths changes of the source; a new connection still arrives with the 20 ms fade.
- **Esc panics** even while assigning modulation; use the Done button to leave assign mode.
- **Peak:** no held-gate input yet (Gate is a time), so no cycle-while-held mode; one curve for the whole envelope; the audio trigger acts one quantum (2.7 ms) after the onset; Play is currently the only module that emits events.
- **Agitation:** the modulation band on its destinations assumes the full bipolar range even when Range is positive or negative (so it shows more than can be reached).
- **Scopes** show about 2.7 s; values are sent at the telemetry rate (30 Hz) in batches, so a background tab may show gaps.
- **Play:** no time-stretching (speed changes pitch and duration together). A loop that ends at the very end of the file fades out and in across the wrap (a short dip, never a click). Scrubbing follows the pointer through a 12 ms smoother, so very fast flicks are softened. Deep zoom is limited by the 2048-bucket overview (fine detail is not drawn beyond about 2048 points per file).
- **Files:** formats other than WAV, AIFF/AIFF-C PCM and float depend on the browser (Chrome decodes MP3, FLAC, OGG, M4A/AAC; compressed AIFF-C is refused with a message). Decoded audio over 768 MB is refused. Files live in this browser's IndexedDB; a patch moved to another browser shows “missing file” until the file is loaded again.
- **Time:** the memory budget (64 MB) can shorten the maximum time on very wide buses (32 channels × 30 s doesn't fit; the delay is clamped). Tape mode bends pitch by design; use jump for pitch-free time changes. Taps with ratio > 1 can read up to 2× the base time.
- **Triangle anti-aliasing is modest:** 2-point PolyBLAMP gains about 3 dB below 5 kHz and is neutral near 8 kHz. A triangle's own aliasing is already 26–53 dB down; a 4-point BLAMP is noted as a refinement (DSP_NOTES §2).
- **Wires on narrow screens:** hidden below 640 px wide, where the connections list is the routing view.
- **Small targets on desktop:** ports are 15 px (22 px on touch screens), and text-link buttons and badges are 13–16 px tall, below the 24 px WCAG 2.2 target size; they have spacing around them. Drag-to-connect has a keyboard alternative (Enter on a port, then on another); drag-to-modulate has one (+ Assign, then Enter on faders).
- **Space** starts/stops audio only when no control has focus (on a button or fader, Space operates that control). Starting audio while PANIC is engaged stays silent until you press **release**.
- **Not tested outside Chromium**; see "Not verified".
- **Dependencies aren't locked** (no `package-lock.json` yet), so CI builds with the newest versions the `^` ranges allow (DEVELOPMENT.md, "Reproducible installs").
- **Esc always panics,** including while a menu or the library is open (safety first). Click outside to close menus.
- **No feedback-connection UI** yet: loops are refused with an explanation. The engine supports flagged feedback edges for later.
- **CPU meter is coarse** (no `performance.now()` in Chromium's worklet scope).

## Milestone sequence
| # | Milestone | Status |
|---|---|---|
| M1A | Real-time engine foundation | done (confirmed on your machine) |
| M1B | Graph, module framework, workspace | done |
| M2A | Gen, Play, Gain, Time | done |
| M3 | Polyadic modulation engine | done |
| M3B | Modulation sources (Agitation, Control, Peak) | done |
| M4 | Band, Pitch, Comb, Viz | done |
| M5 | Patch management, snapshots, randomisation, morphing | done |
| M6 | Configurable discrete multichannel | done |
| M7 | Recording and WAV export, audio files | done |
| **M8** | Release QA, performance, accessibility, docs, deployment (1.0.0) | **done, awaiting review** |

## Recommended future development
In rough order of value for effort:
1. **A real-machine pass of RELEASE_CHECKLIST** (listening, live site, a DAW opening an export), then Firefox and Safari. Fix what they find before adding features.
2. **Commit `package-lock.json`** and switch CI to `npm ci`; add `npm run test:browser` to CI against `vite preview` (Playwright's Chromium installs in Actions).
3. **Gen audio-rate FM/AM/PM** between components and from a sidechain (Ref §2.8–2.9): the largest gap against the original module plan.
4. **Multichannel hardware check** with a 4–8 output interface; Safari's output channel reporting.
5. **Feedback connections in the UI** (the engine already supports flagged feedback edges).
6. **Latency compensation** between parallel paths with different FFT latencies (Band, Pitch spectral).
7. **Audio-rate modulation sources** (all sources are control-rate at 375 Hz today).
8. **Larger desktop hit targets** (ports, link buttons) and a screen-reader pass.
9. **RF64** export for files over 4 GiB; a purge UI for deleted patches' history.
10. **A way to run the precise CPU meter** (no `performance.now()` in Chromium's worklet scope).
