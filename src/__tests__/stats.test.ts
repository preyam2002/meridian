import { describe, it, expect } from "vitest";
import {
  mean,
  stddev,
  zScore,
  pearsonCorrelation,
  ewma,
  rollingStddev,
  percentile,
  maxDrawdown,
  sortinoRatio,
} from "../utils/stats.js";

describe("mean", () => {
  it("returns 0 for empty array", () => {
    expect(mean([])).toBe(0);
  });

  it("computes mean of positive numbers", () => {
    expect(mean([1, 2, 3, 4, 5])).toBe(3);
  });

  it("computes mean with negative numbers", () => {
    expect(mean([-10, 10])).toBe(0);
  });

  it("handles single element", () => {
    expect(mean([42])).toBe(42);
  });
});

describe("stddev", () => {
  it("returns 0 for fewer than 2 elements", () => {
    expect(stddev([])).toBe(0);
    expect(stddev([5])).toBe(0);
  });

  it("computes sample standard deviation", () => {
    const result = stddev([2, 4, 4, 4, 5, 5, 7, 9]);
    expect(result).toBeCloseTo(2.138, 2);
  });

  it("returns 0 for identical values", () => {
    expect(stddev([5, 5, 5, 5])).toBe(0);
  });
});

describe("zScore", () => {
  it("returns 0 when stddev is 0", () => {
    expect(zScore(5, [5, 5, 5])).toBe(0);
  });

  it("computes correct z-score", () => {
    const arr = [10, 20, 30, 40, 50];
    const z = zScore(50, arr);
    expect(z).toBeGreaterThan(1);
  });

  it("returns negative z-score for below-mean value", () => {
    const arr = [10, 20, 30, 40, 50];
    const z = zScore(10, arr);
    expect(z).toBeLessThan(0);
  });

  it("returns ~0 for mean value", () => {
    const arr = [10, 20, 30, 40, 50];
    const z = zScore(30, arr);
    expect(z).toBeCloseTo(0, 5);
  });
});

describe("pearsonCorrelation", () => {
  it("returns 0 for fewer than 3 elements", () => {
    expect(pearsonCorrelation([1, 2], [3, 4])).toBe(0);
  });

  it("returns 1 for perfectly correlated series", () => {
    const a = [1, 2, 3, 4, 5];
    const b = [2, 4, 6, 8, 10];
    expect(pearsonCorrelation(a, b)).toBeCloseTo(1, 5);
  });

  it("returns -1 for perfectly anti-correlated series", () => {
    const a = [1, 2, 3, 4, 5];
    const b = [10, 8, 6, 4, 2];
    expect(pearsonCorrelation(a, b)).toBeCloseTo(-1, 5);
  });

  it("returns ~0 for uncorrelated series", () => {
    const a = [1, -1, 1, -1, 1, -1, 1, -1];
    const b = [1, 1, -1, -1, 1, 1, -1, -1];
    expect(Math.abs(pearsonCorrelation(a, b))).toBeLessThan(0.3);
  });

  it("handles arrays of different lengths", () => {
    const a = [1, 2, 3, 4, 5, 6, 7];
    const b = [2, 4, 6];
    const result = pearsonCorrelation(a, b);
    expect(result).toBeCloseTo(1, 5);
  });
});

describe("ewma", () => {
  it("returns empty for empty input", () => {
    expect(ewma([], 0.5)).toEqual([]);
  });

  it("first value equals input", () => {
    const result = ewma([10, 20, 30], 0.5);
    expect(result[0]).toBe(10);
  });

  it("higher alpha tracks input more closely", () => {
    const input = [0, 0, 0, 100, 100, 100];
    const fast = ewma(input, 0.9);
    const slow = ewma(input, 0.1);
    // Fast should be closer to 100 at the end
    expect(fast[fast.length - 1]).toBeGreaterThan(slow[slow.length - 1]);
  });
});

describe("rollingStddev", () => {
  it("computes rolling window correctly", () => {
    const result = rollingStddev([1, 2, 3, 4, 5], 3);
    expect(result).toHaveLength(5);
    expect(result[0]).toBe(0); // single element
    expect(result[2]).toBeCloseTo(1, 5); // stddev of [1,2,3]
  });
});

describe("percentile", () => {
  it("returns 0 for empty array", () => {
    expect(percentile([], 50)).toBe(0);
  });

  it("returns min for 0th percentile", () => {
    expect(percentile([1, 2, 3, 4, 5], 0)).toBe(1);
  });

  it("returns max for 100th percentile", () => {
    expect(percentile([1, 2, 3, 4, 5], 100)).toBe(5);
  });

  it("returns median for 50th percentile", () => {
    expect(percentile([1, 2, 3, 4, 5], 50)).toBe(3);
  });

  it("interpolates between values", () => {
    const result = percentile([10, 20, 30, 40], 25);
    expect(result).toBe(17.5);
  });
});

describe("maxDrawdown", () => {
  it("returns 0 for monotonically increasing series", () => {
    expect(maxDrawdown([100, 110, 120, 130])).toBe(0);
  });

  it("computes correct drawdown", () => {
    const equity = [100, 110, 105, 115, 100];
    const dd = maxDrawdown(equity);
    // Peak was 115, trough was 100, dd = (115-100)/115 * 100 = 13.04%
    expect(dd).toBeCloseTo(13.04, 1);
  });

  it("handles single value", () => {
    expect(maxDrawdown([100])).toBe(0);
  });
});

describe("sortinoRatio", () => {
  it("returns Infinity for all positive returns", () => {
    expect(sortinoRatio([1, 2, 3, 4, 5])).toBe(Infinity);
  });

  it("returns positive for mostly positive returns", () => {
    expect(sortinoRatio([5, 3, -1, 4, 2])).toBeGreaterThan(0);
  });

  it("returns negative for mostly negative returns", () => {
    expect(sortinoRatio([-5, -3, -1, -4, -2])).toBeLessThan(0);
  });
});
