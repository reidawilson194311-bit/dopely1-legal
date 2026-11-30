import { Desk } from '../desk.js';
import { insert, update } from '../db.js';
import { cents } from '../fees.js';
import { money } from '../report.js';
import { sizeTicket } from '../seats/executor.js';
import { decideExit } from '../seats/risk.js';
import { scanSymbol, scoreSymbol } from './strategy.js';

const MIN = 60_000;
const QTY_SCALE = 9; // quantities are stored as integers of 1e-9, so the shared code can do exact maths on them

/**
 * The same desk for liquid markets: major crypto on Coinbase data, or US
 * stocks on an Alpaca paper account. The Chief, the night, the cash, the
 * report and Telegram are the memecoin desk's; what changes is where symbols
 * come from, how they are judged, and how a fill happens (`sources.market`).
 */
export class LiquidDesk extends Desk {
  constructor(opts) {
    super(opts);
    this.symbols = [];
    this.lastUniverse = 0;
  }

  /** The universe instead of a pool feed: which symbols are liquid enough to look at. */
  async pollFeed() {
    if (!this.night) return 0;
    const s = this.settings;
    const now = this.now();
    if (this.symbols.length && now - this.lastUniverse < s.UNIVERSE_EVERY_MIN * MIN) return 0;
    let list;
    try {
      list = await this.sources.market.universe();
    } catch {
      return 0;
    }
    this.lastUniverse = now;
    this.symbols = list;
    const venue = this.market.venue;
    for (const sym of list) {
      this.db
        .prepare('INSERT OR IGNORE INTO pools (night_id, pool, mint, dex, name, created_at, seen_at) VALUES (?, ?, ?, ?, ?, NULL, ?)')
        .run(this.night.id, sym, sym, venue, sym, now);
      this.db
        .prepare('INSERT OR IGNORE INTO watch (night_id, mint, symbol, first_seen, next_check) VALUES (?, ?, ?, ?, ?)')
        .run(this.night.id, sym, sym, now, now);
    }
    return list.length;
  }

  get market() {
    return this.rawMarket;
  }

  /** Every symbol, every scan: bars and quotes in one go, then Scanner, Analyst, maybe Executor. */
  async scanDue() {
    if (!this.night || !this.symbols.length) return;
    const s = this.settings;
    const nid = this.night.id;
    const symbols = this.symbols;
    let bars;
    let quotes;
    try {
      bars = await this.sources.market.bars(symbols);
      quotes = await this.sources.market.quotes(symbols);
    } catch {
      return;
    }
    const now = this.now();
    const passes = [];
    for (const sym of symbols) {
      const b = bars.get(sym) || [];
      const q = quotes.get(sym);
      const kill = scanSymbol({ bars: b, quote: q, now }, s);
      const w = this.db.prepare('SELECT * FROM watch WHERE night_id = ? AND mint = ?').get(nid, sym);
      if (kill) {
        update(this.db, 'watch', { night_id: nid, mint: sym }, { checks: (w?.checks || 0) + 1, last_seat: 'scanner', last_reason: kill });
        continue;
      }
      const a = scoreSymbol({ bars: b, quote: q }, s);
      insert(this.db, 'scores', {
        night_id: nid, at: now, mint: sym, symbol: sym, score: a.score, ...a.parts,
        pass: a.pass, weakest: a.weakest, reason: a.reason,
      });
      update(this.db, 'watch', { night_id: nid, mint: sym }, {
        checks: (w?.checks || 0) + 1, last_seat: 'analyst', last_reason: a.reason, best_score: Math.max(w?.best_score ?? 0, a.score),
      });
      if (a.pass) passes.push({ sym, a, quote: q });
    }
    passes.sort((x, y) => y.a.score - x.a.score);
    for (const p of passes) {
      // Never buy what is already held.
      const held = this.openTrades().some((t) => t.mint === p.sym);
      const block = held ? 'already held' : this.entryBlock();
      if (block) {
        update(this.db, 'watch', { night_id: nid, mint: p.sym }, { last_seat: 'executor', last_reason: `${p.a.reason} · not entered: ${block}` });
        continue;
      }
      await this.enter(p);
    }
  }

  async enter({ sym, a }) {
    const s = this.settings;
    const nid = this.night.id;
    const cash = this.cash();
    // The pool-share cap becomes a cap on the last hour's dollar volume.
    const { ticket } = sizeTicket({ freeStack: cash, liqUsd: a.hourUsd }, s);
    const skip = (why) => {
      update(this.db, 'watch', { night_id: nid, mint: sym }, { last_seat: 'executor', last_reason: why });
      this.event('executor', `skip ${sym}: ${why}`);
    };
    if (ticket < s.MIN_TICKET_USD) return skip(`ticket ${money(ticket)} < ${money(s.MIN_TICKET_USD)}`);
    let fill;
    try {
      fill = await this.sources.market.buy(sym, ticket);
    } catch (err) {
      return skip(`error: ${err.message}`);
    }
    if (!fill.filled) return skip(fill.reason);
    // Once a fill has happened it is recorded, whatever changed meanwhile.
    const spent = fill.spent ?? ticket;
    const id = insert(this.db, 'trades', {
      night_id: nid,
      mint: sym,
      symbol: sym,
      pair: this.market.venue,
      score: a.score,
      weakest: a.weakest,
      opened_at: this.now(),
      ticket_usd: spent,
      pct_of_stack: cents((spent / cash) * 100),
      buy_fee_usd: fill.fee,
      swap_usd: cents(spent - fill.fee),
      tokens_raw: String(Math.round(fill.qty * 10 ** QTY_SCALE)),
      decimals: QTY_SCALE,
      fill_price: fill.price,
      impact_bps: 0,
      peak_price: fill.price,
      last_price: fill.price,
    });
    update(this.db, 'watch', { night_id: nid, mint: sym }, { status: 'bought', last_seat: 'executor', last_reason: `bought, trade ${id}` });
    const msg = `bought ${sym} · ${money(spent)} (${Math.round((spent / cash) * 100)}% of ${money(cash)}) at ${fmtPrice(fill.price)} · score ${a.score} · fee ${money(fill.fee)}`;
    this.event('executor', msg);
    this.notify(msg);
  }

  /** RISK: stop, trail, and a time limit, on the live price every few seconds. */
  async riskTick() {
    if (!this.night) return;
    const s = this.settings;
    const open = this.openTrades();
    if (!open.length) return;
    let quotes = null;
    try {
      quotes = await this.sources.market.quotes([...new Set(open.map((t) => t.mint))]);
    } catch {
      /* counted as a miss below */
    }
    for (const t of open) {
      const price = quotes?.get(t.mint)?.last;
      if (!(price > 0)) {
        const misses = t.misses + 1;
        update(this.db, 'trades', { id: t.id }, { misses });
        if (misses >= 3) await this.close(t, 'nodata', t.last_price);
        continue;
      }
      insert(this.db, 'ticks', { trade_id: t.id, at: this.now(), price });
      const d = decideExit({ fill: t.fill_price, peak: t.peak_price }, price, s);
      update(this.db, 'trades', { id: t.id }, { peak_price: d.peak, last_price: price, misses: 0 });
      const tooLong = this.now() - t.opened_at >= s.MAX_HOLD_MIN * MIN;
      if (d.action !== 'hold') await this.close({ ...t, peak_price: d.peak }, d.action, price);
      else if (tooLong) await this.close({ ...t, peak_price: d.peak }, 'time', price);
      else if (t.no_route_since) await this.close(t, t.rule || 'retry', price);
    }
  }

  async sellPosition(t) {
    const qty = Number(BigInt(t.tokens_raw)) / 10 ** t.decimals;
    const r = await this.sources.market.sell(t.mint, qty);
    if (!r.sold) return { sold: false, reason: r.reason };
    return { sold: true, proceeds: r.proceeds, grossUsd: r.gross, sellFee: r.fee, exitPrice: r.price };
  }

  heartbeat() {
    const id = this.night.id;
    const one = (sql) => this.db.prepare(sql).get(id).c;
    const scored = one('SELECT COUNT(*) AS c FROM scores WHERE night_id = ?');
    const passed = one('SELECT COUNT(*) AS c FROM scores WHERE night_id = ? AND pass = 1');
    const trades = one('SELECT COUNT(*) AS c FROM trades WHERE night_id = ?');
    return `symbols ${this.symbols.length} · scores ${scored} (${passed} passed) · trades ${trades} · stack ${money(this.cash())} · entries ${this.entryBlock() || 'on'}`;
  }
}

const fmtPrice = (p) => (p >= 100 ? `$${p.toFixed(2)}` : `$${p.toPrecision(5)}`);

/** Build a liquid desk around a market adapter, keeping the raw adapter for its venue name. */
export function liquidDesk({ market, ...opts }) {
  const desk = new LiquidDesk({ ...opts, sources: { market } });
  desk.rawMarket = market;
  return desk;
}
