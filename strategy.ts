// Velocity Rider: a hot-launch rider for the pump.fun bonding-curve replay
// (agent-fun/replay/v2).
//
// Idea, re-derived from this kit's dev window (1,222 coins):
//   - Early trade velocity predicts the peak. Coins with 120+ trades in their
//     first 100 slots peak on average 2.05x their price at trade 60 (median
//     1.50x, 90% reach +8%); 60-119 average 1.44x (median 1.06x); 20-59 average
//     1.46x (median 1.13x); 0-19 average 1.32x (median 1.07x). Only the hot
//     tier is a real edge, so only it is traded.
//   - Hot coins reach 120 trades a median ~58 slots after trade 60, and their
//     real SOL reserve at trade 60 is a median ~18 SOL, so a 0.20 SOL buy sits
//     just under the 1%-of-real-reserve size cap. "Hot" is measured by
//     velocity (120 trades within 100 slots of creation), never by a lifetime
//     count: a coin that takes thousands of slots to reach 120 trades is not
//     hot, it is just old.
//   - Peaks come fast and the collapse after the peak is brutal, but winners
//     must be allowed to run: the trailing stop arms only at +25% and trails
//     20% from the peak, with a 3,000-slot hold so a runner is not cut early.
//     A -30% hard stop cuts the rest. These settings sit in the middle of a
//     flat region on the dev window (arm 25% / trail 20% / stop -30% scores
//     +0.66 SOL mean over 4 fail keys; neighbouring cells +0.52…+0.66), not
//     on a single best cell.
//   - The rare coins that reach 40 SOL of real reserve ride longer with a 30%
//     trail and a 3,000-slot hold.
//   - Buys are never smaller than 0.01 SOL: below that the 105,000-lamport tx
//     fee eats the trade, and the guardrail needs round trips of >= 0.01 SOL
//     on at least 20 coins.
//   - Two things that look like safety but lose money on this window: exiting
//     when the creator sells (net -0.25 SOL with it, +0.32 without — a dev
//     taking some profit does not kill the coin), and entering on a lifetime
//     trade count instead of velocity.
//
// Rules, one entry per coin:
//   - HOT (120 trades within 100 slots of creation, or 60 trades within 40
//     slots of creation): buy 0.20 SOL.
//   - Entry filters: creator has not sold; real reserve >= 1 SOL; at least 5
//     distinct non-creator buyers; price run-up from create <= 3x; recent net
//     flow (last 10 trades) not negative.
//   - Exits (whole position): trailing stop once armed, hard stop, no-arm
//     timeout, hold timeout, single non-creator sell >= 2 SOL.
//
// Determinism: every decision comes from the hello caps and the batch at hand
// (the batch slot, its events, the curves and the account). No clock, no
// environment, no unseeded randomness. The same hello + batches always produce
// the same orders.

import type { Batch, Bot, BotState, OrderInput, Pubkey } from './vendor/makefun-bot.ts';

export interface Params {
  /** Trades to qualify as hot, within hotWindow slots of creation. */
  hotTrades: number;
  /** Window (slots since creation) the hot trade count is measured over. */
  hotWindow: number;
  /** Trades to qualify as warm. */
  warmTrades: number;
  /** 60 trades within this many slots of creation counts as hot. */
  hotVelocitySlots: number;
  /** Lamports per hot entry. */
  hotStake: bigint;
  /** Lamports per warm entry. */
  warmStake: bigint;
  /** Trade the warm tier at all. */
  warmOn: boolean;
  /** Minimum real SOL reserve (lamports) at decision time. */
  minRq: bigint;
  /** Minimum distinct non-creator buyers at decision time. */
  minBuyers: number;
  /** Max price run-up from create price (bps over create). */
  maxRunupBps: number;
  /** Slippage allowed on buys (bps). */
  buySlipBps: number;
  /** Slippage allowed on sells (bps). */
  sellSlipBps: number;
  /** Trailing stop arms once value is this far over cost (bps). */
  armBps: number;
  /** Sell on this drop from the peak value (bps). */
  trailBps: number;
  /** Sell on this drop from cost (bps). */
  hardStopBps: number;
  /** Slots after the fill to arm; if never armed, sell. */
  noArmTimeout: number;
  /** Slots after the fill to sell regardless. */
  holdTimeout: number;
  /** Real SOL reserve (lamports) that marks a rider. */
  riderRq: bigint;
  /** Rider trailing drop (bps). */
  riderTrailBps: number;
  /** Rider hold timeout (slots). */
  riderHoldTimeout: number;
  /** Exit when the creator sells while held. */
  exitOnDevSell: boolean;
  /** Exit on any single non-creator sell of at least this (lamports). */
  bigSellLamports: bigint;
  /** Most new entries per batch. */
  maxEntriesPerBatch: number;
  /** Skip a coin whose creator already sold before entry. */
  filterDevSold: boolean;
  /** Minimum recent net flow (lamports, last 10 trades) at entry. */
  minRecentNet: bigint;
}

export const DEFAULT_PARAMS: Params = {
  hotTrades: 120,
  hotWindow: 100,
  warmTrades: 60,
  hotVelocitySlots: 40,
  hotStake: 200_000_000n,
  warmStake: 30_000_000n,
  warmOn: false,
  minRq: 1_000_000_000n,
  minBuyers: 5,
  maxRunupBps: 20_000,
  buySlipBps: 1500,
  sellSlipBps: 10_000,
  armBps: 2500,
  trailBps: 2000,
  hardStopBps: 3000,
  noArmTimeout: 1000,
  holdTimeout: 3000,
  riderRq: 40_000_000_000n,
  riderTrailBps: 3000,
  riderHoldTimeout: 3000,
  exitOnDevSell: false,
  bigSellLamports: 2_000_000_000n,
  maxEntriesPerBatch: 4,
  filterDevSold: false,
  minRecentNet: 0n,
};

const BPS = 10_000n;
const FEE_BPS = 125n; // protocol 95 + creator 30
const MIN_BUY = 10_000_000n; // 0.01 SOL: smallest buy worth the tx fee

interface Book {
  created: number;
  creator: Pubkey;
  vq0: bigint;
  vt0: bigint;
  trades: number;
  /** Trades within hotWindow slots of creation. */
  windowTrades: number;
  trade60Slot: number;
  buyers: Set<Pubkey>;
  devSold: boolean;
  /** Net SOL of the last 10 trades (lamports, buys positive). */
  recentNet: bigint;
  recent: { buy: boolean; sol: bigint }[];
  lastPrice: number;
  lastRq: bigint;
  lastTradeSlot: number;
  warmDecided: boolean;
  hotDecided: boolean;
}

interface Held {
  openedSlot: number;
  peakValue: bigint;
  txPaid: bigint;
  armed: boolean;
}

/** What selling `tokens` against (vq, vt) pays after curve fees. */
function sellValue(tokens: bigint, vq: bigint, vt: bigint): bigint {
  if (tokens <= 0n || vt <= 0n) return 0n;
  const q = (tokens * vq) / (vt + tokens);
  return q - (q * FEE_BPS + BPS - 1n) / BPS;
}

export function createStrategy(p: Params = DEFAULT_PARAMS): Bot {
  const books = new Map<Pubkey, Book>();
  const held = new Map<Pubkey, Held>();

  const bookOf = (mint: Pubkey): Book => {
    let b = books.get(mint);
    if (b === undefined) {
      b = {
        created: -1, creator: '', vq0: 0n, vt0: 1n, trades: 0, windowTrades: 0, trade60Slot: -1,
        buyers: new Set(), devSold: false, recentNet: 0n, recent: [],
        lastPrice: 0, lastRq: 0n, lastTradeSlot: -1, warmDecided: false, hotDecided: false,
      };
      books.set(mint, b);
    }
    return b;
  };

  return {
    onBatch(state: BotState, batch: Batch): OrderInput[] {
      const slot = batch.slot;
      const touched: Pubkey[] = [];
      for (const e of batch.events) {
        if (e.event === 'CreateEvent') {
          const b = bookOf(e.mint);
          b.created = e.slot;
          b.creator = e.creator;
          b.vq0 = BigInt(e.virtual_quote_reserves);
          b.vt0 = BigInt(e.virtual_token_reserves);
        } else if (e.event === 'TradeEvent') {
          const b = bookOf(e.mint);
          b.trades++;
          if (b.trades === 60) b.trade60Slot = e.slot;
          if (b.created >= 0 && e.slot - b.created <= p.hotWindow) b.windowTrades++;
          const sol = BigInt(e.sol_amount);
          b.recent.push({ buy: e.is_buy, sol });
          if (b.recent.length > 10) {
            const old = b.recent.shift()!;
            b.recentNet -= old.buy ? old.sol : -old.sol;
          }
          b.recentNet += e.is_buy ? sol : -sol;
          if (e.is_buy && e.user !== b.creator) b.buyers.add(e.user);
          if (!e.is_buy && e.user === b.creator) b.devSold = true;
          const vt = BigInt(e.virtual_token_reserves);
          b.lastPrice = vt === 0n ? 0 : Number(BigInt(e.virtual_quote_reserves)) / Number(vt);
          b.lastRq = BigInt(e.real_quote_reserves);
          b.lastTradeSlot = e.slot;
          if (touched[touched.length - 1] !== e.mint && !touched.includes(e.mint)) touched.push(e.mint);
        } else {
          const b = books.get(e.mint);
          if (b !== undefined) { b.warmDecided = true; b.hotDecided = true; }
        }
      }

      const orders: OrderInput[] = [];
      const cap = state.hello.caps.max_orders_per_batch;
      const tx = state.txFeeLamports();
      const marks = new Map<Pubkey, { vq: bigint; vt: bigint; rq: bigint }>();
      for (const m of batch.marks) {
        marks.set(m.mint, { vq: BigInt(m.virtual_quote_reserves), vt: BigInt(m.virtual_token_reserves), rq: BigInt(m.real_quote_reserves) });
      }

      // Fills: track tx paid and position opens/closes.
      for (const f of batch.fills) {
        if (f.client_id.startsWith('_')) {
          held.delete(f.mint);
          continue;
        }
        const h = held.get(f.mint);
        if (h !== undefined) h.txPaid += BigInt(f.tx_fee_lamports);
        if (f.side === 'buy' && f.status === 'filled' && h === undefined) {
          held.set(f.mint, { openedSlot: f.slot, peakValue: 0n, txPaid: BigInt(f.tx_fee_lamports), armed: false });
        }
        if (f.side === 'sell' && f.status === 'filled' && !state.positions.has(f.mint)) {
          held.delete(f.mint);
          const b = books.get(f.mint);
          if (b !== undefined) { b.warmDecided = true; b.hotDecided = true; }
        }
      }
      for (const mint of [...held.keys()]) {
        if (!state.positions.has(mint)) {
          let pending = false;
          for (const o of state.pending.values()) if (o.order.mint === mint) pending = true;
          if (!pending) held.delete(mint);
        }
      }

      // 1. Exits first, in mint order (deterministic).
      const pendingMints = new Set<Pubkey>();
      for (const o of state.pending.values()) pendingMints.add(o.order.mint);
      for (const mint of [...state.positions.keys()].sort()) {
        if (orders.length >= cap) break;
        if (pendingMints.has(mint)) continue;
        const pos = state.positions.get(mint)!;
        const curve = state.curves.get(mint);
        if (curve === undefined || curve.complete) continue;
        let h = held.get(mint);
        if (h === undefined) {
          h = { openedSlot: slot, peakValue: 0n, txPaid: tx, armed: false };
          held.set(mint, h);
        }
        const mk = marks.get(mint);
        const vq = mk ? mk.vq : curve.virtual_quote_reserves;
        const vt = mk ? mk.vt : curve.virtual_token_reserves;
        const rq = mk ? mk.rq : curve.real_quote_reserves;
        const value = sellValue(pos.token_amount, vq, vt) - tx;
        const basis = pos.cost_lamports + h.txPaid;
        if (value > h.peakValue) h.peakValue = value;
        if (basis > 0n && value * BPS >= basis * (BPS + BigInt(p.armBps))) h.armed = true;
        const rider = rq >= p.riderRq;
        const trail = rider ? p.riderTrailBps : p.trailBps;
        const holdTimeout = rider ? p.riderHoldTimeout : p.holdTimeout;
        let exit = false;
        if (h.armed && h.peakValue > 0n && value * BPS <= h.peakValue * (BPS - BigInt(trail))) exit = true;
        if (basis > 0n && value * BPS <= basis * (BPS - BigInt(p.hardStopBps))) exit = true;
        if (!h.armed && slot - h.openedSlot >= p.noArmTimeout) exit = true;
        if (slot - h.openedSlot >= holdTimeout) exit = true;
        const b = books.get(mint);
        if (b !== undefined) {
          if (p.exitOnDevSell && b.devSold) exit = true;
          // A single big non-creator sell since the last batch.
          for (const e of batch.events) {
            if (e.event === 'TradeEvent' && e.mint === mint && !e.is_buy && e.user !== b.creator && BigInt(e.sol_amount) >= p.bigSellLamports) {
              exit = true;
              break;
            }
          }
        }
        if (!exit) continue;
        orders.push({ side: 'sell', mint, token_amount: pos.token_amount, max_slippage_bps: p.sellSlipBps });
      }

      // 2. Entries on coins that traded this batch, in first-seen order.
      let free = state.freeCashLamports() - tx * BigInt(orders.length);
      let open = state.committedPositionCount();
      let entries = 0;
      for (const mint of touched) {
        if (orders.length >= cap || entries >= p.maxEntriesPerBatch) break;
        if (open >= state.hello.caps.max_open_positions) break;
        if (state.positions.has(mint) || pendingMints.has(mint)) continue;
        const curve = state.curves.get(mint);
        if (curve === undefined || curve.complete) continue;
        const b = books.get(mint)!;
        const isHot = b.windowTrades >= p.hotTrades || (b.trades >= 60 && b.trade60Slot >= 0 && b.trade60Slot - b.created <= p.hotVelocitySlots);
        const isWarm = b.trades >= p.warmTrades;
        let tier: 'hot' | 'warm' | null = null;
        if (isHot && !b.hotDecided) tier = 'hot';
        else if (isWarm && p.warmOn && !b.warmDecided) tier = 'warm';
        if (tier === null) continue;
        if (tier === 'hot') b.hotDecided = true;
        else b.warmDecided = true;
        // Filters.
        if (p.filterDevSold && b.devSold) continue;
        if (b.lastRq < p.minRq) continue;
        if (b.buyers.size < p.minBuyers) continue;
        if (b.recentNet < p.minRecentNet) continue;
        if (b.vq0 > 0n && b.vt0 > 0n && b.lastPrice > 0) {
          const p0 = Number(b.vq0) / Number(b.vt0);
          if (p0 > 0 && b.lastPrice > p0 * (1 + p.maxRunupBps / 10_000)) continue;
        }
        const stake = tier === 'hot' ? p.hotStake : p.warmStake;
        let amount = stake;
        const sizeCap = (state.maxBuyLamports(mint) * 97n) / 100n;
        if (amount > sizeCap) amount = sizeCap;
        if (amount < MIN_BUY) continue;
        if (free < amount + tx) continue;
        orders.push({ side: 'buy', mint, quote_lamports: amount, max_slippage_bps: p.buySlipBps });
        free -= amount + tx;
        open++;
        entries++;
      }
      return orders;
    },
  };
}
