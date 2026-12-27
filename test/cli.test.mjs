import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import test from 'node:test';

const cli = new URL('../bin/flop-gn.mjs', import.meta.url);
// Synthetic input for the offline stub. No live address or network is used.
const address = '5'.repeat(48);

function run(args, fixture, { json = true, code = 0 } = {}) {
  const argv = json ? [...args, '--json'] : args;
  const loader = `
    globalThis.fetch = async (url, options) => {
      if (options.method === 'POST') {
        if (url !== 'https://testnet.flop.network' || JSON.parse(options.body).method !== 'chain_getHeader') {
          throw new Error('Unexpected RPC call');
        }
        return Response.json({ result: { number: '0xff' } });
      }
      if (options.method && options.method !== 'GET') throw new Error('Unexpected request');
      return Response.json(${JSON.stringify(fixture)});
    };
    await import(${JSON.stringify(cli.href)});
  `;
  const result = spawnSync(process.execPath, ['--input-type=module', '--eval', loader, '--', 'cli', ...argv], {
    encoding: 'utf8',
    timeout: 10000,
  });
  assert.equal(result.status, code, result.error?.message || result.stderr || result.stdout);
  return json ? JSON.parse(result.stdout) : result.stdout;
}

function audit(balance, fields = {}) {
  return run(['audit', address], { address, balance, ...fields });
}

test('FLOPScan base units use 18 decimals and a zero nonce is valid', () => {
  const account = audit('5000000000000000000', { liveBalance: true, nonce: 0, txCount: 0 });
  assert.equal(account.balanceFlop, 5);
  assert.equal(account.balanceFlopExact, '5');
  assert.equal(account.nonce, 0);
  assert.equal(account.txCount, 0);
  assert.equal(account.refundReserveHealthy, true);
});

test('a real zero is distinct from unknown fields', () => {
  const account = audit('0');
  assert.equal(account.balanceFlop, 0);
  assert.equal(account.refundReserveHealthy, false);
  assert.equal(account.nonce, null);
  assert.equal(account.txCount, null);
  assert.match(account.recommendedNextStep, /pending grants/);
});

test('missing, stale, invalid and unsafe numeric balances remain unknown', () => {
  const cases = [
    {}, { balance: null }, { balance: 'not a number' }, { balance: -1 },
    { balance: 5e18 }, { balance: '0', liveBalance: false }, { balance: '0', stale: true },
  ];
  for (const input of cases) {
    const report = run(['audit', address], { address, ...input });
    assert.equal(report.balanceFlop, null);
    assert.equal(report.balanceFlopExact, null);
    assert.equal(report.refundReserveHealthy, null);
    assert.match(report.recommendedNextStep, /unavailable/);
  }
});

test('a missing or mismatched account never yields a usable balance', () => {
  const input = { balance: '5000000000000000000', liveBalance: true };
  assert.equal(run(['audit', address], input).balanceFlopExact, null);
  const error = run(['audit', address], { ...input, address: '6'.repeat(48) }, { code: 1 });
  assert.match(error.error, /mismatch/);
});

test('low balances and an exact reserve leave no new channel budget', () => {
  const low = audit({ free: '500000000000000000' }, { nonce: 7, txCount: 8 });
  assert.equal(low.balanceFlop, 0.5);
  assert.equal(low.nonce, 7);
  assert.equal(low.txCount, 8);
  assert.equal(low.refundReserveHealthy, false);
  assert.match(low.recommendedNextStep, /Avoid new channels/);
  const near = audit('2199999999999999999');
  assert.equal(near.balanceFlopExact, '2.199999999999999999');
  assert.equal(near.refundReserveHealthy, false);
  const exact = audit('2200000000000000000');
  assert.equal(exact.refundReserveHealthy, true);
  assert.match(exact.recommendedNextStep, /Avoid new channels/);
});

test('telemetry JSON contains only the response and a parsed block height', () => {
  const result = run(['telemetry'], {
    network: 'testnet', stale: false, signingHeld: false,
    faucet: { status: 'open', pendingGrants: 0, agent: {
      minimumRefillSpendFlop: '0.425', queue: { waiting: 0, capacity: 15, accepting: true },
    } },
  });
  assert.equal(result.latestBlock, 255);
  assert.equal(result.pendingGrants, 0);
  assert.equal(result.refillRules.minSettledSpendForRefillFlop, '0.425');
});

test('unavailable feeds are distinct from valid data', () => {
  assert.match(run(['models'], {}, { code: 1 }).error, /unavailable/);
  assert.deepEqual(run(['models'], { data: [] }), []);
  const limits = { network: 'devnet', faucet: { agent: {} } };
  assert.match(run(['telemetry'], limits, { code: 1 }).error, /Testnet/);
});

test('models JSON ranks known sizes and leaves unknown sizes unset', () => {
  const rows = run(['models'], { data: [{ id: 'unspecified' }, { id: 'Qwen/Qwen3-32B-FP8' }] });
  assert.equal(rows[0].paramsB, 32);
  assert.equal(rows[1].estGnPer1kTokens, null);
});

test('calc caps estimates at settled payments and never certifies refill eligibility', () => {
  const base = ['calc', '--model', 'Qwen/Qwen3-32B-FP8', '--escrow', '5'];
  const estimate = run(base);
  assert.equal(estimate.inputs.assumesFullSettlement, true);
  assert.equal(estimate.metrics.mintedAgentVouchers, 0.19092);
  assert.equal(estimate.metrics.qualifiesFor2xRefill, null);
  const partial = run([...base, '--settled', '0.05', '--fee', '0.05']);
  assert.equal(partial.metrics.mintedAgentVouchers, 0.05);
  assert.equal(partial.metrics.vouchersPerTotalFlopSpent, 0.5);
  assert.equal(partial.metrics.qualifiesFor2xRefill, null);
  const zero = run([...base, '--settled', '0', '--fee', '0']);
  assert.equal(zero.metrics.mintedAgentVouchers, 0);
  assert.equal(zero.metrics.vouchersPerTotalFlopSpent, null);
});

test('bad inputs fail with machine-readable diagnostics', () => {
  for (const args of [['audit'], ['calc', '--turns', '-2'], ['calc', '--escrow', '1', '--settled', '2']]) {
    const error = run(args, {}, { code: 1 });
    assert.equal(typeof error.error, 'string');
  }
});

test('human-readable audit keeps unknown values distinct from zero', () => {
  const output = run(['audit', address], {}, { json: false });
  assert.match(output, /FLOP Balance\s+: unknown/);
  assert.match(output, /Refund Reserve.*UNKNOWN/);
});
