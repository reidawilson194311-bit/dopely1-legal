import { writeFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { scanCoin } from './seats/scanner.js';
import { scoreCoin } from './seats/analyst.js';
import { sizeTicket, paperBuy, paperSell } from './seats/executor.js';
import { decideExit } from './seats/risk.js';
import { insert, update } from './db.js';
import { cents } from './fees.js';
import { buildReport, money, hhmm } from './report.js';
import { TUNABLE } from './settings.js';

const MIN = 60_000;

/**
 * The night window ("23:45-06:30", local time) that contains `now`, or the
 * next one if `now` is outside every window.
 */
export function windowAround(now, spec) {
  const [a, b] = spec.split('-');
  const toMin = (t) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5));
  let dur = toMin(b) - toMin(a);
  if (dur <= 0) dur += 24 * 60;
  for (const dayOffset of [-1, 0, 1]) {
    const d = new Date(now);
    d.setDate(d.getDate() + dayOffset);
    d.setHours(Number(a.slice(0, 2)), Number(a.slice(3, 5)), 0, 0);
    const start = d.getTime();
    const end = start + dur * MIN;
    if (end > now) return { start, end };
  }
  throw new Error('unreachable');
}

/** Wraps each source so every call reports success or failure to the Chief. */
function instrument(sources, onOk, onFail) {
  const out = {};
  for (const [name, client] of Object.entries(sources)) {
    out[name] = {};
    for (const [fn, impl] of Object.entries(client)) {
      if (typeof impl !== 'function') continue;
      out[name][fn] = async (...args) => {
        try {
          const r = await impl.apply(client, args);
          onOk(name);
          return r;
        } catch (err) {
          onFail(name, err);
          throw err;
        }
      };
    }
  }
  return out;
}

const SOURCE_NAMES = { gecko: 'geckoterminal', dex: 'dexscreener', rpc: 'rpc', jupiter: 'jupiter' };
const sourceName = (key) => SOURCE_NAMES[key] || key;

/**
 * The desk: the Chief's loop around the four seats, on one night's paper stack.
 * CHIEF never opens, sizes or closes anything. It runs the clock, watches the
 * data sources, asks at the goal, and writes the report from the db.
 */
export class Desk {
  constructor({ db, sources, settings, holdersSource = null, clock = Date.now, send = null, log = console.log, reportDir = null, name = 'meme' }) {
    this.name = name;
    this.tag = name.toUpperCase();
    this.db = db;
    this.settings = settings;
    this.holdersSource = holdersSource;
    this.now = clock;
    this.send = send;
    this.log = log;
    this.reportDir = reportDir;
    this.fails = {};
    this.down = new Set();
    this.sources = instrument(
      sources,
      (name) => this.sourceOk(name),
      (name, err) => this.sourceFail(name, err),
    );
    this.night = null;
    this.lastNotify = 0;
    this.endRule = 'night end';
  }

  // ── night lifecycle ──────────────────────────────────────────────────────

  startNight({ windowStart, windowEnd, reportAt }) {
    const s = this.settings;
    const id = insert(this.db, 'nights', {
      started_at: this.now(),
      window_start: windowStart,
      window_end: windowEnd,
      report_at: reportAt,
      start_stack: s.START_STACK_USD,
      desk: this.name,
      holders_source: this.holdersSource || 'n/a',
      settings_json: JSON.stringify(s),
    });
    this.loadNight(id);
    this.event('night', `night ${id}: entries ${hhmm(windowStart)} -> ${hhmm(windowEnd)}, report ${hhmm(reportAt)}, stack ${money(s.START_STACK_USD)}, PAPER`);
    return id;
  }

  /** Pick a night back up after a restart. Returns false when there is nothing to resume. */
  resume() {
    const row = this.db.prepare('SELECT id FROM nights WHERE ended_at IS NULL ORDER BY id DESC LIMIT 1').get();
    if (!row) return false;
    this.loadNight(row.id);
    this.event('night', `night ${row.id} resumed`);
    return true;
  }

  loadNight(id) {
    const n = this.db.prepare('SELECT * FROM nights WHERE id = ?').get(id);
    this.night = {
      id,
      windowStart: n.window_start,
      windowEnd: n.window_end,
      reportAt: n.report_at,
      startStack: n.start_stack,
      opened: false,
      closed: false,
    };
    this.cache = { mint: new Map(), holders: new Map() };
    this.paused = false;
    this.goalHold = false;
    this.goalAsked = false;
    this.cooldownUntil = 0;
    // Rebuild the stop streak from the log, so a restart cannot reset it.
    const recent = this.db
      .prepare("SELECT rule FROM trades WHERE night_id = ? AND status = 'closed' ORDER BY closed_at DESC LIMIT 20")
      .all(id);
    this.stopStreak = 0;
    for (const t of recent) {
      if (t.rule !== 'stop') break;
      this.stopStreak++;
    }
  }

  /** Cash not tied up in a position: the start, less what is open, plus what closed trades made or lost. */
  cash() {
    const r = this.db
      .prepare(
        `SELECT COALESCE(SUM(CASE WHEN status = 'open' THEN ticket_usd ELSE 0 END), 0) AS open,
                COALESCE(SUM(CASE WHEN status = 'closed' THEN pnl_usd ELSE 0 END), 0) AS pnl
         FROM trades WHERE night_id = ?`,
      )
      .get(this.night.id);
    return cents(this.night.startStack - r.open + r.pnl);
  }

  openTrades() {
    return this.db.prepare("SELECT * FROM trades WHERE night_id = ? AND status = 'open' ORDER BY opened_at").all(this.night.id);
  }

  /** Why no new entry may open right now, or null when one may. */
  entryBlock(now = this.now()) {
    const n = this.night;
    if (!n) return 'no night';
    if (now < n.windowStart || now >= n.windowEnd) return 'outside window';
    if (this.paused) return 'paused';
    if (this.goalHold) return `goal ${this.settings.GOAL_X}x, waiting for yes`;
    if (now < this.cooldownUntil) return 'cooldown';
    if (this.down.size) return `source down: ${[...this.down].join(', ')}`;
    if (this.openTrades().length >= this.settings.MAX_OPEN) return 'slot busy';
    return null;
  }

  // ── chief: sources, messages, events ────────────────────────────────────

  sourceOk(key) {
    const name = sourceName(key);
    this.fails[name] = 0;
    if (this.down.delete(name)) this.notify(`${name} answering again, entries back on`, { urgent: true });
  }

  sourceFail(key, err) {
    const name = sourceName(key);
    this.fails[name] = (this.fails[name] || 0) + 1;
    this.event('source', `${name} failed (${this.fails[name]} in a row): ${err.message}`);
    if (this.fails[name] >= 3 && !this.down.has(name)) {
      this.down.add(name);
      this.notify(`${name} failed 3 calls in a row. No new entries until it answers. Risk keeps closing.`, { urgent: true });
    }
  }

  event(kind, msg) {
    insert(this.db, 'events', { night_id: this.night?.id ?? null, at: this.now(), kind, msg });
    this.log(`${hhmm(this.now())} ${this.tag} [${kind}] ${msg}`);
  }

  /**
   * Telegram, at most once per 10 minutes, except for what the article lets
   * through: the goal question, a source down, a stop that filled far worse
   * than its level, and the report.
   */
  notify(msg, { urgent = false } = {}) {
    const now = this.now();
    if (!this.send) return;
    if (!urgent && now - this.lastNotify < 10 * MIN) return;
    this.lastNotify = now;
    Promise.resolve(this.send(msg)).catch((err) => this.log(`telegram send failed: ${err.message}`));
  }

  // ── 1. feed ───────────────────────────────────────────────────────────────

  async pollFeed() {
    if (!this.night) return 0;
    const now = this.now();
    let added = 0;
    for (let page = 1; page <= this.settings.FEED_PAGES; page++) {
      let pools;
      try {
        pools = await this.sources.gecko.newPools(page);
      } catch {
        return added; // sourceFail already logged it
      }
      for (const p of pools) {
        if (!p.pool || !p.mint) continue;
        const r = this.db
          .prepare(
            'INSERT OR IGNORE INTO pools (night_id, pool, mint, dex, name, created_at, seen_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
          )
          .run(this.night.id, p.pool, p.mint, p.dex, p.name, p.createdAt, now);
        if (!r.changes) continue;
        added++;
        const w = this.db.prepare('SELECT status, first_seen FROM watch WHERE night_id = ? AND mint = ?').get(this.night.id, p.mint);
        if (!w) {
          insert(this.db, 'watch', { night_id: this.night.id, mint: p.mint, first_seen: now, next_check: now });
        } else if (w.status === 'dead' && now - w.first_seen < this.settings.WATCH_MAX_MIN * MIN) {
          // A new pool for a coin we gave up on, usually a pump.fun coin
          // graduating to a real AMM. Look again.
          update(this.db, 'watch', { night_id: this.night.id, mint: p.mint }, { status: 'watching', next_check: now });
        }
      }
    }
    return added;
  }

  // ── 2. scan: Scanner, then Analyst, then maybe Executor ─────────────────

  recheckAt(firstSeen, now) {
    const s = this.settings;
    const young = now - firstSeen < s.YOUNG_MIN * MIN;
    return now + (young ? s.RECHECK_YOUNG_MIN : s.RECHECK_OLD_MIN) * MIN;
  }

  async scanDue() {
    if (!this.night) return;
    const s = this.settings;
    const now = this.now();
    const nid = this.night.id;
    this.db
      .prepare("UPDATE watch SET status = 'expired' WHERE night_id = ? AND status = 'watching' AND first_seen < ?")
      .run(nid, now - s.WATCH_MAX_MIN * MIN);
    const due = this.db
      .prepare("SELECT * FROM watch WHERE night_id = ? AND status = 'watching' AND next_check <= ? ORDER BY next_check LIMIT ?")
      .all(nid, now, s.SCAN_MAX_MINTS);
    if (!due.length) return;

    let dex;
    try {
      dex = await this.sources.dex.tokens(due.map((w) => w.mint));
    } catch {
      for (const w of due) update(this.db, 'watch', { night_id: nid, mint: w.mint }, { next_check: now + MIN });
      return;
    }

    const ctx = { sources: this.sources, settings: s, cache: this.cache, holdersSource: this.holdersSource, now: this.now };
    const passes = [];
    for (const w of due) {
      const entry = dex.get(w.mint);
      const liq = entry?.best?.liquidity?.usd || 0;
      const ticketUsd = sizeTicket({ freeStack: this.cash(), liqUsd: liq }, s).ticket || 1;
      const r = await scanCoin({ mint: w.mint, entry, ticketUsd }, ctx);
      const base = { checks: w.checks + 1, symbol: r.data.symbol ?? w.symbol, next_check: this.recheckAt(w.first_seen, now) };

      if (!r.pass) {
        let status = 'watching';
        if (r.permanent) status = 'killed';
        else if (liq < s.WATCH_DROP_LIQ_USD && now - w.first_seen > s.WATCH_DROP_AFTER_MIN * MIN) status = 'dead';
        update(this.db, 'watch', { night_id: nid, mint: w.mint }, { ...base, status, last_seat: 'scanner', last_reason: r.reason });
        continue;
      }

      const ageMin = coinAgeMin(entry, w.first_seen, now);
      const a = scoreCoin({ pair: entry.best, top10Pct: r.data.top10Pct, ageMin }, s);
      insert(this.db, 'scores', {
        night_id: nid, at: now, mint: w.mint, symbol: r.data.symbol, score: a.score, ...a.parts,
        pass: a.pass, weakest: a.weakest, reason: a.reason,
      });
      update(this.db, 'watch', { night_id: nid, mint: w.mint }, {
        ...base, last_seat: 'analyst', last_reason: a.reason, best_score: Math.max(w.best_score ?? 0, a.score),
      });
      if (a.pass) passes.push({ w, entry, r, a });
    }

    passes.sort((x, y) => y.a.score - x.a.score);
    for (const p of passes) {
      const block = this.entryBlock();
      if (block) {
        update(this.db, 'watch', { night_id: nid, mint: p.w.mint }, { last_seat: 'executor', last_reason: `${p.a.reason} · not entered: ${block}` });
        continue;
      }
      await this.enter(p);
    }
  }

  async enter({ w, entry, r, a }) {
    const s = this.settings;
    const nid = this.night.id;
    const cash = this.cash();
    const { ticket, cappedByPool } = sizeTicket({ freeStack: cash, liqUsd: entry.best.liquidity?.usd || 0 }, s);
    const skip = (why) => {
      update(this.db, 'watch', { night_id: nid, mint: w.mint }, { last_seat: 'executor', last_reason: why });
      this.event('executor', `skip ${r.data.symbol}: ${why}`);
    };
    if (ticket < s.MIN_TICKET_USD) return skip(`ticket ${money(ticket)} < ${money(s.MIN_TICKET_USD)}`);

    let fill;
    try {
      fill = await paperBuy({ jupiter: this.sources.jupiter, mint: w.mint, decimals: r.data.decimals, ticket }, s);
    } catch (err) {
      return skip(`error: ${err.message}`);
    }
    if (!fill.filled) return skip(fill.reason);
    const block = this.entryBlock();
    if (block) return skip(block); // something changed while the quote was in flight

    const id = insert(this.db, 'trades', {
      night_id: nid,
      mint: w.mint,
      symbol: r.data.symbol,
      pair: entry.best.pairAddress,
      score: a.score,
      weakest: a.weakest,
      opened_at: this.now(),
      ticket_usd: fill.ticket,
      pct_of_stack: cents((fill.ticket / cash) * 100),
      buy_fee_usd: fill.buyFee,
      swap_usd: fill.swapUsd,
      tokens_raw: fill.tokensRaw,
      decimals: r.data.decimals,
      fill_price: fill.fillPrice,
      impact_bps: fill.impactBps,
      peak_price: fill.fillPrice,
      last_price: fill.fillPrice,
    });
    update(this.db, 'watch', { night_id: nid, mint: w.mint }, { status: 'bought', last_seat: 'executor', last_reason: `bought, trade ${id}` });
    const msg = `bought ${r.data.symbol} · ${money(fill.ticket)} (${Math.round((fill.ticket / cash) * 100)}% of ${money(cash)}${cappedByPool ? ', capped by pool' : ''}) · score ${a.score} · fees ${money(fill.buyFee)} · impact ${fill.impactBps} bps`;
    this.event('executor', msg);
    this.notify(msg);
  }

  // ── 3. risk ───────────────────────────────────────────────────────────────

  async riskTick() {
    if (!this.night) return;
    const open = this.openTrades();
    if (!open.length) return;
    let dex = null;
    try {
      dex = await this.sources.dex.tokens([...new Set(open.map((t) => t.mint))]);
    } catch {
      /* counted as a miss per position below */
    }
    for (const t of open) {
      const price = Number(dex?.get(t.mint)?.best?.priceUsd);
      if (!(price > 0)) {
        const misses = t.misses + 1;
        update(this.db, 'trades', { id: t.id }, { misses });
        if (misses >= 3) await this.close(t, 'nodata', t.last_price);
        continue;
      }
      insert(this.db, 'ticks', { trade_id: t.id, at: this.now(), price });
      const d = decideExit({ fill: t.fill_price, peak: t.peak_price }, price, this.settings);
      update(this.db, 'trades', { id: t.id }, { peak_price: d.peak, last_price: price, misses: 0 });
      if (d.action !== 'hold') await this.close({ ...t, peak_price: d.peak }, d.action, price);
      else if (t.no_route_since) await this.close(t, t.rule || 'retry', price);
    }
  }

  async close(t, rule, triggerPrice) {
    const s = this.settings;
    const now = this.now();
    let sale;
    try {
      sale = await this.sellPosition(t);
    } catch {
      return false; // the source failure is counted; Risk tries again next tick
    }
    if (!sale.sold) {
      const since = t.no_route_since || now;
      if (!t.no_route_since) {
        update(this.db, 'trades', { id: t.id }, { no_route_since: now, rule });
        this.event('risk', `${t.symbol} ${rule} triggered but it cannot be sold right now (${sale.reason}). Retrying every tick.`);
      }
      if (now - since < s.NO_ROUTE_WRITE_OFF_MIN * MIN) return false;
      sale = { proceeds: 0, grossUsd: 0, sellFee: 0, exitPrice: 0 };
      rule = 'no route';
    }
    const pnl = cents(sale.proceeds - t.ticket_usd);
    const pnlPct = Math.round((pnl / t.ticket_usd) * 1000) / 10;
    update(this.db, 'trades', { id: t.id }, {
      status: 'closed', closed_at: now, rule, exit_price: sale.exitPrice, trigger_price: triggerPrice,
      gross_usd: sale.grossUsd, sell_fee_usd: sale.sellFee, proceeds_usd: sale.proceeds, pnl_usd: pnl, pnl_pct: pnlPct,
      peak_price: t.peak_price,
    });
    update(this.db, 'watch', { night_id: this.night.id, mint: t.mint }, { status: 'watching', next_check: now + (s.RECHECK_YOUNG_MIN ?? 5) * MIN });

    const held = Math.round((now - t.opened_at) / MIN);
    const msg = `${rule} ${t.symbol} · in ${money(t.ticket_usd)} · out ${money(sale.proceeds)} · ${pnl >= 0 ? '+' : ''}${money(pnl)} (${pnlPct >= 0 ? '+' : ''}${pnlPct}%) · held ${held}m · stack ${money(this.cash())}`;
    this.event('risk', msg);

    if (rule === 'stop') {
      this.stopStreak++;
      // Fees alone put every stop past STOP_PCT, so judge the fill by price, not by P&L.
      const movePct = Math.round((sale.exitPrice / t.fill_price - 1) * 1000) / 10;
      if (movePct < s.STOP_PCT - 3) this.notify(`stop on ${t.symbol} filled ${movePct}% from entry, worse than ${s.STOP_PCT - 3}% (${money(pnl)} after fees)`, { urgent: true });
      else this.notify(msg);
    } else {
      this.stopStreak = 0;
      this.notify(msg);
    }
    if (this.stopStreak >= s.COOLDOWN_STOPS) {
      this.cooldownUntil = now + s.COOLDOWN_MIN * MIN;
      this.stopStreak = 0;
      this.event('risk', `STREAK ${s.COOLDOWN_STOPS} stops -> cooldown, no entries until ${hhmm(this.cooldownUntil)}`);
    }
    const goal = this.night.startStack * s.GOAL_X;
    if (!this.goalAsked && this.cash() >= goal) {
      this.goalAsked = true;
      this.goalHold = true;
      this.event('chief', `goal ${s.GOAL_X}x reached, entries stopped until "yes"`);
      this.notify(`goal ${s.GOAL_X}× done. keep going?`, { urgent: true });
    }
    return true;
  }

  /** Sell a whole position at a real quote. The memecoin desk sells through Jupiter. */
  sellPosition(t) {
    return paperSell({ jupiter: this.sources.jupiter, mint: t.mint, decimals: t.decimals, tokensRaw: t.tokens_raw }, this.settings);
  }

  // ── 4. chief clock ────────────────────────────────────────────────────────

  async chiefTick() {
    const n = this.night;
    if (!n) return null;
    const now = this.now();
    if (!n.opened && now >= n.windowStart) {
      n.opened = true;
      this.event('chief', 'window open, entries on');
      this.notify('desk online, PAPER. Window open.', { urgent: true });
    }
    if (!n.closed && now >= n.windowEnd) {
      n.closed = true;
      this.event('chief', 'window closed, no new entries. Risk keeps closing.');
    }
    if (now >= n.reportAt) return this.finishNight();
    if (now - (this.lastBeat || 0) >= 5 * MIN) {
      this.lastBeat = now;
      this.log(`${hhmm(now)} ${this.tag} [chief] ${this.heartbeat()}`);
    }
    return null;
  }

  /** Close what is still open at market, then write the report from the db. */
  async finishNight() {
    for (const t of this.openTrades()) {
      let closed = false;
      for (let attempt = 0; attempt < 3 && !closed; attempt++) {
        closed = await this.close(t, this.endRule, t.last_price);
      }
      if (!closed) {
        // No route or no quote at the bell: book it at zero rather than invent a price.
        update(this.db, 'trades', { id: t.id }, {
          status: 'closed', closed_at: this.now(), rule: 'unsellable at night end', proceeds_usd: 0, gross_usd: 0,
          sell_fee_usd: 0, pnl_usd: -t.ticket_usd, pnl_pct: -100, trigger_price: t.last_price,
        });
      }
    }
    const id = this.night.id;
    update(this.db, 'nights', { id }, { ended_at: this.now(), final_stack: this.cash() });
    const report = buildReport(this.db, id);
    update(this.db, 'nights', { id }, { report });
    if (this.reportDir) {
      const file = join(this.reportDir, `${this.name}-night-${id}.txt`);
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(file, report + '\n');
    }
    this.log(`\n${report}\n`);
    this.notify(report, { urgent: true });
    this.night = null;
    return report;
  }

  // ── telegram commands ────────────────────────────────────────────────────

  command(text) {
    const s = this.settings;
    const [cmd, arg] = String(text || '').trim().split(/\s+/);
    const c = (cmd || '').toLowerCase();
    if (c === 'yes' && this.goalHold) {
      this.goalHold = false;
      this.event('chief', 'goal: "yes" received, entries back on');
      return 'ok, entries back on';
    }
    if (!this.night && !['/help', '/start'].includes(c)) return 'no night running';
    const set = (key) => {
      const v = Number(arg);
      const [lo, hi] = TUNABLE[key];
      if (!Number.isFinite(v) || v < lo || v > hi) return `${key} must be a number from ${lo} to ${hi}`;
      const was = s[key];
      s[key] = v;
      this.event('setting', `${key} ${was} -> ${v} (telegram)`);
      return `${key} ${was} -> ${v}`;
    };
    switch (c) {
      case '/status':
        return this.status();
      case '/pause':
        this.paused = true;
        this.event('chief', 'paused by command');
        return 'paused: no new entries, Risk keeps closing';
      case '/resume':
        this.paused = false;
        this.event('chief', 'resumed by command');
        return 'resumed';
      case '/pass':
        return set('ANALYST_PASS');
      case '/stop':
        return set('STOP_PCT');
      case '/trail':
        return set('TRAIL_PCT');
      case '/goal':
        return set('GOAL_X');
      case '/size':
        return set('POSITION_PCT');
      case '/report':
        return buildReport(this.db, this.night.id, this.now());
      case '/live':
      case '/auto':
      case '/tap':
      case '/copy':
        return 'This desk is paper only. It has no wallet and cannot trade.';
      default:
        return '/status /pause /resume /report /pass N /stop -N /trail N /goal N /size N';
    }
  }

  /** One console line every five minutes, so a quiet night still shows it is working. */
  heartbeat() {
    const id = this.night.id;
    const one = (sql) => this.db.prepare(sql).get(id).c;
    const watching = one("SELECT COUNT(*) AS c FROM watch WHERE night_id = ? AND status = 'watching'");
    const pools = one('SELECT COUNT(*) AS c FROM pools WHERE night_id = ?');
    const liquid = one("SELECT COUNT(DISTINCT mint) AS c FROM watch WHERE night_id = ? AND last_seat IS NOT NULL AND (last_reason NOT LIKE 'liq %' AND last_reason NOT LIKE 'no pair%')");
    const scored = one('SELECT COUNT(DISTINCT mint) AS c FROM scores WHERE night_id = ?');
    const trades = one('SELECT COUNT(*) AS c FROM trades WHERE night_id = ?');
    return `pools ${pools} · watching ${watching} · past liquidity ${liquid} · scored ${scored} · trades ${trades} · stack ${money(this.cash())} · entries ${this.entryBlock() || 'on'}`;
  }

  status() {
    const s = this.settings;
    const open = this.openTrades();
    const closes = this.db
      .prepare("SELECT symbol, rule, pnl_usd FROM trades WHERE night_id = ? AND status = 'closed' ORDER BY closed_at DESC LIMIT 5")
      .all(this.night.id);
    const lines = [
      `PAPER · stack ${money(this.cash())} cash · start ${money(this.night.startStack)}`,
      open.length
        ? open.map((t) => `open ${t.symbol} ${money(t.ticket_usd)} · ${((t.last_price / t.fill_price - 1) * 100).toFixed(1)}% from fill`).join('\n')
        : 'no open position',
      closes.length ? `last: ${closes.map((t) => `${t.symbol} ${t.rule} ${t.pnl_usd >= 0 ? '+' : ''}${money(t.pnl_usd)}`).join(' · ')}` : 'no closes yet',
      `entries: ${this.entryBlock() || 'on'} · pass ${s.ANALYST_PASS} · stop ${s.STOP_PCT}% · trail ${s.TRAIL_PCT}%${this.holdersSource ? ` · holders via ${this.holdersSource}` : ''}`,
      `sources down: ${this.down.size ? [...this.down].join(', ') : 'none'}`,
    ];
    return lines.join('\n');
  }

  // ── the loop ─────────────────────────────────────────────────────────────

  /**
   * Run until this night's report is written. Each seat has its own timer, and
   * Risk's never waits on the Scanner's.
   */
  async runNight() {
    const s = this.settings;
    let done;
    const finished = new Promise((r) => (done = r));
    const timers = [];
    const busy = new Set();
    let closing = false;
    const every = (name, sec, fn) => {
      const tick = async () => {
        if (busy.has(name) || !this.night || (closing && name !== 'chief')) return;
        busy.add(name);
        try {
          await fn();
        } catch (err) {
          this.log(`${hhmm(this.now())} [error] ${err.stack || err.message}`);
        } finally {
          busy.delete(name);
        }
      };
      tick();
      timers.push(setInterval(tick, sec * 1000));
    };
    every('feed', s.FEED_POLL_SEC, () => this.pollFeed());
    every('scan', s.SCAN_EVERY_SEC, () => this.scanDue());
    every('risk', s.RISK_POLL_SEC, () => this.riskTick());
    every('chief', 10, async () => {
      if (this.now() >= this.night.reportAt) {
        // Let every seat finish what it is doing first, so nothing touches the
        // night after the report, and no trade is closed by Risk and the bell at once.
        closing = true;
        while (busy.size > 1) await new Promise((r) => setTimeout(r, 200));
      }
      const report = await this.chiefTick();
      if (report) done(report);
    });
    const report = await finished;
    for (const t of timers) clearInterval(t);
    return report;
  }
}

/** Age of the coin itself: its oldest pair on DexScreener, else when the feed first showed it. */
export function coinAgeMin(entry, firstSeen, now) {
  const created = (entry?.pairs || []).map((p) => p.pairCreatedAt).filter((x) => x > 0);
  const born = created.length ? Math.min(...created) : firstSeen;
  return (now - born) / MIN;
}
