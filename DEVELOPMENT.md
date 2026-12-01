# DEVELOPMENT

## Requirements
- Node **≥ 22.18** (native TypeScript type-stripping is used to run tests without a framework)
- Chrome or another Chromium browser for development and e2e tests (the only engine tested so far)

## Commands
```bash
npm install                 # first time
npm run dev                 # Vite dev server on http://localhost:5173
npm run typecheck
npm test                    # unit and runtime tests in Node
npm run test:e2e            # Playwright, Chromium, built app under /combobulator/
npm run check:boundaries    # layer rules (ARCHITECTURE §2)
npm run build               # typecheck plus production build to dist/
npm run check:dist          # after a build: assets and worklet resolve under BASE_PATH
BASE_PATH=/combobulator/ npm run build && BASE_PATH=/combobulator/ npm run check:dist && npm run preview
                            # build and preview exactly what GitHub Pages serves
```

## Deployment
The app is a static site: `dist/` after `npm run build` is everything. Audio needs a **secure context** (HTTPS or `localhost`), because AudioWorklet, IndexedDB persistence and the File System Access API are only available there.

### GitHub Pages (the supported path)
1. Push the repository to GitHub.
2. **Settings → Pages → Build and deployment → Source: GitHub Actions**.
3. Push to `main` (or run the workflow by hand from the Actions tab). `.github/workflows/deploy.yml`:
   - installs, runs `npm test` and the boundary check;
   - builds with `BASE_PATH=/<repo>/`, so every asset and the worklet URL carry the subpath;
   - runs `scripts/check-dist.mjs`, which fails the job if `index.html` or the worklet would load from the wrong path;
   - uploads `dist/` and deploys it.
4. The site appears at `https://<user>.github.io/<repo>/`. Check a deployment with the "Live site" part of [RELEASE_CHECKLIST.md](RELEASE_CHECKLIST.md).

The worklet is emitted as `assets/engine.worklet-<hash>.js` by `build/vite-plugin-audio-worklet.ts`, which also writes its base-aware URL into the main bundle. No `.nojekyll` or `404.html` is needed: the Actions deployment serves files as built, and the app has no client-side routes.

### Other hosts
- **User/organisation site or custom domain** (served from `/`): build with `BASE_PATH=/` (the default). For a custom domain on Pages, set it in Settings → Pages; keep `BASE_PATH=/` by changing the workflow's Build step.
- **Any static host** (Netlify, Cloudflare Pages, S3, nginx): build with the path the site is served from, upload `dist/`. Serve `.js` as `text/javascript` (AudioWorklet refuses other types).
- **Moving hosts changes the origin**, and browser storage is per origin: patches, audio files and recordings don't move with it. Export `.field.zip` bundles first.

### Reproducible installs
There is no `package-lock.json` yet: the project was built in an environment without registry access, so a lockfile couldn't be generated. CI therefore resolves the newest versions allowed by the `^` ranges in `package.json` on every run, so a dependency release could change or break a build. To pin it: run `npm install` once on a normal machine, commit `package-lock.json`, then switch the workflow's Install step to `npm ci` and add `cache: npm` to `setup-node` (both marked in the workflow).

## Code conventions
- **TypeScript strict**, with `noUncheckedIndexedAccess` on.
- **Erasable syntax only** (`erasableSyntaxOnly`): no `enum`, no `namespace`, no constructor parameter properties. Use string unions and `as const` objects. This keeps every `.ts` file runnable by Node directly.
- **Relative imports include the `.ts`/`.tsx` extension** (`allowImportingTsExtensions`), for the same reason.
- `import type` for type-only imports (`verbatimModuleSyntax`).
- **Audio-thread code** (`core`, `audio/dsp`, `audio/runtime`, `audio/worklets`, module descriptors and kernels):
  - no DOM, no Web Audio objects, no React, no `fetch`, no dynamic `import()`
  - **never allocate inside `process()`, `tickConnection()` or any per-quantum path**: no `new`, array literals, closures, `.map/.filter`, spreads, or string building
  - use preallocated `Float32Array`/`Float64Array` and index loops
  - never throw from `process()`. The runtime guard is a safety net, not a control-flow mechanism
- **Naming the three parameter values:** variables are always `nominal…`, `modulated…` or `effective…`, never a bare `value` when the distinction matters.
- One module per folder: `descriptor.ts`, `kernel.ts`, `view.tsx`, plus `README.md` (behaviour notes and limitations).
- Prefer small, explicit code over abstraction layers [Spec rule 23].

## Adding a module
1. Create `src/modules/<category>/<name>/descriptor.ts`, implementing `ModuleDescriptor`.
2. Create `kernel.ts`, implementing `DspKernel` (or `ModulatorKernel`).
3. Create `view.tsx`. Most modules render generic `ParamControl`s from the descriptor, plus a custom display.
4. Register it in `registry.descriptors.ts`, `registry.kernels.ts` and `registry.views.ts`.
5. Add tests in `tests/runtime/modules/<name>.test.ts` and a fixture patch.
6. Update `PROJECT_STATUS.md` (the acceptance checklist) and `DSP_NOTES.md`.

## Development log
| Date | Step | Summary |
|---|---|---|
| 2026-12-01 | M8 | Final QA: audit of layout (4 viewports), accessibility (names, focus, contrast, sizes), keyboard reachability and performance. Fixed a render cascade (7 → 2 React commits per edit; inline callback ref), ~220 → ~64 forced layouts/s from canvas size reads, low-contrast and 9 px text, closed-context recovery, Resume label. Added Space / ? keys, a dist check in CI, inline favicon, release checklist and QA matrix. 1.0.0. |
| 2026-12-01 | M7 | Recording on the audio thread, chunked storage with crash recovery, streamed WAV export (16/24/32f, resampling), recordings and audio-file management. |
| 2026-12-01 | M6 | Configurable 1–32 channel bus, output and input maps, per-channel parameter values and modulation, Channels module and panel. |
| 2026-12-01 | M5 | Patch library with autosave and history, bundles, snapshots, randomisation, morphing. |
| 2026-11-30 | M4 | Band, Pitch, Comb, Viz. |
| 2026-11-30 | M3 / M3B | Polyadic modulation engine; Agitation, Control, Peak. |
| 2026-11-30 | M2A | Gen, Play, Gain, Time. |
| 2026-11-30 | Prompt 0 | Workspace was empty, so a fresh project was created. Architecture, interfaces, docs, build and deploy config written. No engine code yet. |
| 2026-11-30 | M1B | Module framework in use (Gen, Gain), pure patch commands, store, undo, engine sync, serialisation, session persistence, workspace UI. Browser testing caught layering bugs (wires, slots and ports) and a ref-timing bug in wire measurement; all fixed. |
| 2026-11-30 | M1A | Engine foundation: runtime, facade, parameters, graph compiler, safety, worklet plugin, test panel, 74 tests and the browser smoke run. Worklet loading moved to a custom plugin after weighing Vite's unbundled dev workers. Three bugs caught by tests (limiter release, edge fade-out and disposal, smoothing settle). |

## Worklet development
- Worklet code is everything reachable from `src/audio/worklets/engine.worklet.ts` (the runtime, DSP, kernels, descriptors and core).
- In `npm run dev`, editing any of those files triggers a full page reload. Click **Start audio** again afterwards; a worklet can't be hot-swapped.
- Add a new worklet by adding an entry to `audioWorkletPlugin({...})` in `vite.config.ts` and importing `virtual:atelier-worklet/<name>`.
- `window.__atelierEngine` exposes the engine in the browser console for debugging (for example `__atelierEngine.getStatus()`).

## Environment note (for the build sessions)
The workspace used to build this project has no registry access, so `vite`, `@vitejs/plugin-react` and `@types/react` were never installed there. Verification used TypeScript (React components against a minimal type stand-in), Node's test runner, an esbuild build with the same worklet bundler served under `/combobulator/`, and headless Chromium via Playwright (Firefox and WebKit binaries weren't available). The real `npm run build` runs in CI on every push (one CI failure, a strict-typing error in a test at M5, was fixed the same day). `npm run dev` was run on a normal machine at M1A; `npm run test:e2e` has not been run with the real `@playwright/test` (the specs were run through a stand-in).
