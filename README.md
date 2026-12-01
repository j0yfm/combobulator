# COMBOBULATOR

A browser-based modular laboratory for experimental sound: generators, processors and stochastic modulators chained together and reshaped in real time. It runs entirely in the browser, as a static site on GitHub Pages, with no server, accounts or external services.

> **Status: Milestone 1B.** A working modular workspace: Gen (multi-oscillator generator) and Gain modules, free routing with undo, and patches that persist. Modulation and the other processors come next. See [PROJECT_STATUS.md](PROJECT_STATUS.md).

This is an original implementation inspired by the creative paradigm of modular sound-processing environments such as GRM Tools Atelier. It contains no proprietary code, assets or visual design. Formerly the working title _ATELIER//FIELD_. Internal identifiers (patch format `atelier-field/patch`, IndexedDB `atelier-field`) keep that name so existing patches and sessions stay compatible.

## What it will do
- **Generators:** Gen (multi-component oscillator laboratory with audio-rate FM and AM), Play (manipulable audio-file playback)
- **Processors:** Band (spectral), Pitch (granular, spectral and frequency-shift modes), Time (multi-tap delay with saturating feedback), Comb (resonators), Gain (level and channel distribution)
- **Analysis:** Viz (scope, spectrum, spectrogram, meters)
- **Modulators:** Agitation (stochastic trajectories), Control (macros), Peak (triggered envelopes), all with **polyadic** modulation: one source, many destinations, each connection with its own independent trajectory
- **Discrete multichannel:** 1–32 lanes with no stereo assumption
- Snapshots, constrained randomisation, morphing, local patch storage, WAV recording (16/24/32f, multichannel)

## How to use it
1. Open the app and click **▶ Start audio** (browsers need a click before sound). The default patch is Gen → Gain.
2. Press **+** between cards to insert a module. Drag faders (Shift = fine), use the wheel or arrow keys, double-click to reset, or press Enter to type a value.
3. **Connect** by dragging from a port to another port (or click one, then the other). Click a wire and press Delete to remove it. **auto-route** keeps modules wired left to right; your own connections are kept alongside.
4. Reorder with the ⠿ grip or ◂ ▸; ⏻ bypasses, ⧉ duplicates, × removes. Ctrl+Z / Ctrl+Shift+Z undo and redo everything.
5. **Esc** is panic (instant silence). **?** lists every shortcut.
6. Your patches are saved in the browser automatically. **Patches** opens the patch browser (new, open, duplicate, history, import, export as `.field.json` or as a `.field.zip` with the audio files); **States** holds snapshots, morphing and randomisation. The **N→M** button opens the Channels panel (bus width 1–32, outputs, channel maps and labels). **● Rec** records what you hear (or the whole bus, or one module); **Audio** lists recordings (export as 16/24-bit or 32-bit float WAV, or send to Play) and your audio files.

_Planned:_ drag a modulator's handle onto any parameter (Milestone 3).
5. Import audio by dropping a file on a Play module or using its **Load** button (WAV, FLAC, AIFF, plus anything else your browser decodes).
6. Save patches from the patch browser. They're stored in your browser (IndexedDB) and can be exported as files.
7. Record with the record button. Recordings can be downloaded as WAV or dropped back in as a Play module.

## Live version
**https://j0yfm.github.io/combobulator/** is rebuilt and redeployed automatically on every push to `main`.

## Run locally
```bash
npm install
npm run dev        # http://localhost:5173, then click "Start audio"
npm test           # 138 unit and runtime tests
```
Requires Node ≥ 22.18 and a Chromium-based browser. More detail in [DEVELOPMENT.md](DEVELOPMENT.md).

## Deploy to GitHub Pages
Set **Settings → Pages → Source** to **GitHub Actions**, then push to `main`. The included workflow builds with the right base path (`/<repo>/`) and deploys. Details are in [DEVELOPMENT.md](DEVELOPMENT.md#deployment-github-pages).

## Documents
- [ARCHITECTURE.md](ARCHITECTURE.md): engine, graph, modulation, multichannel, storage, UI
- [DSP_NOTES.md](DSP_NOTES.md): algorithms for each module
- [TESTING.md](TESTING.md): test strategy, matrix and results
- [DEVELOPMENT.md](DEVELOPMENT.md): setup, conventions, adding modules, development log
- [PROJECT_STATUS.md](PROJECT_STATUS.md): what works, milestones, acceptance checklist
- [CHANGELOG.md](CHANGELOG.md)
