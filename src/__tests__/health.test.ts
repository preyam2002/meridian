import { describe, it, expect, beforeEach } from "vitest";

// We need to re-import fresh each test since health has module-level state
// Use dynamic imports to get fresh module state

describe("health checks", () => {
  it("initial state is healthy", async () => {
    // Health module maintains state, so just verify the interface
    const { getHealthStatus } = await import("../bot/health.js");
    const status = getHealthStatus();
    expect(status.isHealthy).toBe(true);
    expect(status.cycleCount).toBeGreaterThanOrEqual(0);
    expect(status.botUptime).toBeGreaterThanOrEqual(0);
    expect(status.warnings).toEqual([]);
  });

  it("records cycle completion", async () => {
    const { recordCycleStart, recordCycleEnd, getHealthStatus } = await import(
      "../bot/health.js"
    );
    recordCycleStart();
    recordCycleEnd(150);
    const status = getHealthStatus();
    expect(status.lastCycleDurationMs).toBe(150);
    expect(status.consecutiveErrors).toBe(0);
  });

  it("tracks consecutive errors", async () => {
    const { recordCycleError, getHealthStatus } = await import(
      "../bot/health.js"
    );
    recordCycleError("test error 1");
    recordCycleError("test error 2");
    const status = getHealthStatus();
    expect(status.consecutiveErrors).toBeGreaterThanOrEqual(2);
    expect(status.lastError).toBe("test error 2");
  });

  it("detects stale data", async () => {
    const { recordFundingDataTimestamp, getHealthStatus } = await import(
      "../bot/health.js"
    );
    // Record a timestamp from 15 minutes ago (stale threshold is 10 min)
    recordFundingDataTimestamp(Date.now() - 15 * 60 * 1000);
    const status = getHealthStatus();
    expect(status.staleDataDetected).toBe(true);
    expect(status.warnings).toContain("Stale funding data detected");
  });
});
