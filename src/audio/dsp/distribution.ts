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
 * Generalised balance for N lanes. Lanes sit evenly on [−1, 1]; balance
 * b ∈ [−1, 1]. A lane is attenuated linearly as the balance points away from
 * its side: g = 1 − max(0, −b · loc). At N = 2 this is a conventional linear
 * balance control (b = +1 silences lane 0); at b = 0 every lane is unity.
 */
export function balanceGains(balance: number, lanes: number, out: Float32Array): void {
  for (let i = 0; i < lanes; i++) {
    const loc = lanes === 1 ? 0 : -1 + (2 * i) / (lanes - 1);
    out[i] = Math.max(0, 1 - Math.max(0, -balance * loc));
  }
}
