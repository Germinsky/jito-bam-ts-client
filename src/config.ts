// ─────────────────────────────────────────────────────────────────────────────
// Jito BAM TypeScript Client — Configuration & types
// ─────────────────────────────────────────────────────────────────────────────
import { PublicKey } from "@solana/web3.js";

// ── BAM Endpoints (2026) ────────────────────────────────────────────────────

/** Mainnet BAM block-engine regions */
export const BAM_ENDPOINTS = {
  /** Primary endpoint — Amsterdam */
  amsterdam: "https://amsterdam.mainnet.block-engine.jito.wtf",
  /** Frankfurt */
  frankfurt: "https://frankfurt.mainnet.block-engine.jito.wtf",
  /** New York */
  ny: "https://ny.mainnet.block-engine.jito.wtf",
  /** Tokyo */
  tokyo: "https://tokyo.mainnet.block-engine.jito.wtf",
  /** Salt Lake City */
  slc: "https://slc.mainnet.block-engine.jito.wtf",
} as const;

export type BamRegion = keyof typeof BAM_ENDPOINTS;

// ── Well-known Jito tip accounts ────────────────────────────────────────────

export const JITO_TIP_ACCOUNTS: PublicKey[] = [
  new PublicKey("96gYZGLnJYVFmbjzopPSU6QiEV5fGqZNyN9nmNhvrZU5"),
  new PublicKey("HFqU5x63VTqvQss8hp11i4bVqkfRtQ7NmXwkiY8qHb2G"),
  new PublicKey("Cw8CFyM9FkoMi7K7Crf6HNQqf4uEMzpKw6QNghXLvLkY"),
  new PublicKey("ADaUMid9yfUytqMBgopwjb2DTLSLjT5SKoLUfEpAQdgt"),
  new PublicKey("DfXygSm4jCyNCybVYYK6DwvWqjKee8pbDmJGcLWNDXjh"),
  new PublicKey("ADuUkR4vqLUMWXxW9gh6D6L8pMSawimctcNZ5pGwDcEt"),
  new PublicKey("DttWaMuVvTiduZRnguLF7jNxTgiMBZ1hyAumKUiL2KRL"),
  new PublicKey("3AVi9Tg9Uo68tJfuvoKvqKNWKkC5wPdSSdeBnizKZ6jT"),
];

// ── Client Configuration ────────────────────────────────────────────────────

export interface BamClientConfig {
  /** BAM block-engine endpoint URL (or use `region` shorthand). */
  bamEndpoint?: string;

  /** Region shorthand – resolved to a URL if `bamEndpoint` is not set. */
  region?: BamRegion;

  /** Solana RPC URL used for congestion metrics & blockhash fetching. */
  rpcUrl: string;

  /** Optional auth token if the BAM endpoint requires one. */
  authToken?: string;

  /** Request timeout in ms (default: 10 000). */
  timeoutMs?: number;

  /** Tip configuration overrides. */
  tip?: TipConfig;
}

export interface TipConfig {
  /** Hard floor – never tip below this (lamports). Default: 1 000. */
  minLamports?: number;

  /** Hard ceiling – never tip above this (lamports). Default: 500 000 000 (0.5 SOL). */
  maxLamports?: number;

  /** Base tip used when congestion is at the median (lamports). Default: 10 000. */
  baseLamports?: number;

  /**
   * Multiplier curve exponent.  Higher = steeper tip ramp at high
   * congestion.  Default: 1.5.
   */
  curveExponent?: number;

  /** Pin to a specific tip account instead of random selection. */
  fixedTipAccount?: PublicKey;
}

// ── Response types ──────────────────────────────────────────────────────────

/** Response from `sendPrivateTransaction` / BAM submission. */
export interface BamSubmitResult {
  /** Base-58 transaction signature. */
  signature: string;

  /** Whether the BAM node accepted the tx into its private auction. */
  accepted: boolean;

  /** Slot the transaction is targeting (if returned by the endpoint). */
  targetSlot?: number;

  /** Raw JSON-RPC result for debugging. */
  raw?: unknown;
}

/** Congestion snapshot used for dynamic tip calculation. */
export interface CongestionMetrics {
  /** Recent average priority fee (micro-lamports per CU). */
  avgPriorityFee: number;

  /** 75th-percentile recent priority fee. */
  p75PriorityFee: number;

  /** Recent slot processing time as fraction of the 400 ms budget. */
  slotUtilisation: number;

  /** Number of transactions in a recent sample of blocks. */
  recentTxCount: number;

  /** Timestamp when these metrics were sampled. */
  sampledAt: number;
}

// ── Resolved defaults ───────────────────────────────────────────────────────

export function resolveConfig(cfg: BamClientConfig): Required<
  Pick<BamClientConfig, "bamEndpoint" | "rpcUrl" | "timeoutMs">
> & { tip: Required<TipConfig> } {
  const bamEndpoint =
    cfg.bamEndpoint ??
    (cfg.region ? BAM_ENDPOINTS[cfg.region] : BAM_ENDPOINTS.amsterdam);

  return {
    bamEndpoint,
    rpcUrl: cfg.rpcUrl,
    timeoutMs: cfg.timeoutMs ?? 10_000,
    tip: {
      minLamports: cfg.tip?.minLamports ?? 1_000,
      maxLamports: cfg.tip?.maxLamports ?? 500_000_000,
      baseLamports: cfg.tip?.baseLamports ?? 10_000,
      curveExponent: cfg.tip?.curveExponent ?? 1.5,
      fixedTipAccount: cfg.tip?.fixedTipAccount ?? undefined as any,
    },
  };
}
