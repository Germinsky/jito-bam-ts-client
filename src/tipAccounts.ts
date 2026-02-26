// ─────────────────────────────────────────────────────────────────────────────
// Jito BAM — Tip-account fetching
//
// Provides two strategies:
//   1. Fetch live tip accounts from the BAM /api/v1/bundles/tip_accounts
//      endpoint (preferred — accounts can rotate).
//   2. Fall back to the hardcoded well-known set.
// ─────────────────────────────────────────────────────────────────────────────
import { PublicKey } from "@solana/web3.js";
import { JITO_TIP_ACCOUNTS } from "./config";
import { TipFetchError } from "./errors";

/**
 * Fetch the current Jito tip accounts from a BAM block-engine endpoint.
 *
 * @param bamEndpoint  Base URL of the block-engine, e.g.
 *                     `https://amsterdam.mainnet.block-engine.jito.wtf`
 * @param timeoutMs    Request timeout (default 5 000 ms).
 * @returns            Array of tip-account {@link PublicKey}s.
 */
export async function fetchTipAccounts(
  bamEndpoint: string,
  timeoutMs = 5_000,
): Promise<PublicKey[]> {
  // BAM 2026 exposes a JSON-RPC method *and* a REST helper.
  // We try the REST path first, then JSON-RPC.

  const urls = [
    `${bamEndpoint}/api/v1/bundles/tip_accounts`,
    `${bamEndpoint}/api/v2/tip-accounts`,
  ];

  let lastError: unknown;

  for (const url of urls) {
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeoutMs);

      const res = await fetch(url, {
        method: "GET",
        headers: { Accept: "application/json" },
        signal: controller.signal,
      });
      clearTimeout(timer);

      if (!res.ok) {
        lastError = new TipFetchError(
          `HTTP ${res.status} from ${url}: ${await res.text()}`,
        );
        continue;
      }

      const body: unknown = await res.json();
      const accounts = parseTipAccountResponse(body);

      if (accounts.length > 0) {
        return accounts;
      }
    } catch (err) {
      lastError = err;
    }
  }

  // If the live fetch fails completely, fall back to the known set.
  console.warn(
    "[jito-bam] Failed to fetch live tip accounts, falling back to hardcoded set.",
    lastError,
  );
  return [...JITO_TIP_ACCOUNTS];
}

/**
 * Pick a random tip account from the provided set.
 */
export function pickRandomTipAccount(accounts: PublicKey[]): PublicKey {
  if (accounts.length === 0) {
    throw new TipFetchError("Tip account list is empty");
  }
  return accounts[Math.floor(Math.random() * accounts.length)];
}

// ── Internal helpers ────────────────────────────────────────────────────────

function parseTipAccountResponse(body: unknown): PublicKey[] {
  // The response can be:
  //   • string[]  (array of base-58 pubkeys)
  //   • { accounts: string[] }
  //   • { result: string[] }    (JSON-RPC wrapper)
  //   • { tip_accounts: string[] }

  let raw: string[] | undefined;

  if (Array.isArray(body)) {
    raw = body as string[];
  } else if (typeof body === "object" && body !== null) {
    const obj = body as Record<string, unknown>;
    raw =
      (obj.accounts as string[] | undefined) ??
      (obj.result as string[] | undefined) ??
      (obj.tip_accounts as string[] | undefined);
  }

  if (!raw || !Array.isArray(raw)) {
    return [];
  }

  return raw.map((s) => {
    try {
      return new PublicKey(s);
    } catch {
      throw new TipFetchError(`Invalid pubkey in tip-account response: ${s}`);
    }
  });
}
