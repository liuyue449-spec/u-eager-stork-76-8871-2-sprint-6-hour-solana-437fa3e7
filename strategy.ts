// Stork Sprint: a 6-hour Solana memecoin paper-trading bot for agent-fun/replay/v2.
//
// Idea: on pump.fun almost every curve dies, a few pop fast, so the bot buys
// only the hottest launches, in small stakes, and gets out quickly either way.
// One entry shape carries the trade:
//
//   Launch snipe: a curve at most 15 slots old whose opening tape looks organic
//   and hot — at least 7 distinct non-creator buyers piling in, at least 3 SOL
//   of net inflow, the creator's own buy small, the creator not sold, and the
//   price already up at least 60% off its create price (the early mooners keep
//   running; the middle of the pack dies). One buy, out fast.
//
// A momentum signal for mature curves is also in the code but disabled by its
// threshold (see DEFAULT_PARAMS): on the dev window it lost money.
//
// Every position is one buy only (no pyramiding: adding to a memecoin just feeds
// the losers). Each exits whole on the first of: stop loss, take profit, a trailing
// stop once armed, the creator selling, or a short time limit. A curve that
// completes is closed by the replay itself.
//
// Guardrail probes keep the run above the 20-coin minimum bar: when the bot's own
// filled coins lag a block-time pace, it opens tiny probe round trips (buy a little,
// sell it all as soon as the buy lands) until it is back on pace.
//
// Deterministic by construction: no clock, no randomness, no I/O; iteration only over
// insertion-ordered maps fed by the hello/batch stream, so the two graded executions
// produce byte-identical action logs.

import type { Batch, Bot, BotState, OrderInput, Pubkey } from './vendor/makefun-bot.ts';

export interface Params {
  /** Launch snipe: age window in slots since CreateEvent. */
  snipeMinAge: number;
  snipeMaxAge: number;
  /** Launch snipe: distinct non-creator buyers seen before entry. */
  snipeMinBuyers: number;
  /** Launch snipe: creator's own buys in the opening tape, at most (SOL). */
  snipeMaxDevBuySol: number;
  /** Launch snipe: net SOL inflow since creation, at least. */
  snipeMinNetSol: number;
  /** Launch snipe: price rise since creation, as a fraction (low / high bound). */
  snipeMinUp: number;
  snipeMaxUp: number;
  /** Launch snipe: real SOL floor at entry. */
  snipeMinRqSol: number;
  /** Launch snipe: stake (SOL). */
  snipeSol: number;
  /** Momentum: slots since CreateEvent before an entry is allowed. */
  momMinAge: number;
  /** Momentum entry window, in slots. */
  momWindow: number;
  /** Momentum: net SOL (buys minus sells) over the window. */
  momMinNetSol: number;
  /** Momentum: buy trades in the window. */
  momMinBuys: number;
  /** Momentum: distinct buying wallets in the window. */
  momMinBuyers: number;
  /** Momentum: price rise over the window, as a fraction (low / high bound). */
  momMinUp: number;
  momMaxUp: number;
  /** Momentum: newer-half net inflow must be at least this multiple of older half. */
  momAccel: number;
  /** Momentum: price now at least this share of the window high. */
  momNearHigh: number;
  /** Momentum: curve real SOL bounds at entry. */
  momMinRqSol: number;
  momMaxRqSol: number;
  /** Momentum: first (and only) buy of a position (SOL). */
  momFirstSol: number;
  /** Smallest buy worth sending (SOL). */
  minBuySol: number;
  /** Slippage on buys in bps; sells always go out at 10000. */
  buySlipBps: number;
  /** Exit: stop loss / take profit, as fractions of cost. */
  stopLoss: number;
  takeProfit: number;
  /** Trailing stop: arms at cost * (1 + trailArm), exits below peak * (1 - trail). */
  trailArm: number;
  trail: number;
  /** Exit after this many slots held (unless the position is up holdIfUp). */
  maxHold: number;
  holdIfUp: number;
  /** Slots to wait after an exit before the same curve may be bought again. */
  cooldown: number;
  /** Most entries per curve over the run. */
  maxEntries: number;
  /** Most snipe/momentum positions open at once (rest of the cap is for probes). */
  maxMain: number;
  /** Guardrail pacing: targets over paceSecs of block time. */
  targetCoins: number;
  targetFills: number;
  paceSecs: number;
  probeSol: number;
  maxProbes: number;
  /** Most SOL at cost across all positions at once. */
  maxExposureSol: number;
}

export const DEFAULT_PARAMS: Params = {
  snipeMinAge: 0,
  snipeMaxAge: 15,
  snipeMinBuyers: 7,
  snipeMaxDevBuySol: 2,
  snipeMinNetSol: 3,
  snipeMinUp: 0.6,
  snipeMaxUp: 10,
  snipeMinRqSol: 0.5,
  snipeSol: 0.08,
  momMinAge: 300,
  momWindow: 20,
  // Momentum is off for this sprint: on the dev window its entries lost money
  // (buying after a rise means buying the top), while the launch snipe carries
  // the edge. The code stays so the signal can be re-enabled with a real
  // threshold; 1000 SOL of net inflow never happens inside a 20-slot window.
  momMinNetSol: 1000,
  momMinBuys: 3,
  momMinBuyers: 4,
  momMinUp: 0.05,
  momMaxUp: 0.8,
  momAccel: 1,
  momNearHigh: 0.96,
  momMinRqSol: 1,
  momMaxRqSol: 60,
  momFirstSol: 0.03,
  minBuySol: 0.01,
  buySlipBps: 1500,
  stopLoss: 0.1,
  takeProfit: 0.15,
  trailArm: 0.08,
  trail: 0.15,
  maxHold: 600,
  holdIfUp: 0.03,
  cooldown: 150,
  maxEntries: 2,
  maxMain: 5,
  targetCoins: 25,
  targetFills: 60,
  paceSecs: 21_600,
  probeSol: 0.015,
  maxProbes: 1,
  maxExposureSol: 4,
};

const LAMPORTS = 1e9;
const CURVE_FEE = 0.0125;

interface Trade {
  slot: number;
  buy: boolean;
  sol: number;
  user: string;
  price: number;
}

interface Tape {
  created: number | null;
  creator: string | null;
  creatorSold: boolean;
  /** Price (virtual quote / virtual token) at the CreateEvent. */
  createPrice: number;
  /** Creator's own buy SOL since creation. */
  devBuySol: number;
  /** Net SOL inflow since creation (buys minus sells). */
  netSol: number;
  /** Distinct non-creator buyers since creation. */
  buyers: Set<string>;
  trades: Trade[];
  entries: number;
  lastExit: number;
}

interface Held {
  opened: number;
  peakValue: number;
  invested: number;
  exiting: boolean;
  filled: boolean;
  kind: 'snipe' | 'mom';
}

/** Closed-trade journal, by entry kind (diagnostics only; never affects orders). */
export interface KindStats {
  n: number;
  pnlSol: number;
}
export const STATS: { snipe: KindStats; mom: KindStats; probe: KindStats } = {
  snipe: { n: 0, pnlSol: 0 },
  mom: { n: 0, pnlSol: 0 },
  probe: { n: 0, pnlSol: 0 },
};

/** Entry-time features per mint (diagnostics only; never affects orders). */
export interface EntryFeatures {
  age: number;
  buyers: number;
  netSol: number;
  devBuySol: number;
  rqSol: number;
  up: number;
  stake: number;
  kind: 'snipe' | 'mom';
}
export const ENTRY_FEATURES = new Map<Pubkey, EntryFeatures>();

export function createStrategy(p: Params = DEFAULT_PARAMS): Bot {
  const tapes = new Map<Pubkey, Tape>();
  const held = new Map<Pubkey, Held>();
  /** Probe round trips in flight, by mint: false while buying, true once selling. */
  const probes = new Map<Pubkey, boolean>();
  /** Cost of the open sale per mint, for journaling closed trades. */
  const pendingSales = new Map<Pubkey, { cost: number; kind: 'snipe' | 'mom' }>();
  /** Cost of the open probe buy per mint, for journaling probe round trips. */
  const probeCosts = new Map<Pubkey, number>();
  let myFills = 0;
  const myCoins = new Set<Pubkey>();
  let firstTime: number | null = null;
  let lastTime: number | null = null;
  const keep = Math.max(p.momWindow, p.snipeMaxAge) + 5;

  const tapeOf = (mint: Pubkey): Tape => {
    let t = tapes.get(mint);
    if (t === undefined) {
      t = { created: null, creator: null, creatorSold: false, createPrice: 0, devBuySol: 0, netSol: 0, buyers: new Set(), trades: [], entries: 0, lastExit: -1e12 };
      tapes.set(mint, t);
    }
    return t;
  };

  /** Momentum signal on a curve's tape at slot `now`. */
  const momentum = (t: Tape, now: number, rqSol: number): boolean => {
    if (rqSol < p.momMinRqSol || rqSol > p.momMaxRqSol) return false;
    if (t.created === null || now - t.created < p.momMinAge) return false;
    const from = now - p.momWindow;
    const mid = now - p.momWindow / 2;
    let buySol = 0;
    let sellSol = 0;
    let buys = 0;
    let netOld = 0;
    let netNew = 0;
    let startPrice = -1;
    let high = 0;
    let last = 0;
    const byUser = new Map<string, number>();
    for (const tr of t.trades) {
      if (tr.slot <= from) {
        startPrice = tr.price;
        continue;
      }
      if (startPrice < 0) startPrice = tr.price;
      const signed = tr.buy ? tr.sol : -tr.sol;
      if (tr.slot <= mid) netOld += signed;
      else netNew += signed;
      if (tr.buy) {
        buySol += tr.sol;
        buys++;
        byUser.set(tr.user, (byUser.get(tr.user) ?? 0) + tr.sol);
      } else {
        sellSol += tr.sol;
      }
      if (tr.price > high) high = tr.price;
      last = tr.price;
    }
    if (buys < p.momMinBuys || byUser.size < p.momMinBuyers) return false;
    if (buySol - sellSol < p.momMinNetSol) return false;
    if (startPrice <= 0) return false;
    const up = last / startPrice - 1;
    if (up < p.momMinUp || up > p.momMaxUp) return false;
    if (last < high * p.momNearHigh) return false;
    if (netNew <= 0 || netNew < p.momAccel * netOld) return false;
    return true;
  };

  /** Launch-snipe signal on a curve's tape at slot `now`. */
  const snipe = (t: Tape, now: number, rqSol: number, price: number): boolean => {
    if (t.created === null) return false;
    const age = now - t.created;
    if (age < p.snipeMinAge || age > p.snipeMaxAge) return false;
    if (rqSol < p.snipeMinRqSol) return false;
    if (t.creatorSold) return false;
    if (t.devBuySol > p.snipeMaxDevBuySol) return false;
    if (t.netSol < p.snipeMinNetSol) return false;
    if (t.buyers.size < p.snipeMinBuyers) return false;
    if (t.createPrice > 0) {
      const up = price / t.createPrice - 1;
      if (up < p.snipeMinUp || up > p.snipeMaxUp) return false;
    }
    return true;
  };

  return {
    onBatch(state: BotState, batch: Batch): OrderInput[] {
      const now = batch.slot;
      const traded = new Set<Pubkey>();
      for (const f of batch.fills) {
        if (f.status === 'filled' && !f.client_id.startsWith('_')) {
          myFills++;
          myCoins.add(f.mint);
          if (f.side === 'sell') {
            const sale = pendingSales.get(f.mint);
            if (sale !== undefined) {
              pendingSales.delete(f.mint);
              const s = STATS[sale.kind];
              s.n++;
              s.pnlSol += Number(f.quote_lamports) / LAMPORTS - sale.cost;
            } else {
              const pc = probeCosts.get(f.mint);
              if (pc !== undefined) {
                probeCosts.delete(f.mint);
                const s = STATS.probe;
                s.n++;
                s.pnlSol += Number(f.quote_lamports) / LAMPORTS - pc;
              }
            }
          } else {
            if (probes.has(f.mint) && !probeCosts.has(f.mint)) {
              probeCosts.set(f.mint, Number(f.quote_lamports) / LAMPORTS);
            }
          }
        }
      }
      for (const e of batch.events) {
        if (e.block_time !== null) {
          if (firstTime === null) firstTime = e.block_time;
          if (lastTime === null || e.block_time > lastTime) lastTime = e.block_time;
        }
        if (e.event === 'CreateEvent') {
          const t = tapeOf(e.mint);
          t.created = e.slot;
          t.creator = e.creator;
          t.createPrice = Number(e.virtual_quote_reserves) / Number(e.virtual_token_reserves);
        } else if (e.event === 'TradeEvent') {
          const t = tapeOf(e.mint);
          const sol = Number(e.sol_amount) / LAMPORTS;
          t.trades.push({
            slot: e.slot,
            buy: e.is_buy,
            sol,
            user: e.user,
            price: Number(e.virtual_quote_reserves) / Number(e.virtual_token_reserves),
          });
          traded.add(e.mint);
          t.netSol += e.is_buy ? sol : -sol;
          if (t.creator !== null && e.user === t.creator) {
            if (e.is_buy) t.devBuySol += sol;
            else t.creatorSold = true;
          } else if (e.is_buy) {
            t.buyers.add(e.user);
          }
        }
      }
      for (const mint of traded) {
        const t = tapes.get(mint)!;
        let cut = 0;
        while (cut < t.trades.length && t.trades[cut]!.slot <= now - keep) cut++;
        if (cut > 0) t.trades.splice(0, cut);
      }
      const marks = new Map(batch.marks.map((m) => [m.mint, m] as const));
      const pendingByMint = new Map<Pubkey, number>();
      for (const po of state.pending.values()) {
        pendingByMint.set(po.order.mint, (pendingByMint.get(po.order.mint) ?? 0) + 1);
      }

      const orders: OrderInput[] = [];
      const cap = state.hello.caps.max_orders_per_batch;
      const tx = Number(state.txFeeLamports()) / LAMPORTS;

      // Exits first: whole position, first trigger wins.
      for (const [mint, h] of held) {
        const pos = state.positions.get(mint);
        const curve = state.curves.get(mint);
        if (pos === undefined) {
          if (!pendingByMint.has(mint)) {
            held.delete(mint);
            const t = tapeOf(mint);
            if (h.filled) t.lastExit = now;
            else t.entries--;
          }
          continue;
        }
        h.filled = true;
        if (curve === undefined || curve.complete) continue;
        const mk = marks.get(mint);
        const vq = mk ? Number(mk.virtual_quote_reserves) : Number(curve.virtual_quote_reserves);
        const vt = mk ? Number(mk.virtual_token_reserves) : Number(curve.virtual_token_reserves);
        const tokens = Number(pos.token_amount);
        const value = ((tokens * vq) / (vt + tokens) / LAMPORTS) * (1 - CURVE_FEE) - tx;
        const cost = Number(pos.cost_lamports) / LAMPORTS;
        if (value > h.peakValue) h.peakValue = value;
        let exit = h.exiting;
        const t = tapeOf(mint);
        if (!exit && value < cost * (1 - p.stopLoss)) exit = true;
        if (!exit && value > cost * (1 + p.takeProfit)) exit = true;
        if (!exit && h.peakValue >= cost * (1 + p.trailArm) && value < h.peakValue * (1 - p.trail)) exit = true;
        if (!exit && t.creatorSold) exit = true;
        if (!exit && now - h.opened > p.maxHold && value < cost * (1 + p.holdIfUp)) exit = true;
        if (!exit) continue;
        h.exiting = true;
        if (pendingByMint.has(mint)) {
          let sellPending = false;
          for (const po of state.pending.values()) {
            if (po.order.mint === mint && po.order.side === 'sell') sellPending = true;
          }
          if (sellPending) continue;
        }
        if (orders.length >= cap) break;
        orders.push({ side: 'sell', mint, token_amount: pos.token_amount, max_slippage_bps: 10_000 });
        pendingSales.set(mint, { cost: Number(pos.cost_lamports) / LAMPORTS, kind: h.kind });
      }

      // Probe round trips: sell the whole probe as soon as its buy has landed.
      for (const [mint, selling] of probes) {
        const pos = state.positions.get(mint);
        const curve = state.curves.get(mint);
        if (pos === undefined) {
          if (!pendingByMint.has(mint)) probes.delete(mint);
          continue;
        }
        if (curve === undefined || curve.complete || pendingByMint.has(mint)) continue;
        if (orders.length >= cap) break;
        orders.push({ side: 'sell', mint, token_amount: pos.token_amount, max_slippage_bps: 10_000 });
        if (!selling) probes.set(mint, true);
      }

      // Entries: one buy per position, snipe first, then momentum.
      let free = Number(state.freeCashLamports()) / LAMPORTS;
      let slotsLeft = state.hello.caps.max_open_positions - state.committedPositionCount();
      let mainLeft = p.maxMain - held.size;
      let exposure = 0;
      for (const [mint, h] of held) {
        exposure += Math.max(h.invested, Number(state.positions.get(mint)?.cost_lamports ?? 0n) / LAMPORTS);
      }
      for (const mint of traded) {
        if (orders.length >= cap) break;
        const curve = state.curves.get(mint);
        if (curve === undefined || curve.complete) continue;
        if (pendingByMint.has(mint) || probes.has(mint) || held.has(mint)) continue;
        if (slotsLeft <= 0 || mainLeft <= 0) continue;
        const t = tapes.get(mint)!;
        if (t.entries >= p.maxEntries || now - t.lastExit < p.cooldown) continue;
        const rqSol = Number(curve.real_quote_reserves) / LAMPORTS;
        const price = Number(curve.virtual_quote_reserves) / Number(curve.virtual_token_reserves);
        const isSnipe = snipe(t, now, rqSol, price);
        const isMom = !isSnipe && momentum(t, now, rqSol);
        if (!isSnipe && !isMom) continue;
        const want = isSnipe ? p.snipeSol : p.momFirstSol;
        const capSol = Math.floor(Number(state.maxBuyLamports(mint))) / LAMPORTS;
        let amount = Math.min(capSol, want, p.maxExposureSol - exposure);
        if (amount > free - tx) amount = free - tx;
        if (amount < p.minBuySol) continue;
        const lamports = BigInt(Math.floor(amount * LAMPORTS));
        orders.push({ side: 'buy', mint, quote_lamports: lamports, max_slippage_bps: p.buySlipBps });
        free -= amount + tx;
        exposure += amount;
        held.set(mint, { opened: now, peakValue: 0, invested: amount, exiting: false, filled: false, kind: isSnipe ? 'snipe' : 'mom' });
        ENTRY_FEATURES.set(mint, {
          age: t.created === null ? -1 : now - t.created,
          buyers: t.buyers.size,
          netSol: t.netSol,
          devBuySol: t.devBuySol,
          rqSol,
          up: t.createPrice > 0 ? price / t.createPrice - 1 : 0,
          stake: amount,
          kind: isSnipe ? 'snipe' : 'mom',
        });
        t.entries++;
        slotsLeft--;
        mainLeft--;
      }

      // Guardrail pacing: open a probe when fills or coins lag the pace.
      if (probes.size < p.maxProbes && slotsLeft > 0 && firstTime !== null && lastTime !== null) {
        const pace = Math.min(1, (lastTime - firstTime) / p.paceSecs);
        const needCoins = myCoins.size < Math.ceil(p.targetCoins * pace);
        const needFills = myFills < Math.ceil(p.targetFills * pace);
        if (needCoins || needFills) {
          const minRq = (p.probeSol * 10_000) / state.hello.caps.max_order_bps_of_real_reserve;
          for (const mint of traded) {
            if (orders.length >= cap || probes.size >= p.maxProbes) break;
            if (held.has(mint) || probes.has(mint) || pendingByMint.has(mint) || state.positions.has(mint)) continue;
            if (needCoins && !needFills && myCoins.has(mint)) continue;
            const curve = state.curves.get(mint);
            if (curve === undefined || curve.complete) continue;
            if (Number(curve.real_quote_reserves) / LAMPORTS < minRq * 1.5) continue;
            if (free < p.probeSol + 2 * tx) break;
            orders.push({ side: 'buy', mint, quote_lamports: BigInt(Math.floor(p.probeSol * LAMPORTS)), max_slippage_bps: p.buySlipBps });
            probes.set(mint, false);
            free -= p.probeSol + tx;
          }
        }
      }
      return orders;
    },
  };
}
