// ─────────────────────────────────────────────────────────────────────────────
// Example: Using the Jito BAM TypeScript Client
//
// Demonstrates the full flow:
//   1. Initialise client pointed at a BAM block-engine region
//   2. Fetch live tip accounts
//   3. Sample congestion → compute a dynamic tip
//   4. Build a versioned tx with the tip as the last instruction
//   5. Submit privately — bypasses the public mempool
// ─────────────────────────────────────────────────────────────────────────────
import {
  Keypair,
  PublicKey,
  SystemProgram,
  LAMPORTS_PER_SOL,
} from "@solana/web3.js";
import { JitoBamClient } from "./index";

async function main() {
  // ── 1. Create the client ────────────────────────────────────────────────
  const client = new JitoBamClient({
    region: "amsterdam",                      // BAM block-engine region
    rpcUrl: "https://api.mainnet-beta.solana.com",
    // authToken: process.env.JITO_AUTH_TOKEN, // uncomment if your endpoint requires auth
    tip: {
      baseLamports: 10_000,                   // ~0.00001 SOL at low congestion
      maxLamports: 100_000_000,               // cap at 0.1 SOL
      curveExponent: 1.5,                     // moderate ramp-up
    },
  });

  console.log(`BAM endpoint: ${client.endpoint}`);

  // ── 2. Fetch tip accounts ──────────────────────────────────────────────
  const tipAccounts = await client.getTipAccounts();
  console.log(
    `Fetched ${tipAccounts.length} tip accounts:`,
    tipAccounts.map((a) => a.toBase58()),
  );

  // ── 3. Sample congestion & compute dynamic tip ─────────────────────────
  const { tipLamports, metrics, score } = await client.computeDynamicTip();
  console.log(`Congestion score : ${(score * 100).toFixed(1)}%`);
  console.log(`Dynamic tip      : ${tipLamports} lamports (${tipLamports / LAMPORTS_PER_SOL} SOL)`);
  console.log(`Avg priority fee : ${metrics.avgPriorityFee} µ-lamports/CU`);
  console.log(`P75 priority fee : ${metrics.p75PriorityFee} µ-lamports/CU`);
  console.log(`Slot utilisation : ${(metrics.slotUtilisation * 100).toFixed(1)}%`);

  // ── 4. Build application instructions ──────────────────────────────────
  const payer = Keypair.generate(); // replace with your actual keypair
  const recipient = new PublicKey("11111111111111111111111111111112");

  const instructions = [
    SystemProgram.transfer({
      fromPubkey: payer.publicKey,
      toPubkey: recipient,
      lamports: 0.001 * LAMPORTS_PER_SOL,
    }),
  ];

  // ── 5. Build tipped transaction (tip auto-appended as last ix) ─────────
  const { transaction, tipLamports: actualTip, tipAccount } =
    await client.buildTippedTransaction(instructions, payer);

  console.log(`\nTransaction built:`);
  console.log(`  Tip account : ${tipAccount.toBase58()}`);
  console.log(`  Tip amount  : ${actualTip} lamports`);
  console.log(`  Signatures  : ${transaction.signatures.length}`);

  // ── 6. Submit privately via BAM ────────────────────────────────────────
  // Uncomment the following to actually send:
  //
  // const result = await client.buildAndSubmitPrivate(
  //   instructions,
  //   payer,
  //   [],
  //   { protectionLevel: "strict" },
  // );
  // console.log(`\nSubmission result:`);
  // console.log(`  Signature : ${result.signature}`);
  // console.log(`  Accepted  : ${result.accepted}`);
  // console.log(`  Tip       : ${result.tipLamports} lamports`);
  // console.log(`  Score     : ${(result.congestionScore * 100).toFixed(1)}%`);

  console.log("\n✓ Example complete (submission commented out — uncomment to send).");
}

main().catch(console.error);
