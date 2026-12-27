// Solana 1H Bar Paper Sprint (Dec 26) — deterministic paper bot for
// make.fun template `solana-bars-1h`, window `bars-forward-72h`, ranked by net_pnl.
// Paper money only; long only; no clock, no randomness, no network, no environment reads:
// the same bars always produce byte-identical orders.
//
// Strategy (all parameters fixed, chosen on the kit dev window + rolling 72h slices):
//   1. Probe (first tradable bar): buy 3% of equity in each of the 7 symbols (21% invested).
//      With no warm-up the final window starts blind; a small equal probe keeps some upside
//      participation and seeds the >=8-trade guardrail without committing to a direction.
//   2. Rotation every 12 bars starting at bar 6: score each symbol by
//        score = r18 + 0.5 * r3 - 2 * vol18
//      where r18/r3 are trailing 18-bar / 3-bar close returns (18-bar lookback shortened to
//      the available history early on) and vol18 is the mean absolute hourly return over the
//      same span. Hold the top 4 symbols whose r18 > +0.2%; sell everything else held.
//      Buys/top-ups target 24% of equity per symbol (under the 25% weight cap) and are
//      only sent when the gap exceeds 2% of equity, to limit fee churn (10 bps fee +
//      5 bps modelled slippage + pool impact per side). When a rotation sells, its buys
//      wait one bar so the sell proceeds are actually in cash.
//   3. Hourly exits on every held symbol, decided on the close, filled at the next open:
//      stop-loss at -2.5% vs average entry, take-profit at +6%, and a 3% trailing stop
//      once the position's peak close is more than +2% above entry.
//   4. Guardrail insurance: if fewer than 12 orders have been sent by bar 54, buy a 1.5%
//      slice of the two strongest symbols (sold again at bar 60 if still held and not in
//      the rotation target), so the 8-trade minimum does not depend on signal luck.
//   Slippage caps: 250 bps on buys, 400 bps on sells (exits must fill; a rejected stop
//   is re-sent next bar while its condition holds, since exits are re-read hourly).
import { BPS, runBars, type BarsState, type OrderInput } from './vendor/makefun-bars.ts';

const PROBE_BPS = 300; // 3% of equity per symbol on bar 0 (7 symbols = 21%)
const FIRST_ROTATION = 6; // first rotation bar (relative to the scored window)
const ROTATION_EVERY = 12; // bars between rotations
const LOOKBACK = 18; // trailing bars for the main momentum term
const SHORT_LOOKBACK = 3; // trailing bars for the short momentum term
const SHORT_WEIGHT = 0.5;
const VOL_PENALTY = 2;
const TOP_K = 4; // most symbols held after a rotation
const MIN_R18 = 0.002; // rotation target must be up > +0.2% over the lookback
const TARGET_WEIGHT_BPS = 2400; // 24% of equity per symbol (cap is 2500)
const TOPUP_MIN_BPS = 200; // only buy when the gap to target exceeds 2% of equity
const STOP_LOSS = -0.025;
const TAKE_PROFIT = 0.06;
const TRAIL_ARM = 0.02; // trailing stop arms once peak is > +2% over entry
const TRAIL_GAP = 0.03; // sell if close falls 3% below the peak close
const BUY_SLIPPAGE_BPS = 250;
const SELL_SLIPPAGE_BPS = 400;
const GUARDRAIL_BAR = 54;
const GUARDRAIL_MIN_ORDERS = 12;
const GUARDRAIL_BPS = 150; // 1.5% of equity per guardrail slice
const GUARDRAIL_SELL_BAR = 60;

/** Close history per symbol (raw price units as float; only ratios are read). */
const closes = new Map<string, number[]>();
/** Highest close seen since the position was opened, per symbol. */
const peakClose = new Map<string, number>();
/** Rotation target whose buys were deferred one bar because the rotation sold. */
let pendingTarget: string[] | null = null;
/** Guardrail slices bought at GUARDRAIL_BAR, to be sold at GUARDRAIL_SELL_BAR. */
let guardrailBuys: string[] = [];
let ordersSent = 0;
let lastTarget: string[] = [];

function recordCloses(state: BarsState, batchBars: readonly { symbol: string; c: string }[]): void {
  for (const bar of batchBars) {
    let hist = closes.get(bar.symbol);
    if (hist === undefined) closes.set(bar.symbol, (hist = []));
    hist.push(Number(bar.c));
  }
  // Peak tracking follows held positions; a flat symbol forgets its peak.
  for (const { symbol } of state.hello.symbols) {
    if (!state.positions.has(symbol)) {
      peakClose.delete(symbol);
      continue;
    }
    const close = state.close(symbol);
    if (close === null) continue;
    const c = Number(close);
    const peak = peakClose.get(symbol);
    if (peak === undefined || c > peak) peakClose.set(symbol, c);
  }
}

/** Average entry price in raw units, from position cost (fees included) and qty. */
function entryPrice(state: BarsState, symbol: string): number | null {
  const pos = state.positions.get(symbol);
  const meta = state.symbols.get(symbol);
  if (pos === undefined || meta === undefined || pos.qty === 0n) return null;
  const scale = 10 ** (meta.qty_scale + meta.price_scale - state.hello.capital.quote_scale);
  return (Number(pos.cost) / Number(pos.qty)) * scale;
}

interface Scored {
  symbol: string;
  rLook: number;
  score: number;
}

function rankSymbols(state: BarsState): Scored[] {
  const ranked: Scored[] = [];
  for (const { symbol } of state.hello.symbols) {
    const hist = closes.get(symbol);
    if (hist === undefined || hist.length < 2) continue;
    const lb = Math.min(LOOKBACK, hist.length - 1);
    const now = hist[hist.length - 1]!;
    const rLook = now / hist[hist.length - 1 - lb]! - 1;
    const sb = Math.min(SHORT_LOOKBACK, hist.length - 1);
    const rShort = now / hist[hist.length - 1 - sb]! - 1;
    let vol = 0;
    for (let j = hist.length - lb; j < hist.length; j++) {
      vol += Math.abs(hist[j]! / hist[j - 1]! - 1);
    }
    vol /= lb;
    ranked.push({ symbol, rLook, score: rLook + SHORT_WEIGHT * rShort - VOL_PENALTY * vol });
  }
  // Deterministic: score descending, symbol ascending on ties.
  ranked.sort((a, b) => (b.score !== a.score ? b.score - a.score : a.symbol < b.symbol ? -1 : 1));
  return ranked;
}

/** Buy orders bringing each target symbol toward TARGET_WEIGHT_BPS of equity. */
function targetBuys(state: BarsState, target: readonly string[]): OrderInput[] {
  const minNotional = BigInt(state.hello.fees.min_notional_quote_units);
  const want: { symbol: string; amount: bigint }[] = [];
  for (const symbol of target) {
    if (state.close(symbol) === null) continue;
    const pos = state.positions.get(symbol);
    const current = pos === undefined ? 0n : state.value(symbol, pos.qty);
    const gap = (BigInt(TARGET_WEIGHT_BPS) * state.equity) / BPS - current;
    if (gap * BPS <= BigInt(TOPUP_MIN_BPS) * state.equity) continue;
    const room = state.weightRoom(symbol);
    const amount = gap < room ? gap : room;
    if (amount >= minNotional) want.push({ symbol, amount });
  }
  // Scale pro-rata to 99% of cash: sell proceeds from this same reply never fund buys.
  const total = want.reduce((a, w) => a + w.amount, 0n);
  const budget = (state.cash * 99n) / 100n;
  return want
    .map((w) => ({
      side: 'buy' as const,
      symbol: w.symbol,
      notional_quote_units: total > budget && total > 0n ? (w.amount * budget) / total : w.amount,
      max_slippage_bps: BUY_SLIPPAGE_BPS,
    }))
    .filter((o) => o.notional_quote_units >= minNotional);
}

await runBars({
  onBatch(state, batch) {
    recordCloses(state, batch.bars);
    if (state.warmingUp) return [];
    const t = state.seq - state.warmupBars;
    const orders: OrderInput[] = [];
    const sells = new Set<string>();

    // Hourly exits, re-read every bar so a refused sell is re-sent while it still holds.
    for (const symbol of [...state.positions.keys()].sort()) {
      const close = state.close(symbol);
      const entry = entryPrice(state, symbol);
      if (close === null || entry === null || entry <= 0) continue;
      const c = Number(close);
      const ret = c / entry - 1;
      const peak = peakClose.get(symbol) ?? c;
      const trailing = peak / entry - 1 > TRAIL_ARM && c <= peak * (1 - TRAIL_GAP);
      if (ret <= STOP_LOSS || ret >= TAKE_PROFIT || trailing) sells.add(symbol);
    }

    let buys: OrderInput[] = [];
    if (t === 0) {
      // Equal probe across every priced symbol.
      const minNotional = BigInt(state.hello.fees.min_notional_quote_units);
      const slice = (BigInt(PROBE_BPS) * state.equity) / BPS;
      for (const { symbol } of state.hello.symbols) {
        if (state.close(symbol) === null || state.positions.has(symbol)) continue;
        const room = state.weightRoom(symbol);
        const amount = slice < room ? slice : room;
        if (amount >= minNotional) {
          buys.push({ side: 'buy', symbol, notional_quote_units: amount, max_slippage_bps: BUY_SLIPPAGE_BPS });
        }
      }
    } else if (t >= FIRST_ROTATION && (t - FIRST_ROTATION) % ROTATION_EVERY === 0) {
      const ranked = rankSymbols(state);
      const target = ranked.slice(0, TOP_K).filter((r) => r.rLook > MIN_R18).map((r) => r.symbol);
      lastTarget = target;
      for (const symbol of state.positions.keys()) {
        if (!target.includes(symbol)) sells.add(symbol);
      }
      if (sells.size > 0) {
        pendingTarget = target; // buys next bar, once sell proceeds are in cash
      } else {
        buys = targetBuys(state, target);
      }
    } else if (pendingTarget !== null) {
      buys = targetBuys(state, pendingTarget);
      pendingTarget = null;
    }

    // Guardrail insurance for the >=8-trade minimum (see header, point 4).
    if (t === GUARDRAIL_BAR && ordersSent < GUARDRAIL_MIN_ORDERS && buys.length === 0) {
      const minNotional = BigInt(state.hello.fees.min_notional_quote_units);
      const slice = (BigInt(GUARDRAIL_BPS) * state.equity) / BPS;
      const strongest = rankSymbols(state).slice(0, 2).map((r) => r.symbol);
      let guardrailCash = state.cash;
      for (const symbol of strongest) {
        if (state.close(symbol) === null || sells.has(symbol)) continue;
        const room = state.weightRoom(symbol);
        const amount = slice < room ? slice : room;
        if (amount >= minNotional && amount <= guardrailCash) {
          guardrailCash -= amount;
          buys.push({ side: 'buy', symbol, notional_quote_units: amount, max_slippage_bps: BUY_SLIPPAGE_BPS });
          guardrailBuys.push(symbol);
        }
      }
    }
    if (t === GUARDRAIL_SELL_BAR) {
      for (const symbol of guardrailBuys) {
        if (state.positions.has(symbol) && !lastTarget.includes(symbol)) sells.add(symbol);
      }
      guardrailBuys = [];
    }

    for (const symbol of [...sells].sort()) {
      const pos = state.positions.get(symbol);
      if (pos !== undefined && pos.qty > 0n) {
        orders.push({ side: 'sell', symbol, qty: pos.qty, max_slippage_bps: SELL_SLIPPAGE_BPS });
      }
    }
    // Never buy a symbol being sold in the same reply.
    for (const buy of buys) {
      if (buy.side === 'buy' && !sells.has(buy.symbol)) orders.push(buy);
    }
    const capped = orders.slice(0, state.hello.caps.max_orders_per_bar);
    ordersSent += capped.length;
    return capped;
  },
});
