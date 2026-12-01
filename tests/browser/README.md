# Browser suites

End-to-end checks that drive the built app in Chromium with Playwright: 240 checks across nine suites at 1.0.0, one per milestone. They complement `tests/e2e/*.spec.ts` (the `npm run test:e2e` specs) with deeper checks that reach into the app through the debugging globals (`__atelierEngine`, `__atelierStore`, `__atelierActions`, …).

## Run (from the repository root)
```bash
npm install && npx playwright install chromium
BASE_PATH=/combobulator/ npm run build
BASE_PATH=/combobulator/ npm run preview -- --port 4173 &   # serves dist/ at /combobulator/
npm run test:browser                  # all suites; or: npm run test:browser -- m7
node --experimental-strip-types tests/browser/audit.mjs      # layout, accessibility and performance report
```
`APP_URL` points them at another address (for example the live site: `APP_URL=https://<user>.github.io/<repo>/`; the suites change local browser data in a fresh profile, never your own).

Screenshots and result files go to `test-results/` (`OUT_DIR` overrides). `m7-recording` also uses `python3` with scipy and `ffprobe` to validate exported WAVs when they're installed (it records "ERR" for a missing tool rather than failing).

## Suites
| File | Checks | Covers |
|---|---|---|
| `workspace.mjs` | 30 | cards, insert, wires (drag and click), undo, bypass, reorder, persistence, panic |
| `m2a-modules.mjs` | 19 | Gen, Play (WAV/AIFF, transport, scrub), Time, Gain |
| `m3-modulation.mjs` | 26 | drag-to-modulate, assign mode, live values, editor, cycles refused |
| `m3b-modulators.mjs` | 17 | Agitation, Control, Peak views and triggers |
| `m4-processors.mjs` | 24 | Band, Pitch, Comb, Viz |
| `m5-library-states.mjs` | 42 | patch library, autosave, snapshots, randomise, morph, bundles |
| `m6-multichannel.mjs` | 31 | 1–32 channels, maps, per-channel values and modulation, offline discrete rendering |
| `m7-recording.mjs` | 28 | record, pause, export formats, management, audio files, recovery |
| `m8-release.mjs` | 23 | Space/? keys, keyboard assign, suspend/resume, closed-context recovery, render cascade, contrast, subpath loading |

These were developed and run in headless Chromium in the build environment against an esbuild build of the same sources; they have not yet been run against `vite preview` on a normal machine.
