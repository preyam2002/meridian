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
