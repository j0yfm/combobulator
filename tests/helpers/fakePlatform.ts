/**
 * Fake Web Audio platform for AudioEngine tests. The fake worklet node's port
 * is wired to a real EngineRuntime (loopback), so the real main ↔ worklet
 * protocol runs end to end. Replies are delivered asynchronously, as in the browser.
 */
import type { AudioContextLike, AudioPlatform, EngineNodeLike, GainNodeLike, PortLike } from '../../src/audio/engine/platform.ts';
import type { EngineCommand, EngineReport } from '../../src/types/protocol.ts';
import { EngineRuntime } from '../../src/audio/runtime/EngineRuntime.ts';
import { runtimeRegistry } from '../../src/modules/registry.kernels.ts';

export class FakeParam {
  value = 1;
  events: Array<[string, number, number?]> = [];
  setValueAtTime(v: number, t: number) {
    this.events.push(['set', v, t]);
    this.value = v;
  }
  linearRampToValueAtTime(v: number, t: number) {
    this.events.push(['ramp', v, t]);
    this.value = v;
  }
  cancelScheduledValues(t: number) {
    this.events.push(['cancel', t]);
  }
}

export interface FakeOptions {
  failAddModule?: boolean;
  /** Processor never sends 'ready' (simulates a broken worklet). */
  silentProcessor?: boolean;
  /** Processor ignores transport commands (simulates a hung worklet during stop()). */
  ignoreTransport?: boolean;
  maxChannelCount?: number;
}

export class FakeContext implements AudioContextLike {
  state = 'suspended';
  sampleRate = 48000;
  currentTime = 1.25;
  baseLatency = 0.005;
  outputLatency = 0.02;
  destination = { maxChannelCount: 2, channelCount: 2, channelCountMode: 'max', channelInterpretation: 'speakers' };
  loadedUrls: string[] = [];
  onstatechange: (() => void) | null = null;
  closed = false;
  #fail: boolean;
  #pump: ReturnType<typeof setInterval> | null = null;
  nodes: FakeEngineNode[] = [];

  constructor(opts: FakeOptions) {
    this.#fail = !!opts.failAddModule;
    if (opts.maxChannelCount) this.destination.maxChannelCount = opts.maxChannelCount;
  }

  audioWorklet = {
    addModule: async (url: string) => {
      this.loadedUrls.push(url);
      if (this.#fail) throw new Error('404 Not Found');
    },
  };

  #setState(s: string) {
    this.state = s;
    this.onstatechange?.();
  }

  async resume() {
    this.#setState('running');
    // Simulate the audio thread rendering while running.
    this.#pump ??= setInterval(() => {
      if (this.state === 'running') for (const n of this.nodes) n.render(16);
    }, 1);
  }
  async suspend() {
    this.#setState('suspended');
  }
  async close() {
    this.closed = true;
    if (this.#pump) clearInterval(this.#pump);
    this.#pump = null;
    this.#setState('closed');
  }
}

export class FakeEngineNode implements EngineNodeLike {
  runtime: EngineRuntime | null = null;
  sent: EngineCommand[] = [];
  connected: unknown[] = [];
  disconnected = false;
  onprocessorerror: ((ev: unknown) => void) | null = null;
  port: PortLike;
  #out: Float32Array[];

  constructor(hwOut: number, opts: FakeOptions) {
    this.#out = Array.from({ length: hwOut }, () => new Float32Array(128));
    const self = this;
    const toMain = (msg: EngineReport) => queueMicrotask(() => self.port.onmessage?.({ data: msg }));
    if (!opts.silentProcessor) {
      this.runtime = new EngineRuntime({ sampleRate: 48000, maxFrames: 128, hardwareOutputChannels: hwOut, registry: runtimeRegistry, post: toMain });
    }
    this.port = {
      onmessage: null,
      postMessage(message: unknown) {
        const cmd = message as EngineCommand;
        self.sent.push(cmd);
        if (opts.ignoreTransport && cmd.type === 'engine/transport') return;
        self.runtime?.handle(structuredClone(cmd));
      },
    };
    if (this.runtime) queueMicrotask(() => this.runtime!.announceReady(false));
  }

  render(quanta: number) {
    for (let i = 0; i < quanta; i++) this.runtime?.process([], this.#out);
  }

  get lastOutput() {
    return this.#out;
  }

  connect(dest: unknown) {
    this.connected.push(dest);
  }
  disconnect() {
    this.disconnected = true;
  }
}

export class FakeGain implements GainNodeLike {
  gain = new FakeParam();
  connect() {}
  disconnect() {}
}

export function fakePlatform(opts: FakeOptions = {}) {
  const contexts: FakeContext[] = [];
  const gains: FakeGain[] = [];
  const platform: AudioPlatform = {
    createContext: () => {
      const c = new FakeContext(opts);
      contexts.push(c);
      return c;
    },
    createEngineNode: (ctx, o) => {
      const n = new FakeEngineNode(o.hardwareOutputChannels, opts);
      (ctx as FakeContext).nodes.push(n);
      return n;
    },
    createGain: () => {
      const g = new FakeGain();
      gains.push(g);
      return g;
    },
  };
  return { platform, contexts, gains, node: () => contexts[contexts.length - 1]!.nodes[0]! };
}
