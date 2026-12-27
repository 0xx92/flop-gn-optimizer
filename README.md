# flop-gn-optimizer

Read-only diagnostics for the FLOP Testnet. Inspect a public account, current faucet limits and the gateway model list, or estimate a session locally. Requires Node.js 20 or later. No package installation, wallet connection or signing is required.

**Balance correction** — Earlier versions of `audit` used 12 decimals for a network with 18. This overstated balances by a factor of one million. For example, `5000000000000000000` base units equal **5 FLOP**. Discard cached reports made with the old conversion. Recheck the account before relying on any earlier budget estimate.

**余额更正**　旧版把 5 FLOP 显示为 500 万 FLOP。请更新后重新查询。该工具只读，不会领取测试币、锁定资金或申请退款。查询失败时，余额未知和余额为零代表不同情况。

## Quick start

```sh
git clone https://github.com/0xx92/flop-gn-optimizer.git
cd flop-gn-optimizer
node ./bin/flop-gn.mjs telemetry
node ./bin/flop-gn.mjs models
node ./bin/flop-gn.mjs audit "PUBLIC_SS58_ADDRESS" --json
node ./bin/flop-gn.mjs calc --escrow 1.5 --settled 0.5 --model 32 --context-tokens 2000 --output-tokens 300 --turns 2
node --test
```

Replace `PUBLIC_SS58_ADDRESS` with a public account address. The lookup sends the address to [FLOPScan](https://testnet.flopscan.io/). Never supply a private key, recovery phrase or wallet file. Append `--json` to any of the four commands for machine-readable output.

## Reading the results

| Command | What the result tells you |
| --- | --- |
| `audit` | Account balance and activity reported by FLOPScan. Use `balanceFlopExact` for the decimal string. Missing or stale balances are unknown. Check for `null` before doing arithmetic with a JSON result. |
| `telemetry` | Public [faucet limits](https://faucet.flop.network/limits), queue conditions and the latest block when available. Acceptance into a queue does not confirm payment. |
| `models` | A list of ready text models reported by the gateway. Parameter counts and work estimates are approximate. A listing alone does not verify a miner's offer or availability for a direct session. |
| `calc` | An offline estimate based on model size, tokens per turn and a hypothetical settlement. Provide `--settled` when known. Otherwise the calculation assumes full settlement. |

### Fees and settlement

The 2.2 FLOP reserve indicator is a local warning threshold. Fees change with congestion. Get a fresh quote for the open, the escrow and a possible refund before deciding whether a session fits the wallet balance. This tool cannot establish that a particular refund will succeed.

For a direct session, follow the [official offer and fee checks](https://docs.flop.network/docs/send-to-specific-miner). The [faucet](https://faucet.flop.network/) counts eligible payments finalized to independent miners since the last grant. Opening fees, locked escrow and refunds do not count. The account balance alone cannot establish eligibility.

The calculator models a voucher ceiling using `min(settled FLOP, estimated G_n × 2e-8)`. The estimate depends on assumptions about work per token and settlement. The legacy field `overEscrowWasteFlop` measures escrow above the modeled work cap. Actual loss cannot be inferred from it. The calculator returns `null` for `qualifiesFor2xRefill` because it has no payment history. Verify the actual settlement and voucher record separately. [Allocation terms](https://flop.finance/airdrop/) remain provisional.

## License

MIT
