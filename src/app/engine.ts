/**
 * The application's AudioEngine instance. The worklet URL comes from the
 * build plugin, so it is correct under any base path (GitHub Pages subpaths included).
 */
import engineWorkletUrl from 'virtual:atelier-worklet/engine';
import { AudioEngine } from '../audio/engine/AudioEngine.ts';
import { browserPlatform, type AudioPlatform } from '../audio/engine/platform.ts';
import { descriptorRegistry } from '../modules/registry.descriptors.ts';
import { AssetManager } from './assets.ts';

export const engine = new AudioEngine({
  workletUrl: engineWorkletUrl,
  platform: browserPlatform(),
  registry: descriptorRegistry,
  channels: 2,
  telemetryHz: 30,
});

// Exposed for manual debugging and browser smoke tests (read-only use intended).
(globalThis as unknown as { __atelierEngine?: AudioEngine }).__atelierEngine = engine;

/** Audio files: import, IndexedDB storage, decoding and engine loading. */
export const assets = new AssetManager(engine);

/**
 * Testing hook (M6): a second engine on a caller-supplied platform, e.g. an
 * OfflineAudioContext with more outputs than the sound card has, to verify
 * discrete multichannel rendering in the real worklet. Not used by the app.
 */
(globalThis as unknown as { __atelierEngineOn?: (platform: AudioPlatform, channels: number) => AudioEngine }).__atelierEngineOn = (platform, channels) =>
  new AudioEngine({ workletUrl: engineWorkletUrl, platform, registry: descriptorRegistry, channels, telemetryHz: 30 });
