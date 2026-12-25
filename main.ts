// Fresh-window pump.fun paper bot, revised after local grading: the first
// version pressed adds into mid-depth curves and churned itself to -8.75 SOL
// on the dev window. A forward-return study of the dev data showed momentum
// entries keep working for only ~100 slots and holding for thousands of slots
// loses in every feature bucket; the least-bad bucket was proven coins (old,
// real reserves intact) bought on a dip with short-window net buy flow. So
// this version trades small, never presses, banks/trails/stops tight, exits
// stale positions within hundreds of slots, and only relaxes its filters if
// the 20-coin round-trip guardrail pace falls behind. Every rule is a ratio
// or flow threshold, nothing is fitted to a specific dev coin.
import { runBot } from './vendor/makefun-bot.ts';
import type { Batch, BotState, OrderInput } from './vendor/makefun-bot.ts';

const SOL = 1_000_000_000;
const CFG = {
  minRealSol: 8, // proven curve: real SOL depth to enter and exit cheaply
  maxRealSol: 95,
  minTrades: 40,
  minAgeSlots: 4000, // survived ~27 minutes: not a fresh bundle pump
  trendSlots: 100, // short-window uptick only; longer momentum mean-reverts
  trendMin: 1.015,
  trendMax: 1.6,
  peakSlots: 2400,
  dipLo: 0.8, // at most 20% below the recent peak: a dip, not a collapse
  dipHi: 1.0,
  flowSlots: 100,
  flowNetMinSol: 0.4,
  flowBuyShareMin: 0.6,
  minUsers: 2,
  firstBuySol: 0.12, // small: exit impact and fees punish size on these curves
  cashReserveShare: 0.02,
  bank1At: 1.18,
  bank1Share: 0.5,
  bank2At: 1.45,
  bank2Share: 0.6,
  trailArmAt: 1.08,
  trailDrop: 0.94, // once up 8%, exit 6% under the post-entry peak: let winners run past fees
  stopAt: 0.93,
  flowExitSol: -1.0, // net flow over 300 slots
  drainRealSol: 6,
  staleSlots: 350,
  staleRatio: 1.01,
  maxHoldSlots: 450,
  cooldownSlots: 6000,
  buySlippageBps: 600,
  sellSlippageBps: 900,
};

interface MintView {
  firstSlot: number;
  trades: number;
  samples: Array<[number, number]>; // [slot, price] on trades, pruned
  flow: Array<[number, number, number, string]>; // [slot, signedSol, buySol, user], pruned
}

interface HeldMeta {
  sinceSlot: number;
  peak: number;
  banked: number; // stages done
  lastBuySlot: number;
  spentSol: number;
}

const views = new Map<string, MintView>();
const held = new Map<string, HeldMeta>();
const cooldownUntil = new Map<string, number>();
const tradedMints = new Set<string>();
let lastBuySlot = -1;
let startSlot = -1;

function priceOf(state: BotState, mint: string): number {
  const c = state.curves.get(mint);
  if (!c || c.virtual_token_reserves === 0n) return 0;
  return Number(c.virtual_quote_reserves) / Number(c.virtual_token_reserves);
}

function realSol(state: BotState, mint: string): number {
  const c = state.curves.get(mint);
  return c ? Number(c.real_quote_reserves) / SOL : 0;
}

function ingest(batch: Batch): Set<string> {
  const touched = new Set<string>();
  for (const e of batch.events) {
    if (e.event === 'CreateEvent') {
      if (!views.has(e.mint)) views.set(e.mint, { firstSlot: batch.slot, trades: 0, samples: [], flow: [] });
      continue;
    }
    if (e.event !== 'TradeEvent') continue;
    let v = views.get(e.mint);
    if (!v) {
      v = { firstSlot: batch.slot, trades: 0, samples: [], flow: [] };
      views.set(e.mint, v);
    }
    v.trades += 1;
    const vt = Number(e.virtual_token_reserves);
    if (vt > 0) {
      const p = Number(e.virtual_quote_reserves) / vt;
      const last = v.samples[v.samples.length - 1];
      if (!last || last[0] !== batch.slot) v.samples.push([batch.slot, p]);
      else last[1] = p;
    }
    const amt = Number(e.quote_amount) / SOL;
    v.flow.push([batch.slot, e.is_buy ? amt : -amt, e.is_buy ? amt : 0, e.user]);
    touched.add(e.mint);
    const cut = batch.slot - CFG.peakSlots - 50;
    while (v.samples.length && v.samples[0][0] < cut) v.samples.shift();
    while (v.flow.length && v.flow[0][0] < cut) v.flow.shift();
  }
  return touched;
}

function priceAgo(v: MintView, slot: number, back: number): number {
  let best = 0;
  for (const [s, p] of v.samples) {
    if (s <= slot - back) best = p;
    else break;
  }
  return best;
}

function recentPeak(v: MintView, slot: number, back: number): number {
  let peak = 0;
  for (const [s, p] of v.samples) if (s >= slot - back && p > peak) peak = p;
  return peak;
}

function flowStats(v: MintView, slot: number, back: number): { net: number; buyShare: number; users: number } {
  let net = 0;
  let buy = 0;
  let sell = 0;
  const users = new Set<string>();
  for (const [s, signed, b, user] of v.flow) {
    if (s < slot - back) continue;
    net += signed;
    buy += b;
    users.add(user);
    if (signed < 0) sell += -signed;
  }
  const total = buy + sell;
  return { net, buyShare: total > 0 ? buy / total : 0, users: users.size };
}

function pendingMints(state: BotState): Set<string> {
  const out = new Set<string>();
  for (const p of state.pending.values()) out.add(p.order.mint);
  return out;
}

function signalScore(state: BotState, mint: string, slot: number, relaxed: boolean): number {
  const v = views.get(mint);
  const curve = state.curves.get(mint);
  if (!v || !curve || curve.complete) return -1;
  const real = realSol(state, mint);
  if (real < (relaxed ? 8 : CFG.minRealSol) || real > CFG.maxRealSol) return -1;
  if (v.trades < CFG.minTrades || slot - v.firstSlot < (relaxed ? 1500 : CFG.minAgeSlots)) return -1;
  const p = priceOf(state, mint);
  if (p <= 0) return -1;
  const ago = priceAgo(v, slot, CFG.trendSlots);
  if (ago <= 0) return -1;
  const trend = p / ago;
  if (trend < CFG.trendMin || trend > CFG.trendMax) return -1;
  const peak = recentPeak(v, slot, CFG.peakSlots);
  if (peak <= 0) return -1;
  const dip = p / peak;
  if (dip < CFG.dipLo || dip > CFG.dipHi) return -1;
  const flow = flowStats(v, slot, CFG.flowSlots);
  if (flow.net < (relaxed ? 0.15 : CFG.flowNetMinSol)) return -1;
  if (flow.buyShare < CFG.flowBuyShareMin || flow.users < CFG.minUsers) return -1;
  // Rank: flow strength first, then depth.
  return flow.net + real / 40;
}

function exits(state: BotState, batch: Batch, pending: Set<string>): OrderInput[] {
  const orders: OrderInput[] = [];
  for (const [mint, pos] of state.positions) {
    let meta = held.get(mint);
    const p = priceOf(state, mint);
    if (!meta) {
      meta = { sinceSlot: batch.slot, peak: p, banked: 0, lastBuySlot: batch.slot, spentSol: Number(pos.cost_lamports) / SOL };
      held.set(mint, meta);
    }
    if (p > meta.peak) meta.peak = p;
    if (pending.has(mint) || p <= 0 || pos.token_amount === 0n) continue;
    const avg = Number(pos.cost_lamports) / Number(pos.token_amount);
    if (avg <= 0) continue;
    const ratio = p / avg;
    const age = batch.slot - meta.sinceSlot;
    const flow = flowStats(views.get(mint) ?? { firstSlot: 0, trades: 0, samples: [], flow: [] }, batch.slot, 300);
    let share = 0;
    if (ratio <= CFG.stopAt) share = 1;
    else if (meta.peak / avg >= CFG.trailArmAt && p <= meta.peak * CFG.trailDrop) share = 1;
    else if (flow.net <= CFG.flowExitSol && ratio < 1) share = 1;
    else if (realSol(state, mint) < CFG.drainRealSol) share = 1;
    else if (age > CFG.maxHoldSlots) share = 1;
    else if (age > CFG.staleSlots && ratio < CFG.staleRatio) share = 1;
    else if (meta.banked === 0 && ratio >= CFG.bank1At) share = CFG.bank1Share;
    else if (meta.banked === 1 && ratio >= CFG.bank2At) share = CFG.bank2Share;
    if (share <= 0) continue;
    const tokens = share >= 1 ? pos.token_amount : (pos.token_amount * BigInt(Math.round(share * 100))) / 100n;
    if (tokens <= 0n) continue;
    if (share >= 1) {
      held.delete(mint);
      cooldownUntil.set(mint, batch.slot + CFG.cooldownSlots);
    } else {
      meta.banked += 1;
    }
    orders.push({ side: 'sell', mint, token_amount: tokens, max_slippage_bps: CFG.sellSlippageBps });
  }
  // Forget meta for positions the harness closed (complete / flattened).
  for (const mint of [...held.keys()]) {
    if (!state.positions.has(mint) && !pending.has(mint)) held.delete(mint);
  }
  return orders;
}

function entries(state: BotState, batch: Batch, pending: Set<string>, sellCount: number, touched: Set<string>): OrderInput[] {
  const orders: OrderInput[] = [];
  const slot = batch.slot;
  const cashSol = Number(state.freeCashLamports()) / SOL;
  const capitalSol = Number(state.hello.capital.lamports) / SOL;
  const spendable = cashSol - capitalSol * CFG.cashReserveShare;
  if (spendable <= 0.05) return orders;
  // Guardrail pace: the final window is 24h (~216k slots) and needs round
  // trips on 20+ coins. Only loosen if clearly behind that pace.
  const elapsed = slot - startSlot;
  const relaxed = (elapsed > 90_000 && tradedMints.size < 10) || (elapsed > 150_000 && tradedMints.size < 17);

  const tryBuy = (mint: string, wantSol: number): boolean => {
    const capSol = Number(state.maxBuyLamports(mint)) / SOL;
    const size = Math.min(wantSol, capSol * 0.98, spendable - orders.length * 0.01);
    if (size < 0.02) return false; // below this, fees eat the trade
    orders.push({
      side: 'buy',
      mint,
      quote_lamports: BigInt(Math.floor(size * SOL)),
      max_slippage_bps: CFG.buySlippageBps,
    });
    pending.add(mint);
    lastBuySlot = slot;
    tradedMints.add(mint);
    const meta = held.get(mint);
    if (meta) {
      meta.lastBuySlot = slot;
      meta.spentSol += size;
    } else {
      held.set(mint, { sinceSlot: slot, peak: priceOf(state, mint), banked: 0, lastBuySlot: slot, spentSol: size });
    }
    return true;
  };

  // No press adds: local trials showed pyramiding raised average cost into
  // the reversal and turned a near-flat book deeply negative. One small
  // position per signal, best signal first, only on coins trading this batch.
  const room = state.hello.caps.max_open_positions - state.committedPositionCount();
  if (room > 0) {
    const scored: Array<[number, string]> = [];
    for (const mint of touched) {
      if (state.positions.has(mint) || pending.has(mint)) continue;
      if ((cooldownUntil.get(mint) ?? 0) > slot) continue;
      const s = signalScore(state, mint, slot, relaxed);
      if (s >= 0) scored.push([s, mint]);
    }
    scored.sort((a, b) => b[0] - a[0]);
    let opened = 0;
    for (const [, mint] of scored) {
      if (opened >= Math.min(room, 2) || orders.length + sellCount >= 8) break;
      if (tryBuy(mint, CFG.firstBuySol)) opened += 1;
    }
  }
  return orders;
}

await runBot({
  onBatch(state, batch) {
    if (startSlot < 0) startSlot = batch.slot;
    const touched = ingest(batch);
    const pending = pendingMints(state);
    const sells = exits(state, batch, pending);
    for (const o of sells) pending.add(o.mint);
    const buys = entries(state, batch, pending, sells.length, touched);
    return [...sells, ...buys].slice(0, state.hello.caps.max_orders_per_batch);
  },
});
