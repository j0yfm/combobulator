# CHANGELOG

All notable changes are recorded here. Format: [Keep a Changelog](https://keepachangelog.com/). Versions follow milestones until 1.0.

## [Unreleased]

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
