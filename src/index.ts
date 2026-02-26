// ─────────────────────────────────────────────────────────────────────────────
// Jito BAM TypeScript Client — Main facade
//
// Orchestrates tip-account fetching, dynamic tip calculation, tip instruction
// construction, and private transaction submission into a single ergonomic API.
// ─────────────────────────────────────────────────────────────────────────────
import {
  Connection,
  Keypair,
  PublicKey,
  SystemProgram,
  TransactionInstruction,
  TransactionMessage,
  VersionedTransaction,
} from "@solana/web3.js";

import {
  type BamClientConfig,
  type BamSubmitResult,
  type CongestionMetrics,
  type TipConfig,
  resolveConfig,
} from "./config";
import { JitoBamError } from "./errors";
import { fetchTipAccounts, pickRandomTipAccount } from "./tipAccounts";
import {
  calculateDynamicTip,
  congestionScore,
  sampleCongestion,
} from "./tipCalculator";
import {
  sendPrivateTransaction,
  sendBundle,
  getBundleStatus,
  type PrivateSubmitOptions,
  type BundleStatusResult,
} from "./privateSubmit";

// ── Re-exports ──────────────────────────────────────────────────────────────
export * from "./config";
export * from "./errors";
export * from "./tipAccounts";
export * from "./tipCalculator";
export * from "./privateSubmit";

// ── Client ──────────────────────────────────────────────────────────────────

export class JitoBamClient {
  private readonly bamEndpoint: string;
  private readonly connection: Connection;
  private readonly timeoutMs: number;
  private readonly tipConfig: Required<TipConfig>;
  private readonly authToken?: string;

  /** Cached tip accounts (refreshed on demand). */
  private tipAccounts: PublicKey[] = [];
  private tipAccountsFetchedAt = 0;

  /** Cache TTL for tip accounts (5 minutes). */
  private static readonly TIP_CACHE_TTL_MS = 5 * 60 * 1_000;

  constructor(config: BamClientConfig) {
    const resolved = resolveConfig(config);
    this.bamEndpoint = resolved.bamEndpoint;
    this.connection = new Connection(resolved.rpcUrl, "confirmed");
    this.timeoutMs = resolved.timeoutMs;
    this.tipConfig = resolved.tip;
    this.authToken = config.authToken;
  }

  // ── Tip accounts ────────────────────────────────────────────────────────

  /**
   * Get the current Jito tip accounts, fetching from the BAM endpoint
   * if the cache has expired.
   */
  async getTipAccounts(forceRefresh = false): Promise<PublicKey[]> {
    const stale =
      Date.now() - this.tipAccountsFetchedAt >
      JitoBamClient.TIP_CACHE_TTL_MS;

    if (forceRefresh || stale || this.tipAccounts.length === 0) {
      this.tipAccounts = await fetchTipAccounts(
        this.bamEndpoint,
        this.timeoutMs,
      );
      this.tipAccountsFetchedAt = Date.now();
    }

    return this.tipAccounts;
  }

  // ── Dynamic tip ─────────────────────────────────────────────────────────

  /**
   * Sample congestion and compute the optimal tip.
   *
   * Returns the tip amount (lamports), the raw metrics, and the
   * congestion score for observability.
   */
  async computeDynamicTip(): Promise<{
    tipLamports: number;
    metrics: CongestionMetrics;
    score: number;
  }> {
    const metrics = await sampleCongestion(this.connection);
    const score = congestionScore(metrics);
    const tipLamports = calculateDynamicTip(metrics, this.tipConfig);
    return { tipLamports, metrics, score };
  }

  // ── Transaction building ────────────────────────────────────────────────

  /**
   * Build a Jito tip instruction (a plain SOL transfer to a tip account).
   *
   * @param payer         Fee-payer public key.
   * @param tipLamports   Amount to tip.
   * @param tipAccount    Optional explicit account; random if omitted.
   */
  async buildTipInstruction(
    payer: PublicKey,
    tipLamports: number,
    tipAccount?: PublicKey,
  ): Promise<TransactionInstruction> {
    const recipient =
      tipAccount ??
      this.tipConfig.fixedTipAccount ??
      pickRandomTipAccount(await this.getTipAccounts());

    return SystemProgram.transfer({
      fromPubkey: payer,
      toPubkey: recipient,
      lamports: tipLamports,
    });
  }

  /**
   * Assemble a V0 versioned transaction from application instructions,
   * automatically appending a dynamic Jito tip as the final instruction.
   *
   * @param instructions  Your application instructions (tip is appended).
   * @param payer         Fee-payer keypair.
   * @param signers       Additional signers (payer signs automatically).
   * @param tipOverride   Explicit tip in lamports; if omitted, computed
   *                      dynamically from network congestion.
   * @returns             Signed `VersionedTransaction` + the tip metadata.
   */
  async buildTippedTransaction(
    instructions: TransactionInstruction[],
    payer: Keypair,
    signers: Keypair[] = [],
    tipOverride?: number,
  ): Promise<{
    transaction: VersionedTransaction;
    tipLamports: number;
    tipAccount: PublicKey;
    congestionScore: number;
  }> {
    // 1. Compute tip
    let tipLamports: number;
    let score: number;

    if (tipOverride !== undefined) {
      tipLamports = tipOverride;
      score = -1; // not computed
    } else {
      const result = await this.computeDynamicTip();
      tipLamports = result.tipLamports;
      score = result.score;
    }

    // 2. Build tip instruction
    const accounts = await this.getTipAccounts();
    const tipAccount =
      this.tipConfig.fixedTipAccount ?? pickRandomTipAccount(accounts);

    const tipIx = SystemProgram.transfer({
      fromPubkey: payer.publicKey,
      toPubkey: tipAccount,
      lamports: tipLamports,
    });

    // 3. Assemble all instructions — tip is LAST
    const allInstructions = [...instructions, tipIx];

    // 4. Fetch recent blockhash
    const { blockhash, lastValidBlockHeight } =
      await this.connection.getLatestBlockhash("confirmed");

    // 5. Compile V0 message
    const messageV0 = new TransactionMessage({
      payerKey: payer.publicKey,
      recentBlockhash: blockhash,
      instructions: allInstructions,
    }).compileToV0Message();

    // 6. Sign
    const allSigners = [payer, ...signers];
    const transaction = new VersionedTransaction(messageV0);
    transaction.sign(allSigners);

    return { transaction, tipLamports, tipAccount, congestionScore: score };
  }

  // ── Private submission ──────────────────────────────────────────────────

  /**
   * Build a tipped transaction and submit it privately via BAM in one call.
   *
   * This is the primary high-level method — it:
   *   1. Fetches tip accounts
   *   2. Samples congestion → computes dynamic tip
   *   3. Appends tip as the final instruction
   *   4. Signs and submits via `sendPrivateTransaction`
   *
   * The transaction **never** enters the public mempool.
   */
  async buildAndSubmitPrivate(
    instructions: TransactionInstruction[],
    payer: Keypair,
    signers: Keypair[] = [],
    opts: PrivateSubmitOptions = {},
  ): Promise<
    BamSubmitResult & {
      tipLamports: number;
      tipAccount: PublicKey;
      congestionScore: number;
    }
  > {
    const { transaction, tipLamports, tipAccount, congestionScore: score } =
      await this.buildTippedTransaction(instructions, payer, signers);

    const result = await sendPrivateTransaction(
      this.bamEndpoint,
      transaction,
      {
        ...opts,
        authToken: this.authToken,
        timeoutMs: this.timeoutMs,
      },
    );

    return {
      ...result,
      tipLamports,
      tipAccount,
      congestionScore: score,
    };
  }

  /**
   * Submit a pre-signed transaction privately (no tip injection).
   * Use this when you've already built and signed the transaction yourself.
   */
  async submitPrivate(
    transaction: VersionedTransaction,
    opts: PrivateSubmitOptions = {},
  ): Promise<BamSubmitResult> {
    return sendPrivateTransaction(this.bamEndpoint, transaction, {
      ...opts,
      authToken: this.authToken,
      timeoutMs: this.timeoutMs,
    });
  }

  /**
   * Submit a bundle of transactions atomically via BAM.
   */
  async submitBundle(
    transactions: VersionedTransaction[],
  ): Promise<{ bundleId: string }> {
    return sendBundle(this.bamEndpoint, transactions, {
      authToken: this.authToken,
      timeoutMs: this.timeoutMs,
    });
  }

  /**
   * Check the status of a previously submitted bundle.
   */
  async checkBundleStatus(bundleId: string): Promise<BundleStatusResult> {
    return getBundleStatus(this.bamEndpoint, bundleId, {
      authToken: this.authToken,
      timeoutMs: this.timeoutMs,
    });
  }

  // ── Accessors ───────────────────────────────────────────────────────────

  get endpoint(): string {
    return this.bamEndpoint;
  }

  get rpcConnection(): Connection {
    return this.connection;
  }
}
