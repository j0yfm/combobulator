/** Control's response curves (shared by the kernel and the view's curve display). */
/** The macro's response curve: u ∈ [0, 1] → [0, 1]. `c` ∈ [−1, 1] is the Scaling. */
export function controlMap(mapping: number, c: number, u: number): number {
  const x = u < 0 ? 0 : u > 1 ? 1 : u;
  const t = (c + 1) / 2; // 0..1
  switch (mapping) {
    case 1: {
      const a = 1 + 7 * t; // exponential: slow start, fast end
      return (Math.exp(a * x) - 1) / (Math.exp(a) - 1);
    }
    case 2: {
      const a = Math.exp(1 + 5 * t) - 1; // logarithmic: fast start, slow end
      return Math.log(1 + a * x) / Math.log(1 + a);
    }
    case 3: {
      const k = 2 + 12 * t; // S-curve around the centre
      return 0.5 + (0.5 * Math.tanh(k * (x - 0.5))) / Math.tanh(k / 2);
    }
    case 4: {
      const n = 2 + Math.round(t * 14); // 2…16 steps
      return Math.min(n - 1, Math.floor(x * n)) / (n - 1);
    }
    default:
      return c === 0 ? x : Math.pow(x, Math.pow(2, 2 * c)); // linear with a power bend
  }
}

