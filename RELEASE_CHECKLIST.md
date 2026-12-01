# RELEASE_CHECKLIST

Work through this before tagging a release or telling people about a deployment. Tick each box in the release's PR or issue. Who can do each step is marked: **CI** (runs automatically), **dev** (a developer's machine), **you** (a person listening and looking).

## 1. Code and automated checks
- [ ] **CI** `npm test` passes (359 tests at 1.0.0; in CI the WAV independent-reader test skips without scipy/ffprobe)
- [ ] **CI** `npm run check:boundaries` passes
- [ ] **CI** `npm run build` (strict typecheck + Vite build with `BASE_PATH=/<repo>/`) passes
- [ ] **CI** `scripts/check-dist.mjs` passes (assets and worklet under the base path)
- [ ] **dev** `npm run test:e2e` passes in Chromium
- [ ] **dev** no new `console.error` or warnings when the app loads, starts audio and stops
- [ ] Version bumped in `package.json` and `APP_VERSION` (`src/core/patch/document.ts`); the Help panel shows it
- [ ] `CHANGELOG.md` has the release section; `PROJECT_STATUS.md` "Last updated" and the verified/unverified lists are current
- [ ] If the patch schema changed: a migration exists, `schemaVersion` bumped, old fixtures in `tests/fixtures/patches/` still load

## 2. Live site (after the deploy job finishes)
- [ ] **you** The Pages URL loads with no 404s in the Network panel (worklet `assets/engine.worklet-*.js` loads with status 200)
- [ ] **you** **Start audio** gives sound from the default patch; **Stop** fades out
- [ ] **you** A hard reload restores the last patch
- [ ] **you** Previous data survived the update: patches in the browser, audio files, recordings (open one of each)
- [ ] **you** An exported `.field.zip` from the previous release imports

## 3. Listening (needs ears and speakers or headphones; can't be automated)
Use moderate volume. Esc silences everything.
- [ ] **you** No clicks when: starting and stopping audio; inserting, removing, bypassing and reordering modules while playing; changing a wire while playing; recalling a snapshot; morphing
- [ ] **you** Time feedback above 100% stays bounded (saturates, never runs away); the limiter catches it
- [ ] **you** Panic (Esc) is instant; the **release** button next to PANIC fades back in
- [ ] **you** Play: loop points and reverse are click-free; scrubbing is smooth
- [ ] **you** Pitch, Band and Comb sound as described in DSP_NOTES at default settings and at extremes
- [ ] **you** A recording exported as 24-bit WAV plays correctly in another application (DAW or audio editor) and matches what you heard

## 4. Platforms (note which you could test)
- [ ] **you** Chrome or Edge, desktop: full pass of sections 2–3
- [ ] **you** Firefox desktop: loads, plays, saves, records (untested as of 1.0.0)
- [ ] **you** Safari macOS: loads, plays, saves, records (untested as of 1.0.0)
- [ ] **you** A tablet (touch): insert, connect by tap-tap, faders, panels (untested on a real device as of 1.0.0)
- [ ] **you** A multichannel interface (> 2 outputs): set the bus and outputs to 4 or 8; each output carries its own channel (untested as of 1.0.0)
- [ ] **you** Bluetooth or device change while playing: the app shows **Resume audio** if the browser paused it, and resumes

## 5. Accessibility spot check
- [ ] **you** Tab through the top bar and one card: every stop shows the amber focus ring and has a sensible name (screen reader if available)
- [ ] **you** Every action in "Getting started" in README is possible with the keyboard alone except drag-to-connect (click-to-connect with Enter works)

## 6. Tag and record
- [ ] `git tag vX.Y.Z && git push --tags`
- [ ] Add the results (what was checked, on what) to `TESTING.md` §7 "Results log"
- [ ] Known problems found during this list are in `PROJECT_STATUS.md` "Known limitations" or filed as issues
