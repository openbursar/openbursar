// Tiny chart helpers (ui-design §7): nice ticks and 0–100 coordinate mapping. No dependencies.
export function niceStep(range: number, count: number) {
  const raw = range / Math.max(count, 1);
  const pow = 10 ** Math.floor(Math.log10(raw || 1));
  const f = raw / pow;
  return (f <= 1 ? 1 : f <= 2 ? 2 : f <= 2.5 ? 2.5 : f <= 5 ? 5 : 10) * pow;
}

/** 3–5 nice ticks covering [min, max]. fromZero forces the floor to 0. */
export function niceTicks(min: number, max: number, opts: { count?: number; fromZero?: boolean } = {}) {
  if (opts.fromZero) min = Math.min(0, min);
  if (min === max) { max = max + 1; min = opts.fromZero ? 0 : min - 1; }
  const step = niceStep(max - min, opts.count ?? 4);
  const clean = (v: number) => Math.round(v * 1e6) / 1e6; // no float dust (0.07500000000000001)
  const lo = clean(Math.floor(min / step) * step), hi = clean(Math.ceil(max / step) * step);
  const ticks: number[] = [];
  for (let v = lo; v <= hi + step / 2; v += step) ticks.push(Math.round(v * 1e6) / 1e6);
  return { ticks, lo, hi };
}

export const toPct = (v: number, lo: number, hi: number) => (hi === lo ? 50 : ((v - lo) / (hi - lo)) * 100);

/** Pick up to `n` evenly spaced indexes (always including first and last). */
export function sampleIndexes(len: number, n: number) {
  if (len <= n) return Array.from({ length: len }, (_, i) => i);
  if (n <= 1) return [0];
  return Array.from({ length: n }, (_, i) => Math.round((i * (len - 1)) / (n - 1)));
}
