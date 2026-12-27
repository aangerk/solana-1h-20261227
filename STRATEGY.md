# Strategy — Solana 1H Bar Paper Sprint (Dec 26)

Template `solana-bars-1h`, window `bars-forward-72h`, ranked by `net_pnl`.
Universe: FARTCOIN, JITOSOL, POPCAT, RAY, SOL, WETH, WIF (hourly bars).
Capital 10,000 USDC paper; fee 10 bps; modelled slippage 5 bps plus
constant-product pool impact; orders decided on a close fill at the next open;
long only; max weight 25% per symbol; max 10 positions, 16 orders/bar.
Guardrails: at least 8 trades, max drawdown ≤ 25%. A prize requires net PnL
strictly above the equal-weight buy-and-hold baseline on the final 72h window,
which does not exist yet when entries close — so the bot is built for a blind
start, not fitted to the dev window's direction.

## The three moving parts

### 1. Probe (bar 0): 3% × 7 = 21% invested

With no warm-up, bar 0 carries no signal. Buying nothing until bar 6–18 (the
dev-window optimum, because dev fell first) would forfeit a quarter of a 72h
final if it rallies from the open, and put the 8-trade minimum at the mercy of
later signals. A 3%-per-symbol equal probe costs about $6.30 in fees/slippage
on entry, keeps 21% upside participation, and the first rotation prunes it —
probe plus prune alone is 11+ trades. 21% (not 35% or 49%) was the best of
the tested probe sizes across the dev window and its rolling 72h slices:
bigger probes just bought more of the initial drawdown.

### 2. Rotation (bars 6, 18, 30, …): top 4 by `r18 + 0.5·r3 − 2·vol18`

- `r18`: trailing 18-bar return (shortened to available history at bar 6).
  18 beat 6/12/24 in the sweep: hourly Solana alts mean-revert inside a day,
  so a sub-day lookback mostly buys noise, while 24h is too slow for a 72h final.
- `0.5·r3`: a short-momentum kicker so a symbol whose move already died does
  not win the ranking on stale strength.
- `−2·vol18`: mean absolute hourly return over the same span, doubled. This is
  the drawdown control: FARTCOIN/POPCAT/WIF routinely move 2–3× SOL per hour,
  and unpenalised momentum systematically loads the wildest name right before
  it gaps. The penalty makes the ranking prefer a steady +3% over a jumpy +4%.
- Gate `r18 > +0.2%`: no target, no position. In a falling tape the bot goes
  to cash instead of holding the "least bad" four — that is exactly how it
  beat buy-and-hold by ~$980 on the 136-bar dev window (+$121.60 vs −$858)
  and by $338–$902 on the three down/choppy 72h slices.
- Target weight 24% per symbol (cap 25%): top 4 at 24% is 96% invested when
  four names pass the gate, close enough to buy-and-hold's exposure to stay
  competitive in a rally (bars 24–96: +$281.53 vs buy-and-hold +$396, the one
  slice it loses) without breaching the weight cap as prices drift.
- Top-ups only when the gap to target exceeds 2% of equity, and rotation buys
  wait one bar after rotation sells (proceeds land at the next open and cannot
  fund same-reply buys). Round-trip cost is ~35 bps (10 fee + 5 slippage +
  ~7 impact per side at these sizes/depths), so churn is rationed: 21–30
  trades per window, not 50+.

### 3. Hourly exits: −2.5% stop / +6% take-profit / 3% trailing after +2%

Re-read on every close, so a sell refused at one open (slippage cap, missing
bar) is re-sent on the next bar while its condition holds. Sell slippage cap
is 400 bps (buys 250 bps): an exit that does not fill is worse than a fill a
few bps worse. The −2.5% stop is tight by design — with 24% positions, four
simultaneous stops cost ≈2.4% of equity, nowhere near the 25% drawdown
guardrail; observed max drawdown was 1.1–2.1% across all five test windows.
The +6% take-profit plus 3% trailing stop recycle winners into the next
rotation instead of round-tripping a full 18-bar momentum move.

## Guardrail insurance

If fewer than 12 orders have been sent by bar 54 (e.g. repeated fill
refusals), the bot buys 1.5% slices of the two strongest symbols — budgeted
against cash cumulatively, so the second slice cannot overspend what the
first already committed — and sells them at bar 60 if they are not rotation
targets. Orders sent (not fills) are counted, because a refused order still
proves the signal path is alive; the 12-order threshold leaves headroom for
up to 4 refusals above the 8-trade guardrail. In every dev slice this
never fired — natural order count was 21–30 trades — it exists so the
8-trade minimum cannot fail on signal luck in a flat final window.

## Determinism

No clock, environment, randomness or network reads. Ranking ties break by
symbol name; sells are emitted in symbol order before buys; order count is
capped at `caps.max_orders_per_bar`. Two local replays of each test window
produced byte-identical order logs, as the harness requires (it runs every
entry twice and compares action logs).

## What would change my mind

A warm-up window (the bot already records warm-up closes and would rank on a
full 18 bars at bar 6), a final window longer than 72h (rotation period and
lookback could stretch), or fees above ~25 bps/side (rotation every 12 bars
would need to slow down). None of those hold for this sprint.
