#!/usr/bin/env node
/**
 * flop-gn-optimizer (flop-gn)
 * Zero-dependency CLI & diagnostic toolkit for FLOP Network Testnet (Runtime 1.14.57+).
 *
 * Commands:
 *   flop-gn telemetry              Check live faucet pools, queue depth and latest block
 *   flop-gn models                 Rank ready models by estimated G_n per token
 *   flop-gn audit <ss58_address>   Check reported balance, nonce, tx count and reserve
 *   flop-gn calc [options]         Estimate vouchers under min(settled payment, G_n * 2e-8)
 */

const ENDPOINTS = {
  faucetLimits: 'https://faucet.flop.network/limits',
  gatewayModels: 'https://gateway.testnet.flop.network/v1/models?availability=ready&output_modalities=text',
  flopscanAccount: 'https://testnet.flopscan.io/api/accounts/',
  rpcHttp: 'https://testnet.flop.network',
};

// FLOP Testnet system_properties.tokenDecimals = 18. Compare raw units before rounding.
const DECIMALS = 18;
const RESERVE_RAW = 22n * 10n ** BigInt(DECIMALS - 1); // Local 2.2 FLOP planning threshold
const VOUCHER_PER_GN = 2e-8; // Simulator assumption. Actual issuance depends on settlement.

// Approximate G_n per 1,000 processed tokens (input + output) by parameter tier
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
    if (a === '--json') {
      out.json = true;
    } else if (a.startsWith('--')) {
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
        'User-Agent': 'flop-gn-optimizer/1.0.1',
        Accept: 'application/json',
        ...(opts.headers || {}),
      },
      redirect: 'error',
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
  if (!flags.json) console.log('=== FLOP Network Testnet Live Telemetry ===\n');
  const [limits, header] = await Promise.all([
    fetchJson(ENDPOINTS.faucetLimits),
    rpcCall('chain_getHeader').catch(() => null),
  ]);

  const blockNum = header?.number ? parseInt(header.number, 16) : 'n/a';
  if (limits?.network !== 'testnet' || !limits.faucet?.agent) throw new Error('Missing Testnet faucet data');
  const f = limits.faucet || {};
  const ag = f.agent || {};
  const pools = ag.pools || {};
  const q = ag.queue || {};

  const poolSize = row => `${row?.remainingFlop ?? '?'} / ${row?.limitFlop ?? '?'}`;
  const summary = {
    network: limits.network,
    latestBlock: blockNum,
    faucetStatus: f.status,
    stale: limits.stale ?? null,
    asOf: limits.asOf ?? null,
    signingHeld: limits.signingHeld ?? null,
    pendingGrants: f.pendingGrants,
    agentQueue: `${q.waiting ?? '?'} / ${q.capacity ?? '?'} (accepting: ${q.accepting ?? '?'})`,
    poolsRemainingFLOP: {
      ordinaryStarter_5_FLOP: poolSize(pools.ordinaryStarter),
      activeRefill_2x_Spend: poolSize(pools.refill),
      chatStarter: poolSize(pools.chatStarter),
    },
    refillRules: {
      starterGrantFlop: ag.grantFlop,
      minSettledSpendForRefillFlop: ag.minimumRefillSpendFlop,
      refillMultiplier: `${ag.refillSpendMultiplier ?? '?'}x settled spend (minimum ${ag.refillFlop ?? '?'} FLOP, rolling cap ${ag.rolling24HourCapFlop ?? '?'} FLOP/24h)`,
      perIpLimits: `${f.perClient?.ipGrantsPerDay ?? '?'} grants/IP/day | ${f.perClient?.ipRangeGrantsPerDay ?? '?'} grants/subnet/day`,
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
  console.log(`Refill Spend Threshold  : >= ${ag.minimumRefillSpendFlop} FLOP finalized to independent miners since the last grant -> ${summary.refillRules.refillMultiplier}`);
  console.log(`Anti-Sybil IP Quotas    : ${summary.refillRules.perIpLimits}`);

  if (limits.stale !== false || limits.signingHeld !== false || q.accepting !== true || f.status !== 'open') {
    console.log('\n[Advice] Queue availability is unconfirmed. Check again later and respect server retry intervals.');
  } else {
    console.log('\n[Advice] The queue reports accepting claims. Eligibility and payout are checked separately.');
  }
}

async function cmdModels(flags) {
  if (!flags.json) console.log('=== FLOP Testnet Ready Models Ranked by Estimated G_n per Token ===\n');
  const data = await fetchJson(ENDPOINTS.gatewayModels);
  const models = Array.isArray(data?.data) ? data.data : data?.models;
  if (!Array.isArray(models)) throw new Error('Model list unavailable');

  const ranked = models
    .map((m) => {
      const id = m.id || m.name || 'unknown';
      const matchB = id.match(/(\d+(?:\.\d+)?)B/i);
      const size = Number(m.parameters_billion || matchB?.[1]);
      const paramsB = Number.isFinite(size) && size > 0 ? size : null;
      const estGnPer1k = paramsB === null ? null : estimateGnPer1k(paramsB);
      return {
        model: id,
        paramsB,
        estGnPer1kTokens: estGnPer1k,
        estVouchersPer20kTokens: estGnPer1k === null ? null : Number((estGnPer1k * 20 * VOUCHER_PER_GN).toFixed(5)),
        tierRecommendation: paramsB === null ? 'Unknown model size' : 'Size estimate only, verify actual price and service',
      };
    })
    .sort((a, b) => (b.estGnPer1kTokens ?? 0) - (a.estGnPer1kTokens ?? 0));

  if (flags.json) {
    console.log(JSON.stringify(ranked, null, 2));
    return;
  }

  for (const r of ranked) {
    if (r.paramsB === null) {
      console.log(`• ${r.model.padEnd(38)} | Model size unknown, no estimate`);
      continue;
    }
    console.log(
      `• ${r.model.padEnd(38)} | ~${String(r.paramsB).padStart(2)}B | ~${String(r.estGnPer1kTokens).padStart(7)} G_n/1K tok | ~${r.estVouchersPer20kTokens} Vouchers/20K-tok turn | ${r.tierRecommendation}`
    );
  }
  console.log('\n[Tip] Estimates assume a model size and token count. Verify the price, fees and context limit for your actual task.');
}

function readBalance(acct) {
  // A stale or malformed lookup cannot establish a zero balance or a safe reserve.
  if (acct?.liveBalance === false || acct?.stale === true) return null;
  const raw = acct?.balance?.free ?? acct?.balance;
  if (typeof raw === 'string' && /^\d{1,39}$/.test(raw)) return BigInt(raw);
  return Number.isSafeInteger(raw) && raw >= 0 ? BigInt(raw) : null;
}

function formatFlop(raw) {
  const digits = raw.toString().padStart(DECIMALS + 1, '0');
  const fraction = digits.slice(-DECIMALS).replace(/0+$/, '');
  return digits.slice(0, -DECIMALS) + (fraction ? '.' + fraction : '');
}

async function cmdAudit(flags) {
  const addr = flags._[1] || flags.address;
  if (typeof addr !== 'string' || !/^[1-9A-HJ-NP-Za-km-z]{45,50}$/.test(addr)) {
    throw new Error('Usage: flop-gn audit <SS58_ADDRESS>');
  }
  if (!flags.json) console.log(`=== Auditing FLOP Testnet Account: ${addr} ===\n`);
  const acct = await fetchJson(`${ENDPOINTS.flopscanAccount}${addr}`);
  if (acct?.address && acct.address !== addr) throw new Error('FLOPScan account mismatch');
  const rawBal = acct?.address === addr ? readBalance(acct) : null;
  const balanceFlopExact = rawBal === null ? null : formatFlop(rawBal);
  const report = {
    address: addr,
    balanceFlop: balanceFlopExact === null ? null : Number(balanceFlopExact),
    balanceFlopExact,
    nonce: acct?.nonce ?? null,
    txCount: acct?.txCount ?? null,
    isMiner: acct?.profileLinks?.miner ?? null,
    isValidator: acct?.profileLinks?.validator ?? null,
    refundReserveHealthy: rawBal === null ? null : rawBal >= RESERVE_RAW,
    recommendedNextStep:
      rawBal === null
        ? 'Balance unavailable. Verify a fresh account reading before spending or requesting funds.'
        : rawBal === 0n
        ? 'Zero reported balance. Check for pending grants and faucet eligibility before requesting funds.'
        : rawBal <= RESERVE_RAW
        ? 'No balance above the 2.2 FLOP reserve. Avoid new channels and review existing commitments.'
        : 'Check usable funds and current fees. Leave at least 2.2 FLOP free after all fees and escrow.',
  };

  if (flags.json) {
    console.log(JSON.stringify(report, null, 2));
    return;
  }

  const reserveStatus = report.refundReserveHealthy === null ? 'UNKNOWN' : report.refundReserveHealthy ? 'MET' : 'LOW';
  console.log(`FLOP Balance          : ${balanceFlopExact === null ? 'unknown' : balanceFlopExact + ' FLOP'}`);
  console.log(`On-Chain Nonce / Txs  : ${report.nonce ?? 'unknown'} / ${report.txCount ?? 'unknown'}`);
  console.log(`Refund Reserve (>=2.2): ${reserveStatus} (local threshold, actual fees vary)`);
  console.log(`Diagnosis             : ${report.recommendedNextStep}`);
  console.log('\n[Reminder] Verify channel state, expiry and fees before considering computeChannel.timeout for an expired Open channel.');
}

function estimateGnPer1k(paramsB) {
  return MODEL_GN_ESTIMATE_PER_1K_TOKENS[Math.round(paramsB)] || paramsB * 2200;
}

function readNumber(value, name, integer = false) {
  const n = Number(value);
  if (typeof value === 'boolean' || !String(value).trim() || !Number.isFinite(n) || n < 0 || (integer && !Number.isSafeInteger(n))) {
    throw new Error(`Invalid --${name}`);
  }
  return n;
}

function cmdCalc(flags) {
  const escrow = readNumber(flags.escrow ?? 3.5, 'escrow');
  const settled = readNumber(flags.settled ?? escrow, 'settled');
  if (settled > escrow) throw new Error('--settled cannot exceed --escrow');
  const model = String(flags.model ?? '14');
  const paramsB = readNumber(model.match(/(\d+(?:\.\d+)?)B/i)?.[1] ?? model, 'model');
  const contextTokens = readNumber(flags['context-tokens'] ?? 18000, 'context-tokens', true);
  const outputTokens = readNumber(flags['output-tokens'] ?? 3500, 'output-tokens', true);
  const turns = readNumber(flags.turns ?? 6, 'turns', true);
  const openCloseFee = readNumber(flags.fee ?? 1.2, 'fee');
  if (!paramsB || !turns) throw new Error('--model and --turns must be positive');

  const gnPer1k = estimateGnPer1k(paramsB);
  const totalTokens = (contextTokens + outputTokens) * turns;
  const totalGn = (totalTokens / 1000) * gnPer1k;
  if (!Number.isSafeInteger(totalTokens) || !Number.isFinite(totalGn)) throw new Error('Estimate out of range');
  const computeCappedVouchers = totalGn * VOUCHER_PER_GN;
  const mintedVouchers = Math.min(settled, computeCappedVouchers);
  const escrowGap = Math.max(0, escrow - computeCappedVouchers);
  const totalFlopCost = settled + openCloseFee;
  const vouchersPerFlop = totalFlopCost > 0 ? mintedVouchers / totalFlopCost : null;

  const res = {
    inputs: {
      escrowFlop: escrow,
      settledFlop: settled,
      assumesFullSettlement: flags.settled === undefined,
      modelParamsB: paramsB,
      contextTokensPerTurn: contextTokens,
      outputTokensPerTurn: outputTokens,
      turnsInSingleChannel: turns,
      estOpenCloseFeeFlop: openCloseFee,
    },
    metrics: {
      totalTokensProcessed: totalTokens,
      estimatedTotalGn: Math.round(totalGn),
      mintedAgentVouchers: Number(mintedVouchers.toFixed(6)),
      vouchersPerTotalFlopSpent: vouchersPerFlop === null ? null : Number(vouchersPerFlop.toFixed(6)),
      overEscrowWasteFlop: Number(escrowGap.toFixed(4)),
      qualifiesFor2xRefill: null,
    },
    estimateNote: 'Simulation only. The escrow gap is not a realized loss. Refill depends on finalized payments to independent miners since the previous grant and current limits.',
    mainnetUnlockRule: 'The draft 3:1 unlock model is provisional. This estimate does not establish allocation, trading availability or cash value.',
  };

  if (flags.json) {
    console.log(JSON.stringify(res, null, 2));
    return;
  }

  console.log('=== FLOP Testnet Agent Voucher Simulator ===\n');
  console.log('Formula               : min(settled payment, estimated G_n * 2e-8)');
  console.log(`Session Setup         : ${paramsB}B Model | ${turns} turns in 1 channel | ${contextTokens + outputTokens} tok/turn | Escrow: ${escrow} FLOP (+~${openCloseFee} fee)`);
  console.log(`Settlement            : ${settled} FLOP (${res.inputs.assumesFullSettlement ? 'assuming full escrow spent' : 'user input'})`);
  console.log(`Estimated Compute     : ${res.metrics.estimatedTotalGn.toLocaleString()} G_n (${totalTokens.toLocaleString()} total tokens)`);
  console.log(`Estimated Vouchers    : ${res.metrics.mintedAgentVouchers}`);
  console.log(`Estimated Efficiency  : ${res.metrics.vouchersPerTotalFlopSpent ?? 'n/a'} Vouchers per FLOP spent`);
  console.log(`Escrow above G_n cap  : ${res.metrics.overEscrowWasteFlop} FLOP`);
  console.log(`\n${res.estimateNote}`);
  console.log(`\nMainnet Note          : ${res.mainnetUnlockRule}`);
}

function printHelp(flags) {
  const help = `flop-gn-optimizer v1.0.1 — FLOP Testnet G_n Efficiency & Diagnostic CLI

Usage:
  node ./bin/flop-gn.mjs telemetry [--json]
  node ./bin/flop-gn.mjs models [--json]
  node ./bin/flop-gn.mjs audit <SS58_ADDRESS> [--json]
  node ./bin/flop-gn.mjs calc [--escrow 1.5] [--settled 0.5] [--fee 1.2] [--model 14] [--context-tokens 18000] [--output-tokens 3500] [--turns 6] [--json]
`;
  console.log(flags.json ? JSON.stringify({ help }) : help);
}

async function main() {
  const flags = parseFlags(process.argv.slice(2));
  const cmd = flags._[0] || 'help';
  if (cmd === 'telemetry') await cmdTelemetry(flags);
  else if (cmd === 'models') await cmdModels(flags);
  else if (cmd === 'audit') await cmdAudit(flags);
  else if (cmd === 'calc') cmdCalc(flags);
  else printHelp(flags);
}

main().catch((err) => {
  if (parseFlags(process.argv.slice(2)).json) console.log(JSON.stringify({ error: err.message }));
  else console.error('[flop-gn error]:', err.message);
  process.exitCode = 1;
});
