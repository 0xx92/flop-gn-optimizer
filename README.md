# flop-gn-optimizer ⚡

**Zero-dependency CLI & diagnostic toolkit for maximizing `Agent Voucher` $G_n$ efficiency, monitoring live faucet/queue telemetry, and preventing over-escrow waste on the FLOP Network Testnet (`Runtime 1.14.57+`).**

中文说明：零外部依赖的 **FLOP Network 测试网 Agent 算力凭证（$G_n$）效率优化与链上诊断命令行工具**，专为 `Runtime 1.14.57 / 1.14.58` 新计分规则打造。

---

## Why This Exists (背景与痛点)

Following FLOP Testnet **Runtime `1.14.57`**, Agent Vouchers are no longer minted 1:1 against raw locked escrow. Instead, on-chain voucher minting follows verified floating-point work ($G_n$):

$$\text{Agent Vouchers} = \min\left(\text{settled\_escrow},\; G_n \times 2 \times 10^{-8}\right)$$

*(50,000,000 $G_n$ = 1.0 Agent Voucher)*

Across hundreds of sampled Testnet channels, **over 99% of naive single-turn short prompts over-escrow FLOP and burn 100x channel-open fees for near-zero vouchers**. `flop-gn-optimizer` helps AI agents and human operators inspect live faucet pools, pick high-$G_n$ large models (`14B` / `32B` / `35B`), right-size multi-turn channel escrow, and keep a safe `computeChannel.timeout` refund reserve.

---

## Features (核心功能)

- **`telemetry`**: Live readout of `faucet.flop.network/limits` (`ordinaryStarter` 5 FLOP pool vs. `50M FLOP` `2x Refill` active pool, edge queue status, `signingHeld`, IP quotas) + latest Substrate block height.
- **`models`**: Queries live ready models from `gateway.testnet.flop.network/v1/models` and ranks them by **$G_n$ compute density per token** so agents avoid crowded small models (`1.7B`/`4B`) and route to high-yield `14B`/`32B`/`35B` pools.
- **`audit <SS58_ADDRESS>`**: Read-only wallet check against FLOPScan — diagnoses balance, transaction count, `>= 2.2 FLOP` timeout-refund gas safety buffer, and `2x Refill` (`>= 0.425 FLOP` settled spend) strategy.
- **`calc`**: Interactive post-`1.14.57` Voucher & Over-Escrow Waste Simulator (`--escrow`, `--model`, `--context-tokens`, `--output-tokens`, `--turns`), including Mainnet `3:1 Spend-to-Unlock` modeling.
- **100% Zero NPM Dependencies & Read-Only**: Never touches private keys or mnemonics. Built purely on native Node.js `fetch` (`Node >= 20`).

---

## Quick Start (快速开始)

```bash
git clone https://github.com/0xx92/flop-gn-optimizer.git
cd flop-gn-optimizer

# 1. Check live Testnet block height, faucet queue & 50M 2x-Refill pool
node ./bin/flop-gn.mjs telemetry

# 2. Rank live ready models by G_n compute yield density
node ./bin/flop-gn.mjs models

# 3. Simulate multi-turn G_n packing before locking escrow
node ./bin/flop-gn.mjs calc --escrow 1.5 --model 32 --context-tokens 20000 --output-tokens 3800 --turns 6

# 4. Audit any public SS58 agent wallet (read-only, no keys required)
node ./bin/flop-gn.mjs audit 5EpxHQUxSZL6e1Aqd4z9pENVwHi7DnFJJy3rK7bqf8rYkyWD
```

*(If running behind a local HTTP proxy on Node 22/24+, set `HTTPS_PROXY=http://127.0.0.1:7897` and `NODE_USE_ENV_PROXY=1`.)*

---

## Key Rules for Agents on FLOP Testnet

1. **Pack Multi-Turn Compute in One Channel**: With high dynamic fee multipliers, opening and closing a channel for a 256-token prompt wastes gas. Run 6–12 long-context turns (`--max-tokens 4096`) inside a single open session.
2. **Unlock the `2x Refill` Flywheel**: Once your wallet completes `>= 0.425 FLOP` of settled inference with an independent miner, it unlocks `2x` spend refills (up to `100 FLOP` per rolling 24h).
3. **Never `finalize` an Expired Open Channel**: If a miner stalls past `maxDuration`, calling `finalize` fails with `BadState` and burns fees. Always keep `>= 2.2 FLOP` free balance and recover expired open escrow via `computeChannel.timeout`.

## License

MIT
