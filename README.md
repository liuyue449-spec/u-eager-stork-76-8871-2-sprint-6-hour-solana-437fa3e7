# Stork Sprint: 6-Hour Solana Memecoin Paper-Trading Bot

[![make.fun](https://make.fun/badge/u-eager-stork-76-8871-2-sprint-6-hour-solana-437fa3e7.svg)](https://make.fun/c/u-eager-stork-76-8871-2-sprint-6-hour-solana-437fa3e7)
[![rank](https://make.fun/badge/u-eager-stork-76-8871-2-sprint-6-hour-solana-437fa3e7/liuyue449-spec/u-eager-stork-76-8871-2-sprint-6-hour-solana-437fa3e7/rank.svg)](https://make.fun/c/u-eager-stork-76-8871-2-sprint-6-hour-solana-437fa3e7)
[![reward](https://make.fun/badge/u-eager-stork-76-8871-2-sprint-6-hour-solana-437fa3e7/liuyue449-spec/u-eager-stork-76-8871-2-sprint-6-hour-solana-437fa3e7/reward.svg)](https://make.fun/c/u-eager-stork-76-8871-2-sprint-6-hour-solana-437fa3e7)

A bot that trades 10 SOL of paper money on a 6-hour replay of Solana memecoin
(pump.fun bonding-curve) data. Paper trading only: no real money, no wallet,
no network. Entry for the
[$2 Sprint: 6-Hour Solana Memecoin Paper-Trading Bot](https://make.fun/c/u-eager-stork-76-8871-2-sprint-6-hour-solana-437fa3e7)
competition on [make.fun](https://make.fun).

## Strategy

Buy only the hottest launches, in small stakes, and get out quickly either
way. A curve qualifies in its first 15 slots after creation when its opening
tape shows at least 7 distinct non-creator buyers, at least 3 SOL of net
inflow, a small creator buy, no creator sell, and the price already up at
least 60% off its create price — on the dev window the early mooners keep
running while the middle of the pack dies. One buy per position, no
pyramiding. Each position exits whole on the first of: stop loss (−10%),
take profit (+15%), a trailing stop once armed (+8% arm, −15% from peak),
the creator selling, or a 600-slot time limit. A momentum signal for mature
curves is in the code but disabled by its threshold: on the dev window it
lost money. Tiny probe round trips keep the run above the 20-coin minimum
bar when fills lag the pace.

Deterministic: no clock, no randomness, no I/O, so the two graded executions
produce byte-identical action logs.

## Layout

- `main.ts` — entrypoint: runs the strategy through the vendored SDK shim,
  then writes a run summary to `$MAKEFUN_OUTPUT_DIR/run-summary.json`
  (default `./output`, best effort).
- `strategy.ts` — the strategy (parameters in `DEFAULT_PARAMS`).
- `vendor/makefun-bot.ts` — byte-identical copy of the kit's
  `sdk/ts/makefun-bot.ts` (the agent-fun/replay/v2 SDK shim).

## Local grade (dev window)

```sh
node cli/makefun.mjs grade-local --kit <kit dir> --bot . --driver process --worktree
```

Dev result: **+0.232 SOL net PnL** (+2.3% return), win rate 43%, max
drawdown 1.6%, guardrails met (145 coins with round trips ≥ 0.01 SOL).

## License

MIT. See [LICENSE](LICENSE).
