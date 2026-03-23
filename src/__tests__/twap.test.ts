import { describe, it, expect } from "vitest";
import {
  estimateSlippage,
  generateTwapPlan,
  executeTwap,
} from "../execution/twap.js";

describe("estimateSlippage", () => {
  it("returns low slippage for small orders relative to volume", () => {
    const est = estimateSlippage(1_000, 10_000_000, 5_000_000, 0);
    expect(est.estimatedSlippageBps).toBeLessThan(20);
    expect(est.recommendedSlices).toBeGreaterThanOrEqual(1);
  });

  it("returns higher slippage for large orders", () => {
    const est = estimateSlippage(500_000, 10_000_000, 1_000_000, 0);
    expect(est.estimatedSlippageBps).toBeGreaterThan(5);
    expect(est.recommendedSlices).toBeGreaterThan(1);
  });

  it("caps recommended slices at 20", () => {
    const est = estimateSlippage(10_000_000, 10_000_000, 100_000, 0);
    expect(est.recommendedSlices).toBeLessThanOrEqual(20);
  });
});

describe("generateTwapPlan", () => {
  it("generates correct number of slices", () => {
    const plan = generateTwapPlan(100, {
      totalSize: 100,
      numSlices: 5,
      intervalMs: 1000,
      maxSlippageBps: 10,
    });
    expect(plan).toHaveLength(5);
  });

  it("total size across slices equals input", () => {
    const plan = generateTwapPlan(100, {
      totalSize: 100,
      numSlices: 4,
      intervalMs: 1000,
      maxSlippageBps: 10,
    });
    const total = plan.reduce((s, p) => s + p.size, 0);
    expect(total).toBeCloseTo(100, 1);
  });

  it("first slice has 0 delay", () => {
    const plan = generateTwapPlan(100, {
      totalSize: 100,
      numSlices: 3,
      intervalMs: 5000,
      maxSlippageBps: 10,
    });
    expect(plan[0].delayMs).toBe(0);
    expect(plan[1].delayMs).toBe(5000);
    expect(plan[2].delayMs).toBe(10000);
  });

  it("all slices have positive size", () => {
    const plan = generateTwapPlan(10, {
      totalSize: 10,
      numSlices: 10,
      intervalMs: 100,
      maxSlippageBps: 10,
    });
    for (const slice of plan) {
      expect(slice.size).toBeGreaterThanOrEqual(0);
    }
  });
});

describe("executeTwap", () => {
  it("executes all slices and returns summary", async () => {
    const plan = [
      { size: 10, delayMs: 0 },
      { size: 10, delayMs: 0 },
      { size: 10, delayMs: 0 },
    ];

    const result = await executeTwap(plan, async (size) => ({
      price: 100,
    }));

    expect(result.slicesExecuted).toBe(3);
    expect(result.slicesTotal).toBe(3);
    expect(result.isComplete).toBe(true);
    expect(result.avgPrice).toBe(100);
  });

  it("handles partial failures gracefully", async () => {
    const plan = [
      { size: 10, delayMs: 0 },
      { size: 10, delayMs: 0 },
      { size: 10, delayMs: 0 },
    ];

    let callCount = 0;
    const result = await executeTwap(plan, async (size) => {
      callCount++;
      if (callCount === 2) throw new Error("Network error");
      return { price: 100 };
    });

    expect(result.slicesExecuted).toBe(2);
    expect(result.slicesTotal).toBe(3);
    expect(result.isComplete).toBe(false);
  });

  it("tracks slippage across slices", async () => {
    const plan = [
      { size: 10, delayMs: 0 },
      { size: 10, delayMs: 0 },
      { size: 10, delayMs: 0 },
    ];

    let price = 100;
    const result = await executeTwap(plan, async () => {
      price += 0.1; // price moves against us
      return { price };
    });

    expect(result.totalSlippageBps).toBeGreaterThan(0);
    expect(result.avgPrice).toBeGreaterThan(100.1);
  });

  it("calls onSlice callback", async () => {
    const plan = [{ size: 10, delayMs: 0 }, { size: 10, delayMs: 0 }];
    const callbacks: number[] = [];

    await executeTwap(
      plan,
      async () => ({ price: 100 }),
      (status) => callbacks.push(status.slicesExecuted)
    );

    expect(callbacks).toEqual([1, 2]);
  });
});

// ── Additional TWAP tests ──

describe("estimateSlippage — edge cases", () => {
  it("handles zero volume (uses 1 as floor)", () => {
    const est = estimateSlippage(1_000, 10_000_000, 0, 0);
    // participation = 1000/1 = 1000, impact = 0.1 * sqrt(1000) * 10000
    expect(est.estimatedSlippageBps).toBeGreaterThan(0);
    expect(est.recommendedSlices).toBeLessThanOrEqual(20);
  });

  it("order larger than daily volume produces high slippage", () => {
    const est = estimateSlippage(50_000_000, 10_000_000, 1_000_000, 0);
    expect(est.estimatedSlippageBps).toBeGreaterThan(100);
    expect(est.recommendedSlices).toBe(20); // capped
  });

  it("tiny order produces near-zero slippage", () => {
    const est = estimateSlippage(1, 10_000_000, 100_000_000, 0);
    expect(est.estimatedSlippageBps).toBeLessThan(1);
    expect(est.recommendedSlices).toBe(1);
  });

  it("preserves marketIndex in output", () => {
    const est = estimateSlippage(1000, 10_000_000, 5_000_000, 7);
    expect(est.marketIndex).toBe(7);
  });

  it("recommendedIntervalMs stays within bounds", () => {
    const small = estimateSlippage(1, 10_000_000, 100_000_000, 0);
    expect(small.recommendedIntervalMs).toBeGreaterThanOrEqual(5000);

    const large = estimateSlippage(50_000_000, 10_000_000, 100_000, 0);
    expect(large.recommendedIntervalMs).toBeLessThanOrEqual(60000);
  });
});

describe("generateTwapPlan — edge cases", () => {
  it("single slice gets the full size", () => {
    const plan = generateTwapPlan(100, {
      totalSize: 100,
      numSlices: 1,
      intervalMs: 1000,
      maxSlippageBps: 10,
    });
    expect(plan).toHaveLength(1);
    expect(plan[0].size).toBeCloseTo(100, 0);
    expect(plan[0].delayMs).toBe(0);
  });

  it("large number of slices still sums to total", () => {
    const plan = generateTwapPlan(1000, {
      totalSize: 1000,
      numSlices: 50,
      intervalMs: 100,
      maxSlippageBps: 10,
    });
    expect(plan).toHaveLength(50);
    const total = plan.reduce((s, p) => s + p.size, 0);
    expect(total).toBeCloseTo(1000, 0);
  });

  it("delays are monotonically increasing", () => {
    const plan = generateTwapPlan(100, {
      totalSize: 100,
      numSlices: 10,
      intervalMs: 500,
      maxSlippageBps: 10,
    });
    for (let i = 1; i < plan.length; i++) {
      expect(plan[i].delayMs).toBeGreaterThan(plan[i - 1].delayMs);
    }
  });
});

describe("executeTwap — edge cases", () => {
  it("all slices failing returns 0 executed", async () => {
    const plan = [
      { size: 10, delayMs: 0 },
      { size: 10, delayMs: 0 },
      { size: 10, delayMs: 0 },
    ];

    const result = await executeTwap(plan, async () => {
      throw new Error("Exchange down");
    });

    expect(result.slicesExecuted).toBe(0);
    expect(result.slicesTotal).toBe(3);
    expect(result.isComplete).toBe(false);
    expect(result.avgPrice).toBe(0);
  });

  it("empty plan returns zero-state result", async () => {
    const result = await executeTwap([], async () => ({ price: 100 }));
    expect(result.slicesExecuted).toBe(0);
    expect(result.slicesTotal).toBe(0);
    expect(result.isComplete).toBe(true);
    expect(result.avgPrice).toBe(0);
  });

  it("single slice execution works", async () => {
    const plan = [{ size: 50, delayMs: 0 }];
    const result = await executeTwap(plan, async () => ({ price: 200 }));
    expect(result.slicesExecuted).toBe(1);
    expect(result.slicesTotal).toBe(1);
    expect(result.isComplete).toBe(true);
    expect(result.avgPrice).toBe(200);
    expect(result.totalSlippageBps).toBe(0); // single slice, no slippage
  });

  it("first slice failure does not prevent later slices", async () => {
    const plan = [
      { size: 10, delayMs: 0 },
      { size: 10, delayMs: 0 },
    ];

    let callCount = 0;
    const result = await executeTwap(plan, async () => {
      callCount++;
      if (callCount === 1) throw new Error("Transient error");
      return { price: 100 };
    });

    expect(result.slicesExecuted).toBe(1);
    expect(result.slicesTotal).toBe(2);
    expect(result.isComplete).toBe(false);
  });
});
