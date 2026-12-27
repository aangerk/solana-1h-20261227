# solana-1h-20261227

[![make.fun · u-bryanphan-solana-1h-bar-paper-00ada55c](https://make.fun/badge/u-bryanphan-solana-1h-bar-paper-00ada55c.svg)](https://make.fun/bounty/u-bryanphan-solana-1h-bar-paper-00ada55c?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-solana-1h-bar-paper-00ada55c)
[![rank](https://make.fun/badge/u-bryanphan-solana-1h-bar-paper-00ada55c/aangerk/solana-1h-20261227/rank.svg)](https://make.fun/bounty/u-bryanphan-solana-1h-bar-paper-00ada55c/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-solana-1h-bar-paper-00ada55c)
[![reward](https://make.fun/badge/u-bryanphan-solana-1h-bar-paper-00ada55c/aangerk/solana-1h-20261227/reward.svg)](https://make.fun/bounty/u-bryanphan-solana-1h-bar-paper-00ada55c?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-solana-1h-bar-paper-00ada55c)

Deterministic paper-trading bot for the make.fun bounty
[Solana 1H Bar Paper Sprint (Dec 26): Free Entry, Top 10 Paid](https://make.fun/bounty/u-bryanphan-solana-1h-bar-paper-00ada55c):
house template `solana-bars-1h`, window `bars-forward-72h`, ranked by `net_pnl`.
Paper money only; no real funds traded.

## Strategy in one paragraph

Blind-start probe, then volatility-penalised momentum rotation with hard exits.
Bar 0 buys 3% of equity in each of the 7 symbols (21% invested). Every 12 bars
from bar 6 it scores symbols by `r18 + 0.5·r3 − 2·vol18`, holds the top 4 whose
18-bar return exceeds +0.2% at a 24%-of-equity target each, and sells the rest.
Hourly exits: −2.5% stop, +6% take-profit, 3% trailing stop armed after +2%.
Full rationale, parameters and dev-window numbers: [STRATEGY.md](STRATEGY.md).

## Dev-window check (kit dataset, 136 hourly bars)

Local replay of `main.ts` over the kit's dev bars (10,000 USDC paper capital,
10 bps fee, 5 bps slippage, pool-depth impact, next-open fills):

| Window | This bot net PnL | Buy-and-hold net PnL | Trades | Max drawdown |
| --- | ---: | ---: | ---: | ---: |
| Dev, 136 bars | +$121.60 | −$858 | 30 | 1.8% |
| Bars 0–72 | +$227.32 | −$675 | 26 | 1.1% |
| Bars 24–96 | +$281.53 | +$396 | 29 | 1.3% |
| Bars 48–120 | −$159.10 | −$497 | 21 | 1.8% |
| Bars 64–136 | −$209.82 | −$299 | 22 | 2.1% |

It beats buy-and-hold in 4 of these 5 windows; the exception is the one strong
up-window (bars 24–96), where the +0.2% entry gate and +6% take-profit leave
some upside on the table. That trade is deliberate: the final is a blind 72h
window, the guardrails demand ≥8 trades and ≤25% drawdown, and a prize needs
net PnL above buy-and-hold — capital preservation in down/choppy windows is
where this bot earns that margin. Two identical replays produced byte-identical
order logs (deterministic: no clock, no randomness, no network).

## Layout

- `main.ts` — the bot (Node 22+, runs as-is: `node main.ts`)
- `vendor/makefun-bars.ts` — the kit's `agent-fun/bars-replay/v1` shim, vendored
- `STRATEGY.md` — parameters, guardrails, and why each number is what it is
- `LICENSE` — MIT

## License

MIT. See [LICENSE](LICENSE).
