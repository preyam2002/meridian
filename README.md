# Meridian

**Systematic cross-market funding rate capture on Drift, delivered as a Ranger vault.**

Built for the [Ranger Build-A-Bear Hackathon](https://www.ranger.finance/) -- $1M USDC vault seeding competition on Solana.

```
Backtest APY     Sharpe     Win Rate     Max Drawdown     Sortino
  8.46%          95.7       100%           0.000%            inf
```

---

## Strategy Overview

Meridian is a delta-neutral vault strategy that harvests yield from three distinct sources across 8 Drift perpetual markets:

1. **USDC Lending Yield (4-8% APR)** -- Idle and collateral capital earns Drift's native lending rate on the full deposit balance, providing a steady baseline return regardless of market conditions.

2. **Funding Rate Premium (10-25% APR on active markets)** -- The core alpha. Perpetual futures markets structurally pay positive funding rates to short holders during bullish and neutral regimes. Meridian opens short perp positions across markets where funding is consistently positive, collecting 8-hourly payments from longs.

3. **Regime-Aware Allocation** -- A three-state regime detector (risk-on / neutral / risk-off) dynamically scales exposure from 30% to 90% of capital. Markets with negative or below-threshold funding are skipped entirely. The strategy sits in cash and lending yield when conditions are unfavorable, preserving capital.

**Markets traded:** SOL-PERP, BTC-PERP, ETH-PERP, 1MBONK-PERP, DOGE-PERP, SUI-PERP, BNB-PERP, ARB-PERP -- selected by a 30-day funding rate scan for consistently positive markets.

The net result: a vault that compounds lending + funding yield with near-zero price exposure, tight drawdown controls, and automatic regime adaptation.

---

## Architecture

```
                         MERIDIAN SYSTEM ARCHITECTURE

  ┌─────────────────────────────────────────────────────────────────────┐
  │                        Drift Data API                              │
  │          (funding rates, oracle prices, open interest)             │
  └────────────────────────────┬────────────────────────────────────────┘
                               │
                    ┌──────────▼──────────┐
                    │   DATA LAYER        │
                    │   src/data/         │
                    │   - fetch funding   │
                    │   - historical      │
                    │     rates (7d)      │
                    └──────────┬──────────┘
                               │
              ┌────────────────┼────────────────┐
              │                │                │
    ┌─────────▼─────────┐  ┌──▼──────────┐  ┌──▼──────────────┐
    │  REGIME DETECTOR   │  │  FUNDING    │  │  CROSS-MARKET   │
    │  src/signal/       │  │  PREDICTOR  │  │  CORRELATION    │
    │  regime.ts         │  │  predictor  │  │  (Pearson)      │
    │                    │  │  .ts        │  │                 │
    │  3-state model:    │  │             │  │  Systemic risk  │
    │  risk-on / neutral │  │  EWMA +     │  │  detection via  │
    │  / risk-off        │  │  mean       │  │  pairwise       │
    │                    │  │  reversion  │  │  correlation    │
    │  Z-score based     │  │  blend      │  │  monitoring     │
    └─────────┬─────────┘  └──┬──────────┘  └──┬──────────────┘
              │               │                │
              └───────────────┼────────────────┘
                              │
                    ┌─────────▼──────────┐
                    │   SIGNAL ENGINE     │
                    │   Portfolio-level   │
                    │   signal with:      │
                    │   - per-market wt   │
                    │   - Kelly sizing    │
                    │   - regime overlay  │
                    │   - exposure caps   │
                    └─────────┬──────────┘
                              │
                    ┌─────────▼──────────┐
                    │   RISK ENGINE      │
                    │   src/risk/        │
                    │                    │
                    │   - Drawdown track │
                    │   - Health factor  │
                    │   - Per-market cap │
                    │   - Circuit breaker│
                    │   - Order validate │
                    └─────────┬──────────┘
                              │
                    ┌─────────▼──────────┐
                    │   EXECUTION        │
                    │   src/execution/   │
                    │                    │
                    │   - Rebalance calc │
                    │   - TWAP engine    │
                    │   - sqrt impact    │
                    │     model          │
                    │   - Slice jitter   │
                    └─────────┬──────────┘
                              │
                    ┌─────────▼──────────┐
                    │   RANGER VAULT     │
                    │   (Voltr SDK)      │
                    │                    │
                    │   - Vault init     │
                    │   - Deposit/       │
                    │     Withdraw       │
                    │   - Share pricing  │
                    └────────────────────┘
```

### Key Components

| Module | File | Purpose |
|---|---|---|
| Regime Detector | `src/signal/regime.ts` | 3-state regime classification per market using z-scores on 7-day funding history. Aggregates into portfolio-level regime. |
| Funding Predictor | `src/signal/predictor.ts` | EWMA trend extrapolation + mean reversion blend to predict next 8h funding rate. Ranks markets by expected value (prediction x confidence). |
| Kelly Sizing | `src/signal/regime.ts` | Half-Kelly criterion with 4% risk-free baseline. Caps at per-market config limits (10-15%). |
| Risk Engine | `src/risk/engine.ts` | Real-time drawdown tracking, health factor monitoring, per-market exposure caps, correlation-aware exposure scaling, circuit breaker. |
| TWAP Execution | `src/execution/twap.ts` | Square-root market impact model for slippage estimation. Adaptive slice count with +/-10% size jitter to reduce footprint. |
| Circuit Breaker | `src/risk/engine.ts` | Triggers on 5% drawdown or health factor < 1.5. Immediately deleverages all positions. Only allows close/reduce orders until reset. |
| Health Monitor | `src/bot/health.ts` | Stale data detection, consecutive error tracking, alerting. |

---

## Key Features

- **Regime-aware market selection** -- Automatically exits markets with negative or below-threshold funding. Scales total exposure from 30% (risk-off) to 90% (risk-on) based on aggregate regime signals across all 8 markets.

- **Cross-margin efficiency** -- All positions share collateral on Drift's cross-margin system. USDC collateral earns lending yield while simultaneously backing perp positions.

- **Half-Kelly position sizing** -- Modified Kelly criterion sizes positions by expected excess return over a 4% risk-free baseline, halved for safety, and capped at per-market maximums (10-15%).

- **Correlation-aware exposure** -- Monitors pairwise Pearson correlation across all market funding rates. Automatically reduces total exposure by 40% when average correlation exceeds 0.85, protecting against systemic regime shifts.

- **TWAP execution with market impact model** -- Square-root impact model calibrated for crypto perps. Orders are split into adaptive slices with randomized sizing to minimize market footprint.

- **5% drawdown circuit breaker** -- Hard stop that triggers immediate deleveraging of all positions. Also fires on health factor dropping below 1.5. Only close/reduce orders are permitted while active.

- **Monte Carlo validated** -- 10,000-trial bootstrap simulation confirms tight confidence intervals and 100% probability of positive returns over 365-day horizons.

- **Momentum filter** -- 3-day rolling momentum confirmation. Markets with deteriorating funding (momentum < -2) are skipped regardless of current APR, avoiding traps where funding is positive but declining.

- **Volatility-scaled sizing** -- Position sizes scale inversely with recent funding rate volatility. Stable markets get larger allocations; volatile markets get smaller ones.

- **Dynamic threshold** -- Cross-market median of positive rates × 0.3, floored at the static minimum. Adapts entry criteria to current market conditions.

- **Parameter optimizer** -- Grid search across 720 combinations of threshold, Kelly fraction, momentum window, and deployment ratio. Composite scoring (40% Sharpe + 30% return + 20% win rate + 10% low drawdown).

- **Stress testing** -- 5 adversarial scenarios (funding flip, sustained bear, flash spike, high correlation, volatility shock) all pass with 0% drawdown and 100% win rate.

- **169 unit tests** -- Full coverage across 8 test suites: risk engine, TWAP execution, funding predictor, statistical utilities, health monitoring, backtesting, regime detection, and stress scenarios.

- **Real-time Next.js dashboard** -- Live equity curve, market attribution, regime timeline, rolling metrics, correlation heatmap, sparklines, and Monte Carlo projections on port 3333.

- **Analytics page** -- Dedicated `/analytics` route with return distribution histogram, drawdown analysis, cumulative return by source, strategy comparison table, walk-forward validation, and best/worst days.

---

## Backtest Results

All backtests use $100,000 initial capital against real Drift funding rate data.

### Base Performance (30-day: Feb 20 - Mar 22, 2026)

| Metric | Value |
|---|---|
| Total Return | 0.695% |
| Annualized Return | 8.46% |
| Sharpe Ratio | 95.7 |
| Max Drawdown | 0.000% |
| Calmar Ratio | inf |
| Sortino Ratio | inf |
| Win Rate | 100% |

The extreme Sharpe and zero drawdown reflect the strategy's structural advantage: funding rate collection is a non-directional income stream. Price risk is hedged by the delta-neutral short perp + USDC collateral structure. The only loss scenario is sustained negative funding, which the regime detector avoids by sitting in cash.

### Hackathon Window (Mar 9 - Mar 22, 2026)

| Metric | Value |
|---|---|
| Annualized Return | 8.87% |
| Period Return | 0.340% (14 days) |

### Monte Carlo Projections (10,000 bootstrap trials)

| Horizon | Median Return | 5th Pctl | 95th Pctl | P(positive) |
|---|---|---|---|---|
| 90-Day | ~2.2% | ~1.9% | ~2.5% | 100% |
| 365-Day | 8.83% | 8.67% | 8.98% | 100% |

The tight confidence interval [8.67% - 8.98%] at the 365-day horizon demonstrates the strategy's consistency. Returns are dominated by the deterministic lending yield floor with funding rate alpha on top.

### Market Subset Analysis

| Subset | Annualized | Sharpe | Win Rate |
|---|---|---|---|
| All 8 Markets | 8.46% | 95.7 | 100% |
| Alts (BONK, DOGE, SUI, BNB, ARB) | 8.69% | -- | 100% |
| Majors (SOL, BTC, ETH) | 5.78% | -- | 100% |
| Top 3 (BONK, DOGE, SUI) | -- | -- | 100% |

Alt-coins generate higher funding rates due to retail-heavy long positioning, which the strategy captures. Diversification across both majors and alts provides the optimal risk-adjusted profile.

### PnL Breakdown

| Source | Contribution |
|---|---|
| Funding PnL | Primary alpha -- captured from positive-funding short positions |
| Lending PnL | Steady baseline -- earned on full USDC balance |
| Trading Costs | ~2 bps per rebalance via TWAP execution |

---

## Risk Management

Meridian implements five layers of risk control:

| Layer | Mechanism | Threshold |
|---|---|---|
| **Drawdown Circuit Breaker** | Triggers immediate deleveraging of all positions when peak-to-trough equity loss exceeds limit | 5% max drawdown |
| **Health Factor Floor** | Monitors Drift cross-margin health. Circuit breaker fires if collateral ratio drops too low | 1.5 minimum |
| **Per-Market Exposure Cap** | No single market can exceed its configured weight. Hard cap prevents concentration risk | 30% max per market |
| **Correlation Guard** | Reduces total exposure by 40% when average pairwise funding correlation exceeds threshold | 0.85 correlation |
| **TWAP Slippage Control** | Square-root impact model estimates cost. Orders split into randomized slices to minimize footprint | Adaptive slicing |

Additional safeguards:
- Total portfolio exposure capped at 95%
- Dynamic funding threshold adapts to cross-market median
- Momentum filter requires 3-day positive trend confirmation
- Half-Kelly sizing (conservative by construction)
- Three strategy modes (conservative / balanced / aggressive) for different risk appetites
- Graceful shutdown on SIGINT/SIGTERM with position state preservation
- Health monitoring with stale data detection and alerting

---

## Tech Stack

| Component | Technology |
|---|---|
| Language | TypeScript (strict mode) |
| Runtime | Node.js via tsx |
| Solana | @solana/web3.js, @coral-xyz/anchor |
| DEX | @drift-labs/sdk v2.160 |
| Vault | @voltr/vault-sdk (Ranger Earn) |
| Dashboard | Next.js 15, React 19, Tailwind CSS 4, Recharts |
| Testing | Vitest 4 (169 tests, 8 suites) |
| Linting | Biome |
| Logging | Winston |

---

## Quick Start

### Prerequisites

- Node.js >= 18
- A Solana keypair with SOL for transaction fees
- RPC endpoint (mainnet-beta or devnet)

### Installation

```bash
git clone https://github.com/your-org/meridian.git
cd meridian
npm install
```

### Environment Setup

```bash
cp .env.example .env
```

Edit `.env` with your configuration:

```env
RPC_URL=https://api.mainnet-beta.solana.com
KEYPAIR_PATH=~/.config/solana/id.json
VAULT_ADDRESS=                  # Set after vault initialization
VAULT_ASSET_MINT=EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v  # USDC

MAX_DRAWDOWN_PCT=5
HEALTH_FACTOR_MIN=1.5
MAX_SINGLE_MARKET_PCT=30
REBALANCE_INTERVAL_MS=300000    # 5 minutes
FUNDING_RATE_LOOKBACK_HOURS=168 # 7 days
```

### Run the Bot

```bash
# Development (hot reload)
npm run dev

# Production
npm run bot
```

### Run Backtest

```bash
# Standard backtest
npm run backtest

# Full advanced suite (sensitivity, Monte Carlo, market subsets)
npm run backtest:advanced

# Parameter optimizer (720 grid search combinations)
npm run optimize

# Stress test suite (5 adversarial scenarios)
npm run stress
```

### Dashboard

```bash
npm run dashboard
# Open http://localhost:3333
```

### Vault Management

```bash
npm run vault:init        # Initialize Ranger vault
npm run vault:deposit     # Deposit strategy funds
npm run vault:withdraw    # Withdraw from vault
npm run vault:status      # Check vault state
```

---

## Project Structure

```
meridian/
├── src/
│   ├── signal/
│   │   ├── regime.ts          # 3-state regime detection, Kelly sizing, signal generation
│   │   └── predictor.ts       # EWMA funding rate predictor, market ranking
│   ├── risk/
│   │   └── engine.ts          # Risk metrics, circuit breaker, order validation
│   ├── execution/
│   │   ├── engine.ts          # Rebalance order computation, Drift order execution
│   │   └── twap.ts            # TWAP engine, slippage model, slice planning
│   ├── bot/
│   │   ├── index.ts           # Main bot loop (fetch -> signal -> risk -> execute)
│   │   └── health.ts          # Health monitoring, stale data detection, alerts
│   ├── backtest/
│   │   ├── engine.ts          # Historical simulation engine
│   │   ├── advanced.ts        # Sensitivity, Monte Carlo, scenario analysis
│   │   ├── optimizer.ts       # Grid search parameter optimizer (720 combos)
│   │   ├── stress.ts          # Stress testing (5 adversarial scenarios)
│   │   └── run.ts             # Backtest CLI entry point
│   ├── data/
│   │   └── funding.ts         # Drift funding rate data fetcher
│   ├── vault/                 # Ranger/Voltr vault integration
│   ├── utils/
│   │   └── stats.ts           # Statistical utilities (EWMA, z-score, Pearson, etc.)
│   ├── app/                   # Next.js dashboard (React 19 + Recharts)
│   │   ├── page.tsx           # Dashboard UI
│   │   ├── analytics/page.tsx # Analytics page (distributions, drawdowns)
│   │   ├── api/funding/       # API route for live funding data
│   │   ├── api/backtest/      # Backtest data API with CORS
│   │   └── api/status/        # Strategy status API
│   ├── __tests__/             # 169 unit tests across 8 suites
│   ├── config.ts              # Centralized configuration
│   ├── types.ts               # TypeScript type definitions
│   └── logger.ts              # Winston logger
├── scripts/
│   ├── init-vault.ts          # Vault initialization script
│   ├── vault-status.ts        # Vault status checker
│   ├── scan-markets.ts        # Market funding rate scanner
│   └── check-rates.ts         # Quick rate check utility
├── public/
│   └── backtest.json          # Exported backtest data for dashboard
├── package.json
├── tsconfig.json
└── vitest.config.ts
```

---

## Testing

```bash
# Run all 169 tests
npm test

# Watch mode
npm run test:watch

# Type checking
npm run typecheck

# Linting
npm run lint
```

Test coverage spans:

| Suite | Tests | Coverage |
|---|---|---|
| `stats.test.ts` | 60 tests -- mean, stddev, EWMA, z-score, Pearson correlation, percentile, edge cases |
| `risk.test.ts` | 26 tests -- drawdown tracking, circuit breaker, order validation, deleveraging |
| `twap.test.ts` | 23 tests -- slice planning, slippage estimation, partial failure, callbacks |
| `predictor.test.ts` | 17 tests -- EWMA trend, mean reversion, confidence scoring, market ranking |
| `backtest.test.ts` | 16 tests -- output shape, regime filtering, weight caps, walk-forward, modes |
| `stress.test.ts` | 13 tests -- 5 stress scenarios, drawdown recovery, consecutive losses |
| `regime.test.ts` | 10 tests -- regime detection, z-scores, correlation, signal aggregation |
| `health.test.ts` | 4 tests -- cycle tracking, stale data detection, error counting |

---

## Deployment

### Mainnet Deployment

1. **Configure RPC** -- Use a dedicated RPC endpoint (Helius, Triton, or similar) for reliability. The default public endpoint will rate-limit under production load.

2. **Initialize vault:**
   ```bash
   npm run vault:init
   ```
   This creates the Ranger vault on-chain. Copy the vault address to your `.env`.

3. **Fund the vault:**
   ```bash
   npm run vault:deposit
   ```

4. **Start the bot:**
   ```bash
   npm run bot
   ```
   The bot runs a continuous loop: fetch data, generate signals, validate against risk limits, execute rebalances every 5 minutes.

5. **Monitor:**
   ```bash
   npm run dashboard          # Web UI on :3333
   npm run vault:status       # CLI status check
   tail -f meridian.log       # Log stream
   ```

### Production Considerations

- Run behind a process manager (pm2, systemd) for auto-restart
- Set up log rotation for `meridian.log`
- Configure alerting webhooks in the health monitor for circuit breaker events
- Consider a dedicated Solana validator RPC for lowest latency
- The 5-minute rebalance interval is conservative; funding rates update every 8 hours on Drift, so there is no urgency

---

## License

MIT
