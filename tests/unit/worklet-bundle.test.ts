/**
 * The shipped worklet bundle: built exactly as the Vite plugin builds it,
 * then evaluated in a simulated AudioWorkletGlobalScope. This verifies the
 * bundle is self-contained, registers the processor, answers over its port,
 * and renders audio.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { bundleWorklet, type EsbuildLike } from '../../build/bundle-worklet.ts';
import { ENGINE_PROCESSOR_NAME, type EngineReport } from '../../src/types/protocol.ts';
import { compileGraph } from '../../src/core/graph/compile.ts';
import { descriptorRegistry } from '../../src/modules/registry.descriptors.ts';
import { addModule, autoChain, createGraph, createModuleInstance } from '../../src/core/graph/ops.ts';

const root = fileURLToPath(new URL('../..', import.meta.url));

async function loadEsbuild(): Promise<EsbuildLike | null> {
  try {
    return (await import('esbuild')) as unknown as EsbuildLike;
  } catch {
    return null;
  }
}

test('engine worklet bundles into one self-contained module and runs in a worklet-like scope', async (t) => {
  const esbuild = await loadEsbuild();
  if (!esbuild) return t.skip('esbuild not installed (run npm install)');

  const { code, inputs } = await bundleWorklet(esbuild, `${root}src/audio/worklets/engine.worklet.ts`, { minify: true, absWorkingDir: root });
  assert.ok(!/^\s*import\s/m.test(code) && !/\bimport\s*\(/.test(code), 'no static or dynamic imports remain');
  assert.ok(!/\b(window|document)\./.test(code), 'no DOM access in the worklet');
  assert.ok(inputs.some((f) => f.includes('EngineRuntime')), 'runtime is included');

  // Simulated AudioWorkletGlobalScope.
  const g = globalThis as Record<string, unknown>;
  const registered = new Map<string, new (o?: unknown) => { process: (i: Float32Array[][], o: Float32Array[][]) => boolean }>();
  const posted: EngineReport[] = [];
  class FakeProcessor {
    port = { postMessage: (m: EngineReport) => posted.push(m), onmessage: null as null | ((e: { data: unknown }) => void) };
  }
  g['AudioWorkletProcessor'] = FakeProcessor;
  g['registerProcessor'] = (name: string, ctor: never) => registered.set(name, ctor);
  g['sampleRate'] = 48000;
  try {
    await import(`data:text/javascript;base64,${Buffer.from(code).toString('base64')}`);
    const Ctor = registered.get(ENGINE_PROCESSOR_NAME);
    assert.ok(Ctor, 'processor registered under the shared name');
    const proc = new Ctor({ processorOptions: { hardwareOutputChannels: 2 } }) as unknown as FakeProcessor & { process: (i: Float32Array[][], o: Float32Array[][]) => boolean };
    assert.equal(posted[0]?.type, 'ready');

    const graph = autoChain(addModule(createGraph(), createModuleInstance(descriptorRegistry.get('test-signal')!, { id: 'ts', params: { level: -6 } })), descriptorRegistry);
    const { plan } = compileGraph(graph, descriptorRegistry, { channels: 2 }, 1);
    proc.port.onmessage!({ data: structuredClone({ type: 'graph/apply', plan, fadeMs: 5 }) });
    assert.ok(posted.some((m) => m.type === 'graph/applied'));

    const out = [new Float32Array(128), new Float32Array(128)];
    let max = 0;
    for (let q = 0; q < 50; q++) {
      assert.equal(proc.process([[]], [out]), true, 'process keeps the node alive');
      for (const x of out[0]!) max = Math.max(max, Math.abs(x));
    }
    assert.ok(max > 0.4 && max < 0.51, `rendered peak ${max}`);
  } finally {
    delete g['AudioWorkletProcessor'];
    delete g['registerProcessor'];
    delete g['sampleRate'];
  }
});
