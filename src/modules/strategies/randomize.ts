/**
 * Module randomisation strategies (Module Reference §16.3). Each proposes
 * fresh values that suit the module and keeps its constraints true (a loop
 * end after its start, a lowcut below the hicut, feedback below runaway
 * unless intensity is high). Levels and output gains are left alone, so
 * randomising explores sound rather than loudness. The tools blend every
 * suggestion with the current value by the intensity (see randomTools.ts).
 *
 * Kept in one file so the families of choices stay comparable across modules.
 */
import type { RandomizeContext } from '../../types/modules.ts';
import type { ParamValues } from '../../types/parameters.ts';
import { randomTools } from '../../core/patch/randomTools.ts';

type Strategy = (ctx: RandomizeContext) => Partial<ParamValues>;

/** Equal-tempered and just intervals, and a few outside both. */
const INTERVALS_ST = [-24, -19, -12, -7, -5, -3.86, 0, 0, 2.04, 3.16, 4.98, 7, 7.02, 9.69, 12, 17.49, 19, 24];
const RATIOS = [0.25, 0.5, 2 / 3, 0.75, 1, 1, 1.25, 4 / 3, 1.5, 1.618, 2, 3];

export const randomizeTime: Strategy = (ctx) => {
  const t = randomTools(ctx);
  const taps = Math.max(1, Math.min(8, Math.round(Number(ctx.config['taps'] ?? 4)) || 4));
  // Character: short combs and flams, rhythmic echoes, or long smears.
  const character = t.pick(['flam', 'echo', 'echo', 'smear'] as const);
  t.cont('time', character === 'flam' ? t.logRange(3, 60) : character === 'echo' ? t.logRange(80, 900) : t.logRange(600, 4000));
  // Feedback stays below runaway unless intensity is high (and then only sometimes).
  const fbMax = ctx.intensity > 0.8 && t.chance(0.25) ? 1.05 : 0.92;
  t.cont('feedback', t.skew(0.1, fbMax, 0.8));
  t.cont('lowcut', t.logRange(20, 600));
  t.cont('hicut', t.logRange(1500, 18000));
  if (t.get('hicut') < t.get('lowcut') * 2) t.set('hicut', Math.min(20000, t.get('lowcut') * 4));
  t.cont('drive', t.skew(0, 0.7, 2));
  t.cont('diffuse', t.range(0, character === 'smear' ? 1 : 0.5));
  t.cont('cross', t.range(0, 0.8));
  t.disc('mode', t.pick([0, 1]), 0.3);
  t.cont('glide', t.logRange(20, 1500));
  t.cont('mix', t.range(0.2, 0.7));
  const family = t.pick(['even', 'golden', 'free', 'cluster'] as const);
  for (let k = 0; k < taps; k++) {
    const ratio = family === 'even' ? (k + 1) / taps : family === 'golden' ? Math.pow(0.618, taps - 1 - k) : family === 'cluster' ? 0.7 + t.range(0, 0.3) : t.range(0.05, 1);
    t.cont(`tap[${k}].ratio`, Math.max(0.01, Math.min(2, ratio)));
    t.cont(`tap[${k}].pos`, t.range(-1, 1));
    t.cont(`tap[${k}].send`, t.range(0.2, 1));
    if (k > 0) t.disc(`tap[${k}].on`, t.chance(0.6) ? 1 : 0, 0.5);
  }
  return t.out;
};

export const randomizeBand: Strategy = (ctx) => {
  const t = randomTools(ctx);
  t.cont('freq', t.logRange(80, 9000));
  t.cont('width', t.logRange(0.3, 6));
  t.cont('soft', t.range(0.1, 0.9));
  t.cont('tilt', t.range(-6, 6));
  // Spectral moves are characterful: most passes use one or two, not all at once.
  const moves = ['shift', 'stretch', 'blur', 'stripes', 'diffuse', 'gate'] as const;
  const chosen = new Set(Array.from({ length: 1 + Math.floor(t.r() * 2.5 * ctx.intensity) }, () => t.pick(moves)));
  t.cont('shift', chosen.has('shift') ? t.pick([-1, 1]) * t.skew(20, 900, 2) : 0);
  t.cont('stretch', chosen.has('stretch') ? t.pick([0.5, 0.75, 0.9, 1.1, 1.25, 1.5, 2]) * t.range(0.97, 1.03) : 1);
  t.cont('blur', chosen.has('blur') ? t.range(0.3, 0.95) : t.skew(0, 0.3, 2));
  t.cont('stripes', chosen.has('stripes') ? t.logRange(1, 10) : 0);
  t.cont('stripeDepth', t.range(0.4, 1));
  t.cont('stripePhase', t.r());
  t.cont('drift', chosen.has('stripes') ? t.range(-0.5, 0.5) : 0);
  t.cont('diffuse', chosen.has('diffuse') ? t.range(0.3, 1) : 0);
  t.cont('gate', chosen.has('gate') ? t.range(-45, -10) : -80);
  t.disc('gateMode', t.pick([0, 0, 1]), 0.5);
  t.cont('mix', t.range(0.5, 1));
  return t.out;
};

export const randomizePitch: Strategy = (ctx) => {
  const t = randomTools(ctx);
  t.disc('mode', t.pick([0, 1, 1, 2]), 0.35);
  // Discrete intervals blend through the domain, so snap them: write the interval itself.
  if (t.free('transpose')) t.set('transpose', ctx.intensity < 0.15 ? t.get('transpose') : t.pick(INTERVALS_ST) * Math.min(1, 0.4 + ctx.intensity));
  t.cont('fine', t.chance(0.6) ? 0 : t.range(-40, 40));
  t.cont('ratio', t.chance(0.7) ? 1 : t.pick(RATIOS));
  t.cont('shift', t.chance(0.5) ? 0 : t.pick([-1, 1]) * t.skew(5, 600, 2));
  t.cont('grain', t.logRange(20, 120));
  t.cont('jitter', t.skew(0, 0.6, 2));
  t.cont('mix', t.range(0.3, 1));
  return t.out;
};

export const randomizeComb: Strategy = (ctx) => {
  const t = randomTools(ctx);
  t.cont('freq', t.logRange(40, 1500));
  t.disc('voices', 1 + Math.floor(t.r() * 8), 0.6);
  t.disc('relation', Math.floor(t.r() * 7), 0.5);
  t.cont('interval', t.pick([1.0595, 1.122, 1.189, 1.25, 1.335, 1.5, 1.618, 2]));
  t.cont('stretch', t.chance(0.5) ? 1 : t.range(0.7, 1.4));
  // Long decays with many low voices pile up: the longest decays go with fewer voices.
  const many = t.get('voices') > 4;
  t.cont('decay', t.logRange(80, many ? 3000 : 9000));
  t.disc('polarity', t.pick([0, 1]), 0.4);
  t.cont('damping', t.logRange(1200, 16000));
  t.cont('structure', t.range(0.3, 1));
  t.cont('spread', t.skew(0, 40, 2));
  t.cont('distribute', t.range(0, 1));
  t.cont('tilt', t.range(-6, 3));
  t.cont('mix', t.range(0.2, 0.7));
  return t.out;
};

export const randomizePlay: Strategy = (ctx) => {
  const t = randomTools(ctx);
  t.cont('speed', t.chance(0.5) ? t.pick([0.25, 0.5, 0.667, 0.75, 1, 1.333, 1.5, 2]) : t.logRange(0.2, 3));
  t.disc('reverse', t.chance(0.3) ? 1 : 0, 0.5);
  const len = t.skew(0.02, 0.6, 1.5);
  const ls = t.range(0, 1 - len);
  t.cont('loopStart', ls);
  t.cont('loopEnd', ls + len);
  // Keep the loop at least 1% of the file long and in order.
  if (t.get('loopEnd') < t.get('loopStart') + 0.01) t.set('loopEnd', Math.min(1, t.get('loopStart') + Math.max(0.01, len)));
  t.cont('xfade', t.logRange(5, 200));
  t.cont('start', t.r());
  t.cont('scan', t.chance(0.6) ? 0 : t.range(-0.3, 0.3));
  return t.out;
};

export const randomizeGain: Strategy = (ctx) => {
  // Level controls stay put; only the spatial ones move.
  const t = randomTools(ctx);
  t.cont('balance', t.range(-0.5, 0.5));
  t.cont('width', t.range(0.3, 1));
  t.disc('rotate', Math.floor(t.r() * 4), 0.2);
  return t.out;
};

export const randomizeAgitation: Strategy = (ctx) => {
  const t = randomTools(ctx);
  t.disc('mode', Math.floor(t.r() * 8), 0.5);
  t.cont('rate', t.logRange(0.03, 8));
  t.cont('depth', t.range(0.3, 1));
  t.cont('smooth', t.r());
  t.cont('variability', t.r());
  t.disc('distribution', Math.floor(t.r() * 4), 0.4);
  t.cont('bias', t.range(-0.4, 0.4));
  t.cont('randomness', t.r());
  t.disc('range', Math.floor(t.r() * 3), 0.3);
  // A new seed gives a new trajectory; the strategy's own seed keeps it reproducible.
  t.disc('seed', Math.floor(t.r() * 10000), 0.8);
  return t.out;
};

export const randomizeControl: Strategy = (ctx) => {
  const t = randomTools(ctx);
  t.cont('value', t.r());
  t.cont('curve', t.range(-0.7, 0.7));
  t.cont('glide', t.skew(0, 800, 2));
  t.disc('mapping', Math.floor(t.r() * 5), 0.25);
  return t.out;
};

export const randomizePeak: Strategy = (ctx) => {
  const t = randomTools(ctx);
  const percussive = t.chance(0.6);
  t.cont('attack', percussive ? t.logRange(0.5, 30) : t.logRange(50, 3000));
  t.cont('hold', t.skew(0, 300, 2));
  t.cont('decay', t.logRange(30, percussive ? 800 : 6000));
  t.cont('sustain', t.skew(0, 0.8, 1.5));
  t.cont('release', t.logRange(30, 4000));
  t.cont('curve', t.range(-0.8, 0.8));
  t.cont('clockRate', t.logRange(0.1, 8));
  t.cont('probability', t.range(0.35, 1));
  t.cont('jitter', t.skew(0, 0.7, 2));
  t.cont('variation', t.skew(0, 0.8, 1.5));
  t.cont('level', t.range(0.5, 1));
  return t.out;
};

/** Analysis only: nothing worth randomising. */
export const randomizeNothing: Strategy = () => ({});
