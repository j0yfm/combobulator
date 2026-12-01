/**
 * Play: manipulable audio-file playback (Module Reference §3).
 *
 * Transport (play, pause, stop, restart, seek, scrub) goes through module
 * commands; everything continuous is a parameter, so it's modulation-ready.
 * The decoded file lives once in the engine's asset table and is shared by
 * every Play instance that references it.
 */
import type { ModuleDescriptor } from '../../../types/modules.ts';
import { booleanParam, continuousParam, decibelParam, frequencyParam } from '../../../core/parameters/spec.ts';
import { randomizePlay } from '../../strategies/randomize.ts';

export const PLAY_COMMANDS = ['play', 'pause', 'stop', 'restart', 'seek', 'scrub-start', 'scrub', 'scrub-end'] as const;

/** Telemetry keys published by the kernel. */
export const PLAY_TELEMETRY = { position: 0, playing: 1, loaded: 2 } as const;

const PARAMS = [
  decibelParam({ id: 'gain', label: 'Gain', min: -60, max: 12, default: 0, description: 'Module output level' }),
  {
    ...frequencyParam({
      id: 'speed',
      label: 'Speed',
      min: 1 / 16,
      max: 16,
      default: 1,
      unit: 'x',
      smoothingMs: 30,
      spanOctaves: 2,
      description: 'Playback rate: changes pitch and duration together (no time-stretching). Log scale, 1/16× to 16×.',
    }),
    displayPrecision: 3,
    display: 'ratio',
  },
  booleanParam({ id: 'reverse', label: 'Reverse', default: false, description: 'Play backwards (direction changes crossfade)' }),
  booleanParam({ id: 'loop', label: 'Loop', default: true, description: 'Loop between loop start and loop end' }),
  continuousParam({ id: 'start', label: 'Start', min: 0, max: 1, default: 0, precision: 3, display: 'percent', description: 'Where playback begins (Play, Restart, Stop), as a fraction of the file' }),
  continuousParam({ id: 'loopStart', label: 'Loop in', min: 0, max: 1, default: 0, precision: 3, display: 'percent', smoothing: { kind: 'linear', amount: 30 }, description: 'Loop start as a fraction of the file' }),
  continuousParam({ id: 'loopEnd', label: 'Loop out', min: 0, max: 1, default: 1, precision: 3, display: 'percent', smoothing: { kind: 'linear', amount: 30 }, description: 'Loop end as a fraction of the file' }),
  {
    ...frequencyParam({ id: 'xfade', label: 'X-fade', min: 0.5, max: 500, default: 10, unit: 'ms', smoothingMs: 20, rate: 'control', description: 'Crossfade length at loop boundaries and on jumps (seek, restart, reverse)' }),
    displayPrecision: 1,
    display: undefined,
  },
  continuousParam({
    id: 'scan',
    label: 'Scan',
    min: -1,
    max: 1,
    default: 0,
    precision: 3,
    rate: 'audio',
    smoothing: { kind: 'linear', amount: 40 },
    domain: 'physical',
    span: 0.5,
    wrap: true,
    description: 'Offsets the read position by a fraction of the file (continuous scrubbing; modulation-ready)',
  }),
];

export const playDescriptor: ModuleDescriptor = {
  type: 'play',
  version: 1,
  displayName: 'Play',
  description: 'Audio-file player for manipulation: speed, reverse, loops with crossfades, start position, scan and scrubbing.',
  category: 'generator',
  inputs: [],
  outputs: [{ id: 'out', label: 'Out', role: 'main' }],
  modOutputs: [],
  assetSlots: [{ id: 'sample', label: 'Audio file', kind: 'audio' }],
  events: ['loop-wrap', 'play-stop'],
  telemetry: [
    { key: PLAY_TELEMETRY.position, id: 'position', kind: 'scalar', maxHz: 30 },
    { key: PLAY_TELEMETRY.playing, id: 'playing', kind: 'scalar', maxHz: 30 },
    { key: PLAY_TELEMETRY.loaded, id: 'loaded', kind: 'scalar', maxHz: 30 },
  ],
  channels: {
    input: { kind: 'any' },
    output: { kind: 'any' },
    processing: 'multichannel',
    defaultExpansion: 'duplicate',
    defaultReduction: 'fold',
    supportsSpread: false,
  },
  randomize: randomizePlay,
  defaultConfig: () => ({}),
  sanitizeConfig: (c) => c,
  params: () => PARAMS,
};
