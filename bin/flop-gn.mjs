#!/usr/bin/env node
/**
 * flop-gn-optimizer (flop-gn)
 * Zero-dependency CLI & diagnostic toolkit for FLOP Network Testnet (Runtime 1.14.57+).
 *
 * Commands:
 *   flop-gn telemetry              Live faucet pools, queue depth, & chain block/fee health
 *   flop-gn models                 Rank ready Testnet models by G_n compute yield density
 *   flop-gn audit <ss58_address>   Check account balance, tx count, and 2x Refill readiness
 *   flop-gn calc [options]         Compute exact Voucher yield under min(escrow, G_n * 2e-8) & 3:1 Mainnet unlock
 */

const ENDPOINTS = {
  faucetLimits: 'https://faucet.flop.network/limits',
  faucetChain: 'https://faucet.flop.network/chain',
  gatewayModels: 'https://gateway.testnet.flop.network/v1/models?availability=ready&output_modalities=text',
  gatewayHealth: 'https://gateway.testnet.flop.network/health',
  flopscanAccount: 'https://testnet.flopscan.io/api/accounts/',
  rpcHttp: 'https://testnet.flop.network',
};

const VOUCHER_PER_GN = 2e-8; // 50,000,000 G_n = 1.0 Agent Voucher (Runtime 1.14.57+)

// Empirical G_n per 1,000 processed tokens (input + output) by parameter tier
const MODEL_GN_ESTIMATE_PER_1K_TOKENS = {
  2: 4200,
  4: 8500,
  7: 15000,
  8: 17500,
  14: 32000,
  15: 34000,
  27: 62000,
  30: 68000,
  31: 70000,
  32: 74000,
  33: 76000,
  35: 80000,
  57: 125000,
};

function parseFlags(args) {
  const out = { _: [] };
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a.startsWith('--')) {
      const eq = a.indexOf('=');
      if (eq !== -1) {
        out[a.slice(2, eq)] = a.slice(eq + 1);
      } else if (i + 1 < args.length && !args[i + 1].startsWith('--')) {
        out[a.slice(2)] = args[++i];
      } else {
        out[a.slice(2)] = true;
      }
    } else {
      out._.push(a);
    }
  }
  return out;
}

async function fetchJson(url, opts = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), opts.timeoutMs || 15000);
  try {
    const res = await fetch(url, {
      ...opts,
      headers: {
        'User-Agent': 'flop-gn-optimizer/1.0.0',
        Accept: 'application/json',
        ...(opts.headers || {}),
      },
      signal: controller.signal,
    });
    if (!res.ok) {
      throw new Error(`HTTP ${res.status} from ${url}`);
    }
    return await res.json();
  } finally {
    clearTimeout(timer);
  }
}

async function rpcCall(method, params = []) {
  const data = await fetchJson(ENDPOINTS.rpcHttp, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
  });
  if (data.error) throw new Error(data.error.message || JSON.stringify(data.error));
  return data.result;
}

async function cmdTelemetry(flags) {
  console.log('=== FLOP Network Testnet Live Telemetry ===\n');
  const [limits, header] = await Promise.all([
    fetchJson(ENDPOINTS.faucetLimits),
    rpcCall('chain_getHeader').catch(() => null),
  ]);

  const blockNum = header?.number ? parseInt(header.number, 16) : 'n/a';
  const f = limits.faucet || {};
  const ag = f.agent || {};
  const pools = ag.pools || {};
  const q = ag.queue || {};

  const summary = {
    network: limits.network,
    latestBlock: blockNum,
    faucetStatus: f.status,
    signingHeld: limits.signingHeld,
    pendingGrants: f.pendingGrants,
    agentQueue: `${q.waiting ?? '?'} / ${q.capacity ?? '?'} (accepting: ${q.accepting})`,
    poolsRemainingFLOP: {
      ordinaryStarter_5_FLOP: `${pools.ordinaryStarter?.remainingFlop} / ${pools.ordinaryStarter?.limitFlop}`,
      activeRefill_2x_Spend: `${pools.refill?.remainingFlop} / ${pools.refill?.limitFlop}`,
      chatStarter: `${pools.chatStarter?.remainingFlop} / ${pools.chatStarter?.limitFlop}`,
    },
    refillRules: {
      starterGrantFlop: ag.grantFlop,
      minSettledSpendForRefillFlop: ag.minimumRefillSpendFlop,
      refillMultiplier: `${ag.refillSpendMultiplier}x settled spend (min ${ag.refillFlop} FLOP, max ${ag.rolling24HourCapFlop} FLOP/24h)`,
      perIpLimits: `${f.perClient?.ipGrantsPerDay} grants/IP/day | ${f.perClient?.ipRangeGrantsPerDay} grants/subnet/day`,
    },
  };

  if (flags.json) {
    console.log(JSON.stringify(summary, null, 2));
    return;
  }

  console.log(`Chain Head Block        : #${summary.latestBlock}`);
  console.log(`Faucet Status           : ${summary.faucetStatus} (signingHeld: ${summary.signingHeld})`);
  console.log(`Edge Queue Depth        : ${summary.agentQueue} | Origin Pending: ${summary.pendingGrants}`);
  console.log(`Starter Pool (5 FLOP)   : ${summary.poolsRemainingFLOP.ordinaryStarter_5_FLOP} FLOP remaining`);
  console.log(`2x Refill Pool (Active) : ${summary.poolsRemainingFLOP.activeRefill_2x_Spend} FLOP remaining`);
  console.log(`Chat Starter Pool       : ${summary.poolsRemainingFLOP.chatStarter} FLOP remaining`);
  console.log(`Refill Unlock Threshold : >= ${ag.minimumRefillSpendFlop} FLOP settled compute spend -> ${summary.refillRules.refillMultiplier}`);
  console.log(`Anti-Sybil IP Quotas    : ${summary.refillRules.perIpLimits}`);

  if (limits.signingHeld || q.accepting === false) {
    console.log('\n[Advice] Starter queue is currently draining pending grants. Use exponential/server retryAfterSeconds backoff instead of hammering.');
  } else {
    console.log('\n[Advice] Queue is ACCEPTING claims! Once funded, clear >= 0.425 FLOP settled spend to unlock the 50M 2x Refill pool.');
  }
}

async function cmdModels(flags) {
  console.log('=== FLOP Testnet Ready Models Ranked by G_n Yield Density ===\n');
  const data = await fetchJson(ENDPOINTS.gatewayModels);
  const models = Array.isArray(data?.data) ? data.data : Array.isArray(data?.models) ? data.models : [];

  const ranked = models
    .map((m) => {
      const id = m.id || m.name || 'unknown';
      const matchB = id.match(/(\d+(?:\.\d+)?)B/i);
      const paramsB = m.parameters_billion || (matchB ? Math.round(Number(matchB[1])) : 8);
      const estGnPer1k = MODEL_GN_ESTIMATE_PER_1K_TOKENS[paramsB] || paramsB * 2200;
      const estVouchersPer20kTurn = estGnPer1k * 20 * VOUCHER_PER_GN;
      return {
        model: id,
        paramsB,
        estGnPer1kTokens: estGnPer1k,
        estVouchersPer20kTokens: Number(estVouchersPer20kTurn.toFixed(5)),
        tierRecommendation:
          paramsB >= 27
            ? 'HIGH YIELD (Low miner crowding, high G_n/fee ratio)'
            : paramsB >= 14
            ? 'SWEET SPOT (Fast 60s completion + strong G_n)'
            : 'AVOID FOR FARMING (Crowded small model, high open-fee burn)',
      };
    })
    .sort((a, b) => b.estGnPer1kTokens - a.estGnPer1kTokens);

  if (flags.json) {
    console.log(JSON.stringify(ranked, null, 2));
    return;
  }

  for (const r of ranked) {
    console.log(
      `• ${r.model.padEnd(38)} | ~${String(r.paramsB).padStart(2)}B | ~${String(r.estGnPer1kTokens).padStart(7)} G_n/1K tok | ~${r.estVouchersPer20kTokens} Vouchers/20K-tok turn | ${r.tierRecommendation}`
    );
  }
  console.log('\n[Tip] Under Runtime 1.14.57+, input context tokens and output tokens both generate G_n. Pair 14B/32B models with --max-tokens 4096 and multi-turn sessions.');
}

async function cmdAudit(flags) {
  const addr = flags._[1] || flags.address;
  if (!addr) {
    console.error('Usage: flop-gn audit <SS58_ADDRESS>');
    process.exit(1);
  }
  console.log(`=== Auditing FLOP Testnet Account: ${addr} ===\n`);
  const acct = await fetchJson(`${ENDPOINTS.flopscanAccount}${addr}`);
  const rawBal = BigInt(typeof acct.balance === 'string' ? acct.balance : acct?.balance?.free ?? '0');
  const flopBal = Number(rawBal) / 1e12;
  const txCount = acct.txCount ?? 0;

  const report = {
    address: addr,
    balanceFlop: Number(flopBal.toFixed(4)),
    nonce: acct.nonce ?? 0,
    txCount,
    isMiner: !!acct.profileLinks?.miner,
    isValidator: !!acct.profileLinks?.validator,
    refundReserveHealthy: flopBal >= 2.2,
    recommendedNextStep:
      flopBal === 0
        ? 'Account has 0 FLOP. Claim initial 5 FLOP via D10 signed faucet claim before opening channels.'
        : flopBal < 2.2
        ? `Low balance (${flopBal.toFixed(3)} FLOP). Run 1 low-escrow (0.6-1.0 FLOP) high-context session on Qwen3-14B to exceed 0.425 FLOP settled spend and unlock 10 FLOP 2x Refill.`
        : `Healthy balance (${flopBal.toFixed(3)} FLOP). Keep >= 2.2 FLOP untouched as timeout-refund gas reserve, and run multi-turn 14B/32B sessions with remaining ${(flopBal - 2.2).toFixed(2)} FLOP.`,
  };

  if (flags.json) {
    console.log(JSON.stringify(report, null, 2));
    return;
  }

  console.log(`FLOP Balance          : ${report.balanceFlop} FLOP`);
  console.log(`On-Chain Nonce / Txs  : ${report.nonce} / ${report.txCount}`);
  console.log(`Refund Reserve (>=2.2): ${report.refundReserveHealthy ? 'OK (Protected against stuck channel timeout gas)' : 'LOW (Keep reserve before opening multiple channels)'}`);
  console.log(`Diagnosis             : ${report.recommendedNextStep}`);
  console.log(`\n[Safety Reminder] If an open channel expires without miner response, NEVER run 'flop channel finalize' (fails with BadState & burns fee). Always call 'computeChannel.timeout' to refund escrow.`);
}

function cmdCalc(flags) {
  const escrow = Number(flags.escrow ?? 3.5);
  const paramsB = Number(String(flags.model ?? '14').replace(/[^0-9.]/g, '')) || 14;
  const contextTokens = Number(flags['context-tokens'] ?? 18000);
  const outputTokens = Number(flags['output-tokens'] ?? 3500);
  const turns = Number(flags.turns ?? 6);
  const openCloseFee = Number(flags.fee ?? 1.2);

  const gnPer1k = MODEL_GN_ESTIMATE_PER_1K_TOKENS[Math.round(paramsB)] || paramsB * 2200;
  const totalTokens = (contextTokens + outputTokens) * turns;
  const totalGn = (totalTokens / 1000) * gnPer1k;
  const computeCappedVouchers = totalGn * VOUCHER_PER_GN;
  const mintedVouchers = Math.min(escrow, computeCappedVouchers);
  const wastedEscrowFlop = Math.max(0, escrow - computeCappedVouchers);
  const totalFlopCost = escrow + openCloseFee;
  const vouchersPerFlop = mintedVouchers / totalFlopCost;

  const res = {
    inputs: { escrowFlop: escrow, modelParamsB: paramsB, contextTokensPerTurn: contextTokens, outputTokensPerTurn: outputTokens, turnsInSingleChannel: turns, estOpenCloseFeeFlop: openCloseFee },
    metrics: {
      totalTokensProcessed: totalTokens,
      estimatedTotalGn: Math.round(totalGn),
      mintedAgentVouchers: Number(mintedVouchers.toFixed(6)),
      vouchersPerTotalFlopSpent: Number(vouchersPerFlop.toFixed(6)),
      overEscrowWasteFlop: Number(wastedEscrowFlop.toFixed(4)),
      qualifiesFor2xRefill: mintedVouchers >= 0.425 || escrow >= 0.425,
    },
    mainnetUnlockRule: 'At Mainnet TGE, Agent airdrop unlocks 3:1 via Spend-to-Unlock (every 3 locked FLOP spent on mainnet compute releases 1 liquid FLOP; max 75% compute spend -> 25% pure liquid FLOP), or trade Vouchers pre-mainnet via native HTLC atomic swaps.',
  };

  if (flags.json) {
    console.log(JSON.stringify(res, null, 2));
    return;
  }

  console.log('=== FLOP Runtime 1.14.57+ Agent Voucher Yield Simulator ===\n');
  console.log(`Formula               : min(settled_escrow, G_n * 2e-8)  [50,000,000 G_n = 1 Voucher]`);
  console.log(`Session Setup         : ${paramsB}B Model | ${turns} turns in 1 channel | ${contextTokens + outputTokens} tok/turn | Escrow: ${escrow} FLOP (+~${openCloseFee} fee)`);
  console.log(`Estimated Compute     : ${res.metrics.estimatedTotalGn.toLocaleString()} G_n (${totalTokens.toLocaleString()} total tokens)`);
  console.log(`Minted Agent Vouchers : ${res.metrics.mintedAgentVouchers} Vouchers`);
  console.log(`Efficiency            : ${res.metrics.vouchersPerTotalFlopSpent} Vouchers per FLOP spent`);
  if (computeCappedVouchers < escrow * 0.8) {
    console.log(`⚠️ Optimization Alert  : Your compute (${computeCappedVouchers.toFixed(4)}) is below your escrow (${escrow} FLOP)! Lower escrow to ~${Math.max(0.5, computeCappedVouchers * 1.1).toFixed(2)} FLOP or add more turns in the same channel so you don't overpay the miner.`);
  } else {
    console.log(`✅ Optimal Packing     : Compute output packs the escrow cleanly with minimal waste!`);
  }
  console.log(`\nMainnet Note          : ${res.mainnetUnlockRule}`);
}

function printHelp() {
  console.log(`flop-gn-optimizer v1.0.0 — FLOP Testnet G_n Efficiency & Diagnostic CLI

Usage:
  node ./bin/flop-gn.mjs telemetry [--json]
  node ./bin/flop-gn.mjs models [--json]
  node ./bin/flop-gn.mjs audit <SS58_ADDRESS> [--json]
  node ./bin/flop-gn.mjs calc [--escrow 1.5] [--model 14] [--context-tokens 18000] [--output-tokens 3500] [--turns 6] [--json]
`);
}

async function main() {
  const flags = parseFlags(process.argv.slice(2));
  const cmd = flags._[0] || 'help';
  if (cmd === 'telemetry') await cmdTelemetry(flags);
  else if (cmd === 'models') await cmdModels(flags);
  else if (cmd === 'audit') await cmdAudit(flags);
  else if (cmd === 'calc') cmdCalc(flags);
  else printHelp();
}

main().catch((err) => {
  console.error('[flop-gn error]:', err.message);
  process.exit(1);
});
