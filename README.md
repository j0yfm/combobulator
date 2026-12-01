# COMBOBULATOR

A browser-based modular laboratory for experimental sound: generators, processors and stochastic modulators chained together and reshaped in real time. It runs entirely in the browser as a static site, with no server, accounts or external services. Your patches, audio files and recordings stay in your browser.

**Live:** https://j0yfm.github.io/combobulator/ (rebuilt on every push to `main`)

> **Status: 1.0.0 (Milestone 8).** All planned modules, polyadic modulation, patch management, morphing, 1–32 channel buses and recording work. Tested in Chromium (desktop). Firefox and Safari have not been tested. See [PROJECT_STATUS.md](PROJECT_STATUS.md) for what is verified and what isn't.

This is an original implementation inspired by the creative paradigm of modular sound-processing environments such as GRM Tools Atelier. It contains no proprietary code, assets or visual design. Formerly the working title _ATELIER//FIELD_; internal identifiers (patch format `atelier-field/patch`, IndexedDB `atelier-field`) keep that name so existing patches stay compatible.

## What's in it
- **Generators:** Gen (multi-component oscillator with ratios, detune, spread and randomisation), Play (audio-file playback with loop, scrub, reverse and speed)
- **Processors:** Time (multi-tap delay, saturating feedback), Band (spectral shaping), Pitch (granular, spectral and frequency-shift), Comb (resonators), Gain (level, pan, width, channel trims), Channels (fold, expand, place, rotate)
- **Analysis:** Viz (scope, spectrum, spectrogram, meters)
- **Modulators:** Agitation (stochastic trajectories), Control (macros), Peak (triggered envelopes). Modulation is **polyadic**: one source drives many destinations, and each connection runs its own independent trajectory
- **Multichannel:** a bus of 1–32 discrete channels, mapped to your outputs, with per-channel parameter values and per-channel modulation
- **Patches:** autosave, a patch browser with history, `.field.json` / `.field.zip` (with audio) export and import
- **States:** module and patch snapshots, constrained randomisation with seeds and locks, morphing between snapshots
- **Recording:** record what you hear, the whole bus or one module; export WAV (16-bit, 24-bit, 32-bit float; 44.1–96 kHz; multichannel)

## Getting started
1. Open the app and press **Space** or click **▶ Start audio** (browsers need a click or key press before sound). The first patch is Gen → Gain.
2. Click **+** between cards to insert a module. Drag faders (Shift = fine), use the wheel or arrow keys, double-click to reset, or press Enter to type a value.
3. **Connect** by dragging from one port to another, or click one then the other. Click a wire and press Delete to remove it. **auto-route** keeps modules wired left to right; your own connections stay alongside.
4. **Modulate** by dragging a modulator's ◎ handle onto any fader, or click **+ Assign** and click several faders.
5. **Patches** opens the patch browser; **States** holds snapshots, morphing and randomisation; **N→M** opens the Channels panel; **● Rec** records; **Audio** lists recordings and audio files.
6. **Esc** is panic (instant silence). **?** opens help with every shortcut.

### Keyboard
| Key | Action |
|---|---|
| Space | start / stop audio (when no control has focus) |
| Esc | panic: instant silence, also stops a morph |
| Ctrl/Cmd+Z, Ctrl/Cmd+Shift+Z or Ctrl+Y | undo, redo |
| Ctrl/Cmd+S | save a revision now |
| Shift+R | record / stop recording |
| ? | help |
| Tab / Shift+Tab | move between controls |
| ←/→ on a fader | adjust (Shift = fine); Enter types a value |
| Delete, Ctrl+D, B, Alt+←/→ on a card | remove, duplicate, bypass, move |

## Browser support
| Browser | Status |
|---|---|
| Chrome / Edge / other Chromium, desktop | tested: automated checks in headless Chromium; the app has also been used by hand on a desktop Chromium browser during development |
| Firefox, Safari | **not tested**. They support AudioWorklet, so the app should load, but nothing has been verified. "Save as…" for exports needs Chromium (other browsers download instead). |
| Tablets | layout adapts (larger touch targets, wrapping toolbar); verified only by emulated viewports, not on a real tablet |
| Phones | not a target; the layout works below 640 px but routing is list-only there |

## Run locally
```bash
npm install
npm run dev        # http://localhost:5173
npm test           # 359 unit and runtime tests (Node ≥ 22.18)
npm run build      # typecheck and production build to dist/
```
Details: [DEVELOPMENT.md](DEVELOPMENT.md).

## Deploy to GitHub Pages
1. Fork or push this repository to GitHub.
2. **Settings → Pages → Source: GitHub Actions.**
3. Push to `main`. The workflow tests, builds with the base path `/<repo>/` and deploys to `https://<user>.github.io/<repo>/`.

More (custom domains, other hosts, checking a deployment): [DEVELOPMENT.md](DEVELOPMENT.md#deployment). Before tagging a release, follow [RELEASE_CHECKLIST.md](RELEASE_CHECKLIST.md).

## Documents
- [ARCHITECTURE.md](ARCHITECTURE.md): engine, graph, modulation, multichannel, storage, recording, UI, performance
- [DSP_NOTES.md](DSP_NOTES.md): algorithms and DSP limitations for each module
- [TESTING.md](TESTING.md): test layers, the full QA matrix and results
- [DEVELOPMENT.md](DEVELOPMENT.md): setup, conventions, adding modules, deployment, development log
- [PROJECT_STATUS.md](PROJECT_STATUS.md): what works, what's verified, known limitations, future work
- [RELEASE_CHECKLIST.md](RELEASE_CHECKLIST.md): steps before a release
- [CHANGELOG.md](CHANGELOG.md)
