import { logger } from "../logger.js";

export interface HealthStatus {
  botUptime: number;
  lastCycleAt: number;
  lastCycleDurationMs: number;
  cycleCount: number;
  consecutiveErrors: number;
  lastError: string | null;
  isHealthy: boolean;
  staleDataDetected: boolean;
  warnings: string[];
}

const state = {
  startedAt: Date.now(),
  lastCycleAt: 0,
  lastCycleDurationMs: 0,
  cycleCount: 0,
  consecutiveErrors: 0,
  lastError: null as string | null,
  lastFundingDataTs: 0,
  warnings: [] as string[],
};

const MAX_CONSECUTIVE_ERRORS = 5;
const STALE_DATA_THRESHOLD_MS = 600_000; // 10 min
const MAX_CYCLE_DURATION_MS = 120_000; // 2 min

export function recordCycleStart(): void {
  state.lastCycleAt = Date.now();
}

export function recordCycleEnd(durationMs: number): void {
  state.lastCycleDurationMs = durationMs;
  state.cycleCount++;
  state.consecutiveErrors = 0;
  state.warnings = [];

  if (durationMs > MAX_CYCLE_DURATION_MS) {
    state.warnings.push(`Slow cycle: ${durationMs}ms (limit: ${MAX_CYCLE_DURATION_MS}ms)`);
    logger.warn("Slow cycle detected", { durationMs });
  }
}

export function recordCycleError(error: string): void {
  state.consecutiveErrors++;
  state.lastError = error;

  if (state.consecutiveErrors >= MAX_CONSECUTIVE_ERRORS) {
    logger.error("HEALTH: Too many consecutive errors — bot may be stuck", {
      consecutiveErrors: state.consecutiveErrors,
      lastError: error,
    });
  }
}

export function recordFundingDataTimestamp(ts: number): void {
  state.lastFundingDataTs = ts;
}

export function getHealthStatus(): HealthStatus {
  const now = Date.now();
  const staleDataDetected =
    state.lastFundingDataTs > 0 &&
    now - state.lastFundingDataTs > STALE_DATA_THRESHOLD_MS;

  const isHealthy =
    state.consecutiveErrors < MAX_CONSECUTIVE_ERRORS &&
    !staleDataDetected &&
    (state.cycleCount === 0 || now - state.lastCycleAt < STALE_DATA_THRESHOLD_MS * 3);

  const warnings = [...state.warnings];
  if (staleDataDetected) warnings.push("Stale funding data detected");
  if (state.consecutiveErrors >= 3)
    warnings.push(`${state.consecutiveErrors} consecutive errors`);

  return {
    botUptime: now - state.startedAt,
    lastCycleAt: state.lastCycleAt,
    lastCycleDurationMs: state.lastCycleDurationMs,
    cycleCount: state.cycleCount,
    consecutiveErrors: state.consecutiveErrors,
    lastError: state.lastError,
    isHealthy,
    staleDataDetected,
    warnings,
  };
}

/** Send alert via webhook (Telegram, Discord, etc.) */
export async function sendAlert(
  message: string,
  webhookUrl?: string
): Promise<void> {
  const url = webhookUrl ?? process.env.ALERT_WEBHOOK_URL;
  if (!url) {
    logger.warn("Alert (no webhook configured):", { message });
    return;
  }

  try {
    await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        text: `[MERIDIAN] ${message}`,
        content: `[MERIDIAN] ${message}`,
      }),
    });
    logger.info("Alert sent", { message });
  } catch (err) {
    logger.error("Failed to send alert", {
      error: err instanceof Error ? err.message : String(err),
    });
  }
}
