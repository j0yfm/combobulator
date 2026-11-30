/**
 * Lane distribution (DSP_NOTES §2 "Mixing", ARCHITECTURE §8 "Spread and distribution").
 *
 * A source at position p ∈ [0,1] is placed on N lanes laid out evenly from
 * lane 0 (p = 0) to lane N−1 (p = 1), with an equal-power crossfade between
 * the two nearest lanes. At N = 2 this is a standard −3 dB-centre equal-power
 * pan. At N = 1 everything goes to lane 0 at unity.
 */
export function laneGains(position: number, lanes: number, out: Float32Array): void {
  out.fill(0, 0, lanes);
  if (lanes <= 1) {
    out[0] = 1;
    return;
  }
  const p = position <= 0 ? 0 : position >= 1 ? 1 : position;
  const x = p * (lanes - 1);
  const i = Math.min(lanes - 2, Math.floor(x));
  const f = x - i;
  out[i] = Math.cos((f * Math.PI) / 2);
  out[i + 1] = Math.sin((f * Math.PI) / 2);
}

/**
 * Generalised equal-power balance/pan for N lanes. Lanes sit evenly on
 * [−1, 1]; b ∈ [−1, 1]. Per lane: g = min(1, √2·cos(π/4·(1 − b·loc))).
 * At b = 0 every lane is unity; at b = ±1 the opposite side is silent; the
 * centre lane (odd N) is always unity. At N = 2 this is the usual constant-power
 * balance law (−5.3 dB at half travel instead of the linear law's −6 dB). A
 * mono source duplicated to both lanes is panned with equal power.
 */
export function balanceGains(balance: number, lanes: number, out: Float32Array): void {
  const b = balance < -1 ? -1 : balance > 1 ? 1 : balance;
  for (let i = 0; i < lanes; i++) {
    const loc = lanes === 1 ? 0 : -1 + (2 * i) / (lanes - 1);
    out[i] = Math.min(1, Math.SQRT2 * Math.cos((Math.PI / 4) * (1 - b * loc)));
  }
}
