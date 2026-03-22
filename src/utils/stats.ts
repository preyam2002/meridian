/** Statistical utility functions used across signal, risk, and backtest modules */

export function mean(arr: number[]): number {
  return arr.length ? arr.reduce((a, b) => a + b, 0) / arr.length : 0;
}

export function stddev(arr: number[]): number {
  if (arr.length < 2) return 0;
  const m = mean(arr);
  return Math.sqrt(
    arr.reduce((s, x) => s + (x - m) ** 2, 0) / (arr.length - 1)
  );
}

export function zScore(value: number, arr: number[]): number {
  const sd = stddev(arr);
  if (sd === 0) return 0;
  return (value - mean(arr)) / sd;
}

export function pearsonCorrelation(a: number[], b: number[]): number {
  const n = Math.min(a.length, b.length);
  if (n < 3) return 0;
  const ma = mean(a.slice(0, n));
  const mb = mean(b.slice(0, n));
  let num = 0,
    da = 0,
    db = 0;
  for (let i = 0; i < n; i++) {
    const xa = a[i] - ma;
    const xb = b[i] - mb;
    num += xa * xb;
    da += xa * xa;
    db += xb * xb;
  }
  const denom = Math.sqrt(da * db);
  return denom === 0 ? 0 : num / denom;
}

/** Exponentially weighted moving average */
export function ewma(arr: number[], alpha: number): number[] {
  if (arr.length === 0) return [];
  const result = [arr[0]];
  for (let i = 1; i < arr.length; i++) {
    result.push(alpha * arr[i] + (1 - alpha) * result[i - 1]);
  }
  return result;
}

/** Rolling window standard deviation */
export function rollingStddev(arr: number[], window: number): number[] {
  const result: number[] = [];
  for (let i = 0; i < arr.length; i++) {
    const start = Math.max(0, i - window + 1);
    const slice = arr.slice(start, i + 1);
    result.push(stddev(slice));
  }
  return result;
}

/** Percentile calculation */
export function percentile(arr: number[], p: number): number {
  if (arr.length === 0) return 0;
  const sorted = [...arr].sort((a, b) => a - b);
  const idx = (p / 100) * (sorted.length - 1);
  const lower = Math.floor(idx);
  const upper = Math.ceil(idx);
  if (lower === upper) return sorted[lower];
  return sorted[lower] + (sorted[upper] - sorted[lower]) * (idx - lower);
}

/** Maximum drawdown from an equity series */
export function maxDrawdown(equitySeries: number[]): number {
  let peak = equitySeries[0] ?? 0;
  let maxDd = 0;
  for (const eq of equitySeries) {
    if (eq > peak) peak = eq;
    const dd = peak > 0 ? ((peak - eq) / peak) * 100 : 0;
    if (dd > maxDd) maxDd = dd;
  }
  return maxDd;
}

/** Sortino ratio (downside deviation only) */
export function sortinoRatio(
  returns: number[],
  riskFreeRate = 0
): number {
  const excessReturns = returns.map((r) => r - riskFreeRate);
  const avgExcess = mean(excessReturns);
  const downsideReturns = excessReturns.filter((r) => r < 0);
  if (downsideReturns.length === 0) return avgExcess > 0 ? Infinity : 0;
  const downsideDeviation = Math.sqrt(
    downsideReturns.reduce((s, r) => s + r * r, 0) / downsideReturns.length
  );
  return downsideDeviation > 0
    ? (avgExcess / downsideDeviation) * Math.sqrt(365)
    : 0;
}
