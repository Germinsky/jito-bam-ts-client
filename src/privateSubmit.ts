// ─────────────────────────────────────────────────────────────────────────────
// Jito BAM — Private transaction submission
//
// Sends fully-signed transactions to a BAM block-engine endpoint so they
// bypass the public mempool entirely.  Supports both:
//   • `sendPrivateTransaction`  — single-tx private submission
//   • `sendBundle`              — bundle of 1-5 txs (atomic execution)
//
// The BAM endpoint is a JSON-RPC 2.0 service behind TLS.
// ─────────────────────────────────────────────────────────────────────────────
import { VersionedTransaction, Transaction } from "@solana/web3.js";
import bs58 from "bs58";
import { PrivateSubmissionError } from "./errors";
import type { BamSubmitResult } from "./config";

// ── Types ───────────────────────────────────────────────────────────────────

interface JsonRpcRequest {
  jsonrpc: "2.0";
  id: number;
  method: string;
  params: unknown[];
}

interface JsonRpcResponse<T = unknown> {
  jsonrpc: "2.0";
  id: number;
  result?: T;
  error?: { code: number; message: string; data?: unknown };
}

export interface PrivateSubmitOptions {
  /**
   * Skip pre-flight simulation on the BAM node (default: true).
   * BAM nodes typically run their own simulation; setting this avoids
   * double-simulation overhead.
   */
  skipPreflight?: boolean;

  /**
   * Max retries the BAM node should attempt for leader forwarding.
   * Default: 3.
   */
  maxRetries?: number;

  /**
   * If true, wait for confirmation before returning.
   * Default: false (fire-and-forget to reduce latency).
   */
  awaitConfirmation?: boolean;

  /**
   * Optional: front-running protection level.
   *   - "standard"  — default private submission
   *   - "strict"    — TEE-only path, never leaves the enclave unencrypted
   */
  protectionLevel?: "standard" | "strict";
}

// ── Submission functions ────────────────────────────────────────────────────

/**
 * Submit a single signed transaction privately via BAM.
 *
 * The transaction is base-58 encoded and sent as a JSON-RPC call to
 * `sendPrivateTransaction`.  This method guarantees the transaction
 * never touches the public gossip network.
 */
export async function sendPrivateTransaction(
  bamEndpoint: string,
  transaction: VersionedTransaction | Transaction,
  opts: PrivateSubmitOptions & { authToken?: string; timeoutMs?: number } = {},
): Promise<BamSubmitResult> {
  const serialized = transaction.serialize();
  const encoded = bs58.encode(serialized);

  const request: JsonRpcRequest = {
    jsonrpc: "2.0",
    id: 1,
    method: "sendPrivateTransaction",
    params: [
      encoded,
      {
        encoding: "base58",
        skipPreflight: opts.skipPreflight ?? true,
        maxRetries: opts.maxRetries ?? 3,
        protectionLevel: opts.protectionLevel ?? "standard",
      },
    ],
  };

  const response = await rpcCall<string>(
    bamEndpoint,
    request,
    opts.authToken,
    opts.timeoutMs,
  );

  return {
    signature: response,
    accepted: true,
    raw: response,
  };
}

/**
 * Submit a bundle of transactions atomically via BAM.
 *
 * All transactions in the bundle execute in sequence within the same
 * slot.  If any fails, the entire bundle is dropped.
 *
 * @param bamEndpoint  BAM block-engine URL.
 * @param transactions Ordered array of 1-5 signed transactions.
 * @param opts         Submission options.
 * @returns            Bundle ID (used to query status later).
 */
export async function sendBundle(
  bamEndpoint: string,
  transactions: (VersionedTransaction | Transaction)[],
  opts: { authToken?: string; timeoutMs?: number } = {},
): Promise<{ bundleId: string }> {
  if (transactions.length === 0 || transactions.length > 5) {
    throw new PrivateSubmissionError(
      `Bundle must contain 1-5 transactions, got ${transactions.length}`,
    );
  }

  const encoded = transactions.map((tx) => bs58.encode(tx.serialize()));

  const request: JsonRpcRequest = {
    jsonrpc: "2.0",
    id: 1,
    method: "sendBundle",
    params: [encoded, { encoding: "base58" }],
  };

  const bundleId = await rpcCall<string>(
    bamEndpoint,
    request,
    opts.authToken,
    opts.timeoutMs,
  );

  return { bundleId };
}

/**
 * Check the in-flight status of a previously submitted bundle.
 */
export async function getBundleStatus(
  bamEndpoint: string,
  bundleId: string,
  opts: { authToken?: string; timeoutMs?: number } = {},
): Promise<BundleStatusResult> {
  const request: JsonRpcRequest = {
    jsonrpc: "2.0",
    id: 1,
    method: "getBundleStatuses",
    params: [[bundleId]],
  };

  const result = await rpcCall<BundleStatusResponse>(
    bamEndpoint,
    request,
    opts.authToken,
    opts.timeoutMs,
  );

  const entry = result?.value?.[0];
  return {
    bundleId,
    status: entry?.confirmation_status ?? "unknown",
    slot: entry?.slot,
    err: entry?.err ?? null,
  };
}

// ── Internal types ──────────────────────────────────────────────────────────

interface BundleStatusEntry {
  bundle_id: string;
  confirmation_status: string;
  slot?: number;
  err?: unknown;
}

interface BundleStatusResponse {
  context: { slot: number };
  value: BundleStatusEntry[];
}

export interface BundleStatusResult {
  bundleId: string;
  status: string;
  slot?: number;
  err: unknown;
}

// ── JSON-RPC transport ──────────────────────────────────────────────────────

async function rpcCall<T>(
  endpoint: string,
  request: JsonRpcRequest,
  authToken?: string,
  timeoutMs = 10_000,
): Promise<T> {
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
  };
  if (authToken) {
    headers["Authorization"] = `Bearer ${authToken}`;
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  let res: Response;
  try {
    res = await fetch(endpoint, {
      method: "POST",
      headers,
      body: JSON.stringify(request),
      signal: controller.signal,
    });
  } catch (err: unknown) {
    clearTimeout(timer);
    const msg =
      err instanceof Error && err.name === "AbortError"
        ? `Request to ${endpoint} timed out after ${timeoutMs} ms`
        : `Network error reaching ${endpoint}`;
    throw new PrivateSubmissionError(msg, undefined, err);
  } finally {
    clearTimeout(timer);
  }

  if (!res.ok) {
    const body = await res.text().catch(() => "(unreadable body)");
    throw new PrivateSubmissionError(
      `BAM endpoint returned HTTP ${res.status}: ${body}`,
      res.status,
    );
  }

  const json = (await res.json()) as JsonRpcResponse<T>;

  if (json.error) {
    throw new PrivateSubmissionError(
      `BAM RPC error ${json.error.code}: ${json.error.message}`,
      undefined,
      json.error,
    );
  }

  return json.result as T;
}
