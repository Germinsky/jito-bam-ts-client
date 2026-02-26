// ─────────────────────────────────────────────────────────────────────────────
// Jito BAM — Dynamic tip calculator
//
// Samples on-chain congestion signals and computes an optimal tip that
// maximises inclusion probability while avoiding overpayment.
//
// Strategy:
//   1. Pull recent priority-fee percentiles via `getRecentPrioritizationFees`.
//   2. Sample slot performance via `getRecentPerformanceSamples`.
//   3. Blend the signals into a congestion score ∈ [0, 1].
//   4. Map the score through a power-curve to produce the final tip.
// ─────────────────────────────────────────────────────────────────────────────
import { Connection } from "@solana/web3.js";
import type { CongestionMetrics, TipConfig } from "./config";
import { CongestionFetchError, TipCalculationError } from "./errors";

// ── Public API ──────────────────────────────────────────────────────────────

/**
 * Sample current network congestion from an RPC node.
 *
 * @param connection  Active Solana RPC connection.
 * @returns           A snapshot of congestion metrics.
 */
export async function sampleCongestion(
  connection: Connection,
): Promise<CongestionMetrics> {
  try {
    // Fetch recent priority fees (returns per-slot minimums for included txs)
    const [recentFees, perfSamples] = await Promise.all([
      connection.getRecentPrioritizationFees(),
      connection.getRecentPerformanceSamples(10),
    ]);

    // ── Priority-fee stats ──────────────────────────────────────────────
    const feeValues = recentFees
      .map((f) => f.prioritizationFee)
      .filter((f) => f > 0)
      .sort((a, b) => a - b);

    const avgPriorityFee =
      feeValues.length > 0
        ? feeValues.reduce((s, v) => s + v, 0) / feeValues.length
        : 0;

    const p75Index = Math.floor(feeValues.length * 0.75);
    const p75PriorityFee = feeValues[p75Index] ?? 0;

    // ── Slot utilisation ────────────────────────────────────────────────
    // Each perf sample covers ~60 slots.  Slot utilisation ≈
    //   numTransactions / (numSlots × MAX_TX_PER_SLOT)
    // We approximate MAX_TX_PER_SLOT ≈ 3 000 for a conservative estimate.
    const MAX_TX_PER_SLOT = 3_000;
    let slotUtilisation = 0;
    let recentTxCount = 0;

    if (perfSamples.length > 0) {
      const totalSlots = perfSamples.reduce((s, p) => s + p.numSlots, 0);
      const totalTx = perfSamples.reduce(
        (s, p) => s + p.numTransactions,
        0,
      );
      recentTxCount = totalTx;
      slotUtilisation =
        totalSlots > 0
          ? Math.min(1, totalTx / (totalSlots * MAX_TX_PER_SLOT))
          : 0;
    }

    return {
      avgPriorityFee,
      p75PriorityFee,
      slotUtilisation,
      recentTxCount,
      sampledAt: Date.now(),
    };
  } catch (err) {
    throw new CongestionFetchError(
      "Failed to sample congestion metrics from RPC",
      err,
    );
  }
}

/**
 * Compute a congestion score ∈ [0, 1] from raw metrics.
 *
 * The score blends:
 *   • 40 % from slot utilisation (direct capacity pressure)
 *   • 60 % from normalised P75 priority fee (market signal)
 *
 * The fee component is normalised against a reference ceiling of 1 000 000
 * micro-lamports/CU — anything above is treated as maximum congestion.
 */
export function congestionScore(metrics: CongestionMetrics): number {
  const FEE_CEILING = 1_000_000; // micro-lamports/CU
  const normFee = Math.min(1, metrics.p75PriorityFee / FEE_CEILING);
  const score = 0.4 * metrics.slotUtilisation + 0.6 * normFee;
  return Math.max(0, Math.min(1, score));
}

/**
 * Calculate the dynamic tip in lamports based on current congestion.
 *
 * @param metrics     Congestion snapshot (from {@link sampleCongestion}).
 * @param tipConfig   The resolved tip configuration.
 * @returns           Tip amount in lamports, clamped to [min, max].
 *
 * The mapping uses a power-curve:
 *
 * ```
 *   tip = base × (1 + score ^ exponent × (max / base − 1))
 * ```
 *
 * At score = 0 ⇒ tip ≈ base.
 * At score = 1 ⇒ tip ≈ max.
 * The exponent controls how steeply the curve ramps.
 */
export function calculateDynamicTip(
  metrics: CongestionMetrics,
  tipConfig: Required<TipConfig>,
): number {
  const { minLamports, maxLamports, baseLamports, curveExponent } = tipConfig;

  if (baseLamports <= 0) {
    throw new TipCalculationError("baseLamports must be > 0");
  }

  const score = congestionScore(metrics);

  // Power-curve mapping
  const scaleFactor = Math.pow(score, curveExponent);
  const range = maxLamports / baseLamports - 1;
  const rawTip = Math.round(baseLamports * (1 + scaleFactor * range));

  // Clamp
  return Math.max(minLamports, Math.min(maxLamports, rawTip));
}

/**
 * One-shot helper: sample congestion → compute tip.
 */
export async function getDynamicTip(
  connection: Connection,
  tipConfig: Required<TipConfig>,
): Promise<{ tip: number; metrics: CongestionMetrics; score: number }> {
  const metrics = await sampleCongestion(connection);
  const score = congestionScore(metrics);
  const tip = calculateDynamicTip(metrics, tipConfig);
  return { tip, metrics, score };
}
