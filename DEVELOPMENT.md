# DEVELOPMENT

## Requirements
- Node **≥ 22.18** (native TypeScript type-stripping is used to run tests without a framework)
- Chrome or another Chromium browser for development and e2e tests

## Commands
```bash
npm install                 # first time
npm run dev                 # Vite dev server on http://localhost:5173
npm run typecheck
npm test                    # unit and runtime tests in Node
npm run test:e2e            # Playwright, Chromium, built app under /combobulator/
npm run check:boundaries    # layer rules (ARCHITECTURE §2)
npm run build               # typecheck plus production build to dist/
BASE_PATH=/combobulator/ npm run build && npm run preview   # test GitHub Pages subpath locally
```

## Deployment (GitHub Pages)
1. Push to a GitHub repository.
2. **Settings → Pages → Build and deployment → Source: GitHub Actions**.
3. Push to `main`. `.github/workflows/deploy.yml` tests, builds with `BASE_PATH=/<repo>/` and deploys.
4. The site appears at `https://<user>.github.io/<repo>/`.
5. After the first successful `npm install`, commit `package-lock.json` and switch the workflow to `npm ci`.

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
| 2026-11-30 | Prompt 0 | Workspace was empty, so a fresh project was created. Architecture, interfaces, docs, build and deploy config written. No engine code yet. |
| 2026-11-30 | M1B | Module framework in use (Gen, Gain), pure patch commands, store, undo, engine sync, serialisation, session persistence, workspace UI. Browser testing caught layering bugs (wires, slots and ports) and a ref-timing bug in wire measurement; all fixed. |
| 2026-11-30 | M1A | Engine foundation: runtime, facade, parameters, graph compiler, safety, worklet plugin, test panel, 74 tests and the browser smoke run. Worklet loading moved to a custom plugin after weighing Vite's unbundled dev workers. Three bugs caught by tests (limiter release, edge fade-out and disposal, smoothing settle). |

## Worklet development
- Worklet code is everything reachable from `src/audio/worklets/engine.worklet.ts` (the runtime, DSP, kernels, descriptors and core).
- In `npm run dev`, editing any of those files triggers a full page reload. Click **Start audio** again afterwards; a worklet can't be hot-swapped.
- Add a new worklet by adding an entry to `audioWorkletPlugin({...})` in `vite.config.ts` and importing `virtual:atelier-worklet/<name>`.
- `window.__atelierEngine` exposes the engine in the browser console for debugging (for example `__atelierEngine.getStatus()`).

## Environment note (for this build session)
The workspace used to build this project has no network access for package installs, so `vite` and `@vitejs/plugin-react` could not be installed or run there. Verification used TypeScript, Node's test runner, an esbuild build with the same worklet bundler, and headless Chromium via Playwright. A full `npm install && npm run build && npm run dev` is the first thing to run on a normal machine.
