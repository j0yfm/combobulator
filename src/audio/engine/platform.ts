/**
 * The minimal slice of Web Audio the AudioEngine uses, behind interfaces so
 * the engine's lifecycle logic can be tested under Node with fakes
 * (tests/unit/engine.test.ts) while production uses the real browser objects.
 */
import { ENGINE_PROCESSOR_NAME } from '../../types/protocol.ts';

export interface PortLike {
  postMessage(message: unknown, transfer?: Transferable[]): void;
  onmessage: ((ev: { data: unknown }) => void) | null;
}

export interface AudioParamLike {
  value: number;
  setValueAtTime(value: number, time: number): unknown;
  linearRampToValueAtTime(value: number, time: number): unknown;
  cancelScheduledValues(time: number): unknown;
}

export interface AudioNodeLike {
  connect(dest: unknown): unknown;
  disconnect(): void;
}

export interface GainNodeLike extends AudioNodeLike {
  gain: AudioParamLike;
}

export interface EngineNodeLike extends AudioNodeLike {
  port: PortLike;
  onprocessorerror: ((ev: unknown) => void) | null;
}

export interface DestinationLike {
  maxChannelCount: number;
  channelCount: number;
  channelCountMode: string;
  channelInterpretation: string;
}

export interface AudioContextLike {
  readonly state: string;
  readonly sampleRate: number;
  readonly currentTime: number;
  readonly baseLatency?: number;
  readonly outputLatency?: number;
  readonly destination: DestinationLike;
  readonly audioWorklet: { addModule(url: string): Promise<void> };
  onstatechange: (() => void) | null;
  resume(): Promise<void>;
  suspend(): Promise<void>;
  close(): Promise<void>;
  setSinkId?(id: string): Promise<void>;
}

export interface MediaStreamLike {
  getTracks(): Array<{ stop(): void; label?: string; getSettings?(): { channelCount?: number; deviceId?: string } }>;
}

export interface AudioPlatform {
  createContext(opts: { latencyHint: 'interactive' | 'balanced' | 'playback' }): AudioContextLike;
  createEngineNode(ctx: AudioContextLike, opts: { hardwareOutputChannels: number; inputChannels: number }): EngineNodeLike;
  createGain(ctx: AudioContextLike): GainNodeLike;
  createMediaStreamSource?(ctx: AudioContextLike, stream: MediaStreamLike): AudioNodeLike;
  getUserMedia?(constraints: MediaStreamConstraints): Promise<MediaStreamLike>;
  enumerateDevices?(): Promise<Array<{ deviceId: string; kind: string; label: string }>>;
}

/** Production platform backed by the browser's Web Audio and Media APIs. */
export function browserPlatform(): AudioPlatform {
  return {
    createContext: (opts) => new AudioContext({ latencyHint: opts.latencyHint }) as unknown as AudioContextLike,
    createEngineNode: (ctx, opts) =>
      new AudioWorkletNode(ctx as unknown as AudioContext, ENGINE_PROCESSOR_NAME, {
        numberOfInputs: 1,
        numberOfOutputs: 1,
        outputChannelCount: [opts.hardwareOutputChannels],
        channelCount: opts.inputChannels,
        channelCountMode: 'explicit',
        channelInterpretation: 'discrete',
        processorOptions: { hardwareOutputChannels: opts.hardwareOutputChannels },
      }) as unknown as EngineNodeLike,
    createGain: (ctx) => (ctx as unknown as AudioContext).createGain() as unknown as GainNodeLike,
    createMediaStreamSource: (ctx, stream) =>
      (ctx as unknown as AudioContext).createMediaStreamSource(stream as unknown as MediaStream) as unknown as AudioNodeLike,
    getUserMedia: (c) => navigator.mediaDevices.getUserMedia(c) as unknown as Promise<MediaStreamLike>,
    enumerateDevices: async () =>
      (await navigator.mediaDevices.enumerateDevices()).map((d) => ({ deviceId: d.deviceId, kind: d.kind, label: d.label })),
  };
}
