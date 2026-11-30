/**
 * Engine AudioWorklet entry point. A thin wrapper: everything real lives in
 * EngineRuntime, which is plain TypeScript and tested under Node.
 *
 * Bundled into one standalone ES module (with every DSP import inlined) by
 * build/bundle-worklet.ts, because AudioWorkletGlobalScope can't resolve
 * bare imports and has no dynamic import().
 */
import type { EngineCommand } from '../../types/protocol.ts';
import { ENGINE_PROCESSOR_NAME } from '../../types/protocol.ts';
import { EngineRuntime } from '../runtime/EngineRuntime.ts';
import { runtimeRegistry } from '../../modules/registry.kernels.ts';

interface WorkletPort {
  postMessage(message: unknown, transfer?: Transferable[]): void;
  onmessage: ((ev: { data: unknown }) => void) | null;
}

interface WorkletScope {
  AudioWorkletProcessor: new (options?: unknown) => { readonly port: WorkletPort };
  registerProcessor(name: string, ctor: unknown): void;
  sampleRate: number;
  performance?: { now(): number };
}

const scope = globalThis as unknown as WorkletScope;

interface ProcessorOptions {
  processorOptions?: { hardwareOutputChannels?: number };
}

class EngineProcessor extends scope.AudioWorkletProcessor {
  #runtime: EngineRuntime;
  #errorReported = 0;

  constructor(options?: ProcessorOptions) {
    super(options);
    const perf = scope.performance;
    const highRes = !!perf && typeof perf.now === 'function';
    this.#runtime = new EngineRuntime({
      sampleRate: scope.sampleRate,
      maxFrames: 128,
      hardwareOutputChannels: options?.processorOptions?.hardwareOutputChannels ?? 2,
      registry: runtimeRegistry,
      post: (msg, transfer) => this.port.postMessage(msg, transfer ?? []),
      now: highRes ? () => perf!.now() : () => Date.now(),
    });
    this.port.onmessage = (ev) => this.#runtime.handle(ev.data as EngineCommand);
    this.#runtime.announceReady(highRes);
  }

  process(inputs: Float32Array[][], outputs: Float32Array[][]): boolean {
    const out = outputs[0];
    if (!out || out.length === 0) return true;
    try {
      this.#runtime.process(inputs[0] ?? [], out);
    } catch (err) {
      // Last line of defence: an exception escaping process() would kill the node for good.
      for (const ch of out) ch.fill(0);
      if (this.#errorReported < 5) {
        this.#errorReported++;
        this.port.postMessage({ type: 'error', message: `Engine process failure: ${(err as Error)?.message ?? String(err)}` });
      }
    }
    return true;
  }
}

scope.registerProcessor(ENGINE_PROCESSOR_NAME, EngineProcessor);
