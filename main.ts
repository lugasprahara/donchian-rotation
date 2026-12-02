// Donchian rotation — a channel-breakout rotation bot for the xStocks race.
//
// Four tokenized stocks (NVDAX, QQQX, SPYX, TSLAX) trade against USDC, one
// 1-minute bar at a time. This bot runs a classic Donchian channel system,
// rotated across the universe and sized in staged tranches:
//
//   Entry  a symbol whose close breaks the highest close of its prior 240
//          bars becomes a candidate; candidates are ranked by their 240-bar
//          momentum and the strongest are bought, at most 3 positions.
//   Size   each position targets 32% of equity, staged in two tranches:
//          55% at the signal bar, the remaining 45% twelve bars later.
//   Exit   a close below the lowest close of the prior 100 bars exits the
//          position, also staged: 60% of the quantity at the signal bar,
//          the remainder twelve bars later.
//   Rest   after a full exit the symbol sits out a 30-bar cooldown before
//          it can be entered again, so a whipsawing channel does not churn
//          the account through the ~19 bps per side all-in cost.
//
// Everything is decided from the bars themselves: no clock, no randomness,
// so the two grading executions produce identical action logs.

import { runBars } from './vendor/makefun-bars.ts';
import type { BarsState, Batch, OrderInput } from './vendor/makefun-bars.ts';

/** Bars of close history behind the entry channel. */
const ENTRY_LOOKBACK = 240;
/** Bars of close history behind the exit channel. */
const EXIT_LOOKBACK = 100;
/** Most positions held at once. */
const MAX_POSITIONS = 3;
/** Target spend per position, percent of equity. */
const TARGET_WEIGHT_PCT = 32n;
/** Share of the target bought at the signal bar, percent. */
const FIRST_TRANCHE_PCT = 55n;
/** Bars between the first tranche and the staged remainder. */
const STAGE_DELAY = 12;
/** Share of the held quantity sold at the exit signal, percent. */
const EXIT_FIRST_PCT = 60n;
/** Bars a symbol rests after a full exit before re-entry. */
const COOLDOWN_BARS = 30;
/** Slippage budget attached to every order, in basis points. */
const SLIPPAGE_BPS = 500;

type Phase = 'flat' | 'entering' | 'in' | 'exiting';

interface SymbolTrack {
  /** Every close seen for the symbol, oldest first, raw price units. */
  closes: bigint[];
  phase: Phase;
  /** Seq of the batch on which the pending stage was decided. */
  stageBar: number;
  /** Target total spend for the current position, quote units. */
  target: bigint;
  /** First seq on which the symbol may be entered again. */
  cooldownUntil: number;
}

const tracks = new Map<string, SymbolTrack>();

function track(symbol: string): SymbolTrack {
  let t = tracks.get(symbol);
  if (t === undefined) {
    t = { closes: [], phase: 'flat', stageBar: -1, target: 0n, cooldownUntil: 0 };
    tracks.set(symbol, t);
  }
  return t;
}

/** Highest close among the `n` closes strictly before the latest one. */
function highestPrior(closes: bigint[], n: number): bigint {
  let best = closes[closes.length - 2]!;
  for (let i = closes.length - 1 - n; i < closes.length - 1; i++) {
    if (closes[i]! > best) best = closes[i]!;
  }
  return best;
}

/** Lowest close among the `n` closes strictly before the latest one. */
function lowestPrior(closes: bigint[], n: number): bigint {
  let best = closes[closes.length - 2]!;
  for (let i = closes.length - 1 - n; i < closes.length - 1; i++) {
    if (closes[i]! < best) best = closes[i]!;
  }
  return best;
}

/** True when the latest close breaks the entry channel upward. */
function entrySignal(t: SymbolTrack): boolean {
  if (t.closes.length <= ENTRY_LOOKBACK) return false;
  return t.closes[t.closes.length - 1]! > highestPrior(t.closes, ENTRY_LOOKBACK);
}

/** True when the latest close breaks the exit channel downward. */
function exitSignal(t: SymbolTrack): boolean {
  if (t.closes.length <= EXIT_LOOKBACK) return false;
  return t.closes[t.closes.length - 1]! < lowestPrior(t.closes, EXIT_LOOKBACK);
}

/** 240-bar momentum of the latest close, as a plain ratio for ranking. */
function momentum(t: SymbolTrack): number {
  const now = Number(t.closes[t.closes.length - 1]!);
  const then = Number(t.closes[t.closes.length - 1 - ENTRY_LOOKBACK]!);
  return then > 0 ? now / then - 1 : 0;
}

function onBatch(state: BarsState, batch: Batch): OrderInput[] {
  for (const bar of batch.bars) track(bar.symbol).closes.push(BigInt(bar.c));
  if (state.warmingUp) return [];

  const seq = state.seq;
  const minNotional = BigInt(state.hello.fees.min_notional_quote_units);
  const orders: OrderInput[] = [];
  // Cash this reply may still spend. A sell decided in the same reply does
  // not fund its buys, and every buy in the reply draws on the same cash,
  // so planned buys are deducted here as they are queued.
  let cashLeft = state.cash;

  // Exits first: a symbol leaving frees attention before anything enters,
  // and an exit signal cancels a pending second entry tranche.
  for (const [symbol, t] of tracks) {
    const held = state.positions.get(symbol)?.qty ?? 0n;
    if (t.phase === 'exiting') {
      if (seq >= t.stageBar + STAGE_DELAY) {
        if (held > 0n) orders.push({ side: 'sell', symbol, qty: held, max_slippage_bps: SLIPPAGE_BPS });
        t.phase = 'flat';
        t.cooldownUntil = seq + COOLDOWN_BARS;
      }
      continue;
    }
    if (held > 0n && exitSignal(t)) {
      const first = (held * EXIT_FIRST_PCT) / 100n;
      if (first > 0n) orders.push({ side: 'sell', symbol, qty: first, max_slippage_bps: SLIPPAGE_BPS });
      t.phase = 'exiting';
      t.stageBar = seq;
    }
  }

  // Staged second entry tranches whose delay has run out.
  for (const [symbol, t] of tracks) {
    if (t.phase !== 'entering' || seq < t.stageBar + STAGE_DELAY) continue;
    const heldQty = state.positions.get(symbol)?.qty ?? 0n;
    if (heldQty === 0n) {
      // The first tranche never filled (refused at its open): abandon the
      // entry rather than buying the whole target twelve bars after the
      // signal, at a price the breakout may no longer justify. The symbol
      // goes back to flat and a fresh breakout can enter it again.
      t.phase = 'flat';
      t.target = 0n;
      continue;
    }
    let remaining = t.target - state.value(symbol, heldQty);
    // Never ask for more than the position weight cap leaves room for:
    // size the tranche down to the room instead of being refused for it.
    const room = state.weightRoom(symbol);
    if (remaining > room) remaining = room;
    if (remaining >= minNotional && remaining <= cashLeft) {
      orders.push({ side: 'buy', symbol, notional_quote_units: remaining, max_slippage_bps: SLIPPAGE_BPS });
      cashLeft -= remaining;
    }
    t.phase = 'in';
  }

  // New entries: rank today's breakout candidates by momentum, strongest
  // first, and fill the free slots.
  let open = 0;
  for (const t of tracks.values()) if (t.phase !== 'flat') open++;
  if (open < MAX_POSITIONS) {
    const candidates: { symbol: string; t: SymbolTrack }[] = [];
    for (const [symbol, t] of tracks) {
      if (t.phase === 'flat' && seq >= t.cooldownUntil && entrySignal(t)) candidates.push({ symbol, t });
    }
    candidates.sort((a, b) => momentum(b.t) - momentum(a.t));
    for (const { symbol, t } of candidates) {
      if (open >= MAX_POSITIONS) break;
      const target = (state.equity * TARGET_WEIGHT_PCT) / 100n;
      let first = (target * FIRST_TRANCHE_PCT) / 100n;
      const room = state.weightRoom(symbol);
      if (first > room) first = room;
      if (first < minNotional || first > cashLeft) continue;
      cashLeft -= first;
      orders.push({ side: 'buy', symbol, notional_quote_units: first, max_slippage_bps: SLIPPAGE_BPS });
      t.phase = 'entering';
      t.stageBar = seq;
      t.target = target;
      open++;
    }
  }

  return orders;
}

await runBars({ onBatch });
