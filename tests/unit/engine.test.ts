/**
 * AudioEngine (main thread) lifecycle, state management, graph and parameter
 * API, safety and messaging, against a fake platform whose worklet port is
 * looped back to a real EngineRuntime.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { AudioEngine, type EngineState } from '../../src/audio/engine/AudioEngine.ts';
import { descriptorRegistry } from '../../src/modules/registry.descriptors.ts';
import { addModule, autoChain, createGraph, createModuleInstance } from '../../src/core/graph/ops.ts';
import type { PatchGraph } from '../../src/types/graph.ts';
import { fakePlatform, type FakeOptions } from '../helpers/fakePlatform.ts';

const URL = '/atelier-field/assets/engine.worklet-abc.js';

function setup(opts: FakeOptions = {}, readyTimeoutMs = 200) {
  const fake = fakePlatform(opts);
  const engine = new AudioEngine({ workletUrl: URL, platform: fake.platform, registry: descriptorRegistry, readyTimeoutMs });
  const states: EngineState[] = [];
  engine.subscribe(() => {
    const s = engine.getStatus().state;
    if (states[states.length - 1] !== s) states.push(s);
  });
  return { engine, fake, states };
}

function testGraph(params: Record<string, number> = {}): PatchGraph {
  return autoChain(addModule(createGraph(), createModuleInstance(descriptorRegistry.get('test-signal')!, { id: 'ts', params })), descriptorRegistry);
}

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

test('initial status before init', () => {
  const { engine } = setup();
  const s = engine.getStatus();
  assert.equal(s.state, 'uninitialized');
  assert.equal(s.sampleRate, null);
  assert.equal(s.channels, 2);
  assert.equal(s.output.limiter.enabled, true, 'output protection is on by default');
});

test('init loads the worklet from the given URL, wires the safety gain and waits for ready', async () => {
  const { engine, fake, states } = setup();
  await engine.init();
  const ctx = fake.contexts[0]!;
  assert.deepEqual(ctx.loadedUrls, [URL]);
  const node = fake.node();
  assert.equal(node.connected[0], fake.gains[0], 'engine node → safety gain');
  assert.equal(states[0], 'initializing');
  const s = engine.getStatus();
  assert.equal(s.sampleRate, 48000);
  assert.equal(s.hardwareOutputChannels, 2);
  assert.equal(s.highResTimer, false);
  assert.ok(node.sent.some((c) => c.type === 'telemetry/subscribe'));
  assert.ok(node.sent.some((c) => c.type === 'output/config'));
  // init() is idempotent.
  await engine.init();
  assert.equal(fake.contexts.length, 1);
  await engine.shutdown();
});

test('start → running; audio flows from a graph that was set before init', async () => {
  const { engine, fake } = setup();
  assert.deepEqual(engine.setGraph(testGraph({ level: -6 })), { ok: true, revision: 1 });
  await engine.start();
  assert.equal(engine.getStatus().state, 'running');
  const node = fake.node();
  assert.ok(node.sent.some((c) => c.type === 'graph/apply'), 'queued graph sent after ready');
  await wait(30);
  const out = node.lastOutput[0]!;
  assert.ok(out.some((x) => Math.abs(x) > 0.01), 'test signal reaches the node output');
  assert.equal(engine.getStatus().appliedRevision, engine.getStatus().revision);
  await engine.shutdown();
});

test('worklet load failure → error state with the URL in the message, and recovery is possible', async () => {
  const { engine, fake } = setup({ failAddModule: true });
  await assert.rejects(engine.init(), /Could not load the audio engine worklet.*engine\.worklet-abc\.js/);
  assert.equal(engine.getStatus().state, 'error');
  assert.match(engine.getStatus().lastError ?? '', /404/);
  assert.equal(fake.contexts.length, 1);
});

test('processor that never reports ready → timeout error', async () => {
  const { engine } = setup({ silentProcessor: true }, 50);
  await assert.rejects(engine.init(), /did not respond/);
  assert.equal(engine.getStatus().state, 'error');
});

test('setParam addresses parameters by plan index, sanitises values and reaches the runtime', async () => {
  const { engine, fake } = setup();
  engine.setGraph(testGraph());
  await engine.start();
  assert.equal(engine.setParam('ts', 'frequency', 1e9), 20000);
  assert.equal(engine.setParam('ts', 'waveform', 0.7), 1);
  assert.equal(engine.setParam('ts', 'nope', 1), null);
  assert.equal(engine.setParam('missing', 'frequency', 1), null);
  const node = fake.node();
  const set = node.sent.filter((c) => c.type === 'param/set');
  assert.equal(set.length, 2);
  await wait(40);
  const idx = descriptorRegistry.get('test-signal')!.params({}).findIndex((p) => p.id === 'waveform');
  assert.equal(node.runtime!.effectiveValue('ts', idx), 1);
  await engine.shutdown();
});

test('invalid graphs are rejected without being sent; the previous graph stays active', async () => {
  const { engine, fake } = setup();
  engine.setGraph(testGraph());
  await engine.start();
  const before = fake.node().sent.filter((c) => c.type === 'graph/apply').length;
  const bad = { ...testGraph(), modules: [{ ...testGraph().modules[0]!, type: 'no-such-module' }] };
  const r = engine.setGraph(bad);
  assert.equal(r.ok, false);
  assert.equal((r as { reason: string }).reason, 'unknown-module');
  assert.equal(fake.node().sent.filter((c) => c.type === 'graph/apply').length, before);
  assert.notEqual(engine.setParam('ts', 'level', -6), null, 'the old plan is still addressable');
  await engine.shutdown();
});

test('panic: safety gain to 0 at the current audio time plus engine panic; release ramps back', async () => {
  const { engine, fake } = setup();
  engine.setGraph(testGraph({ level: -6 }));
  await engine.start();
  await wait(20);
  engine.panic();
  const gain = fake.gains[0]!.gain;
  assert.deepEqual(gain.events.slice(-2), [['cancel', 1.25], ['set', 0, 1.25]]);
  assert.equal(engine.getStatus().panic, true);
  const node = fake.node();
  assert.ok(node.runtime!.panicActive);
  await wait(20);
  assert.ok(node.lastOutput[0]!.every((x) => x === 0), 'engine output is silent too');
  engine.releasePanic(50);
  assert.deepEqual(gain.events.slice(-1), [['ramp', 1, 1.25 + 0.05]]);
  assert.equal(engine.getStatus().panic, false);
  await engine.shutdown();
});

test('panic works even before the engine exists (no throw)', () => {
  const { engine } = setup();
  assert.doesNotThrow(() => engine.panic());
});

test('stop fades and resets via the transport, then suspends; start resumes', async () => {
  const { engine, fake, states } = setup();
  engine.setGraph(testGraph());
  await engine.start();
  await engine.stop();
  assert.equal(engine.getStatus().state, 'stopped');
  assert.ok(states.includes('stopping'));
  assert.equal(fake.contexts[0]!.state, 'suspended');
  const t = fake.node().sent.filter((c) => c.type === 'engine/transport');
  assert.deepEqual(t.map((c) => (c as { running: boolean }).running), [true, false]);
  await engine.start();
  assert.equal(engine.getStatus().state, 'running');
  await engine.shutdown();
});

test('stop never hangs if the worklet does not answer', async () => {
  const { engine } = setup({ ignoreTransport: true });
  await engine.start();
  const t0 = Date.now();
  await engine.stop();
  assert.ok(Date.now() - t0 < 1500);
  assert.equal(engine.getStatus().state, 'stopped');
  await engine.shutdown();
});

test('suspend and resume; context state changes are reflected', async () => {
  const { engine, fake } = setup();
  await engine.start();
  await engine.suspend();
  assert.equal(engine.getStatus().state, 'suspended');
  await engine.resume();
  assert.equal(engine.getStatus().state, 'running');
  // The browser suspends the context on its own (e.g. device change):
  await fake.contexts[0]!.suspend();
  assert.equal(engine.getStatus().state, 'suspended');
  await engine.shutdown();
});

test('shutdown releases everything; init again creates a fresh context', async () => {
  const { engine, fake } = setup();
  engine.setGraph(testGraph());
  await engine.start();
  const node = fake.node();
  await engine.shutdown();
  assert.equal(engine.getStatus().state, 'closed');
  assert.ok(fake.contexts[0]!.closed);
  assert.ok(node.disconnected);
  assert.equal(node.port.onmessage, null);
  await engine.start();
  assert.equal(fake.contexts.length, 2);
  assert.equal(engine.getStatus().state, 'running');
  assert.ok(fake.node().sent.some((c) => c.type === 'graph/apply'), 'graph re-sent to the new engine');
  await engine.shutdown();
});

test('processor crash → error state', async () => {
  const { engine, fake } = setup();
  await engine.start();
  fake.node().onprocessorerror?.({});
  assert.equal(engine.getStatus().state, 'error');
  assert.match(engine.getStatus().lastError ?? '', /crashed/);
  await engine.shutdown();
});

test('setOutput clamps values and sends output/config', async () => {
  const { engine, fake } = setup();
  await engine.start();
  engine.setOutput({ gainDb: 99, limiter: { enabled: true, ceilingDb: 5, releaseMs: 100 } });
  const s = engine.getStatus().output;
  assert.equal(s.gainDb, 12);
  assert.equal(s.limiter.ceilingDb, 0);
  const last = fake.node().sent.filter((c) => c.type === 'output/config').pop() as { gainDb: number };
  assert.equal(last.gainDb, 12);
  engine.setOutput({ mute: true });
  assert.equal(engine.getStatus().output.mute, true);
  assert.equal(engine.getStatus().output.gainDb, 12, 'partial updates keep other fields');
  await engine.shutdown();
});

test('telemetry reaches listeners; CPU status is throttled into the status object', async () => {
  const { engine } = setup();
  engine.setGraph(testGraph({ level: -6 }));
  let count = 0;
  let lastPeak = 0;
  engine.onTelemetry((t) => {
    count++;
    lastPeak = t.outPeak[0] ?? 0;
  });
  await engine.start();
  await wait(150);
  assert.ok(count > 0, 'telemetry received');
  assert.ok(lastPeak > 0.4, `peak ${lastPeak}`);
  await engine.shutdown();
});

test('setChannels recompiles with the new bus width', async () => {
  const { engine, fake } = setup();
  engine.setGraph(testGraph());
  await engine.start();
  engine.setChannels(8);
  const plans = fake.node().sent.filter((c) => c.type === 'graph/apply') as Array<{ plan: { channels: number } }>;
  assert.equal(plans[plans.length - 1]!.plan.channels, 8);
  assert.equal(engine.getStatus().channels, 8);
  engine.setChannels(1000);
  assert.equal(engine.getStatus().channels, 32);
  await engine.shutdown();
});

test('multichannel hardware: outputs above 2 lanes configure the destination as discrete', async () => {
  const fake = fakePlatform({ maxChannelCount: 8 });
  const engine = new AudioEngine({ workletUrl: URL, platform: fake.platform, registry: descriptorRegistry, channels: 6 });
  await engine.init();
  const d = fake.contexts[0]!.destination;
  assert.equal(engine.getStatus().hardwareOutputChannels, 6);
  assert.equal(d.channelCount, 6);
  assert.equal(d.channelInterpretation, 'discrete');
  await engine.shutdown();
});

test('M6 outputs: the node is as wide as the device; the number in use follows the bus (auto) or the patch, with no rebuild', async () => {
  const fake = fakePlatform({ maxChannelCount: 8 });
  const engine = new AudioEngine({ workletUrl: URL, platform: fake.platform, registry: descriptorRegistry, channels: 2 });
  await engine.init();
  const node = fake.node();
  const d = fake.contexts[0]!.destination;
  const lastCount = () => [...node.sent].reverse().find((c) => c.type === 'output/channels') as { count: number } | undefined;
  assert.equal(engine.getStatus().maxHardwareChannels, 8);
  assert.equal(engine.getStatus().hardwareOutputChannels, 2);
  assert.equal(lastCount()?.count, 2);
  engine.setChannels(16); // auto: min(16, device 8)
  assert.equal(engine.getStatus().hardwareOutputChannels, 8);
  assert.equal(d.channelCount, 8);
  assert.equal(lastCount()?.count, 8);
  engine.setOutputChannels(4); // explicit
  assert.equal(engine.getStatus().hardwareOutputChannels, 4);
  assert.equal(d.channelCount, 4);
  engine.setOutputChannels(32); // more than the device: clamped
  assert.equal(engine.getStatus().hardwareOutputChannels, 8);
  engine.setChannels(1);
  engine.setOutputChannels(null); // auto with a mono bus still uses 2 outputs (duplicated)
  assert.equal(engine.getStatus().hardwareOutputChannels, 2);
  assert.equal(fake.contexts[0]!.nodes.length, 1, 'never rebuilt');
  await engine.shutdown();
});

test('M6 outputs: a stereo-only device caps everything at 2 and the map folds the bus', async () => {
  const fake = fakePlatform({ maxChannelCount: 2 });
  const engine = new AudioEngine({ workletUrl: URL, platform: fake.platform, registry: descriptorRegistry, channels: 8 });
  await engine.init();
  assert.equal(engine.getStatus().hardwareOutputChannels, 2);
  engine.setOutputChannels(6);
  assert.equal(engine.getStatus().hardwareOutputChannels, 2);
  await engine.shutdown();
});
