import { join } from 'node:path';
import { Desk } from './desk.js';
import { liquidDesk } from './liquid/desk.js';
import { coinbase } from './liquid/coinbase.js';
import { alpaca } from './liquid/alpaca.js';
import { makeSources } from './sources.js';
import { deskSettings, holdersSource, dbPath } from './settings.js';
import { openDb } from './db.js';

/**
 * Build one desk by name: meme (Solana memecoins), crypto (majors on
 * Coinbase data) or stocks (Alpaca paper account). Every message it sends is
 * tagged with its name, so all three can share one Telegram chat.
 */
export function makeDesk(name, { e, send = null, log = console.log, settingsPath } = {}) {
  const settings = deskSettings(name, settingsPath);
  const common = {
    name,
    settings,
    db: openDb(dbPath(name, e)),
    send: send ? (m) => send(`[${name.toUpperCase()}] ${m}`) : null,
    log,
    reportDir: join(e.dataDir, 'reports'),
  };
  if (name === 'meme') return new Desk({ ...common, sources: makeSources(e), holdersSource: holdersSource(settings, e) });
  const market = name === 'crypto' ? coinbase({ settings }) : alpaca({ settings, keyId: e.alpacaKeyId, secret: e.alpacaSecret });
  const desk = liquidDesk({ ...common, market });
  if (name === 'stocks') desk.endRule = 'day end';
  return desk;
}

const SETTING_COMMANDS = new Set(['/pass', '/stop', '/trail', '/goal', '/size']);
const DESK_COMMANDS = new Set(['/status', '/pause', '/resume', '/report', ...SETTING_COMMANDS]);

/**
 * One Telegram chat, several desks. A desk's name anywhere in the message aims
 * it ("/status crypto", "/pause meme"); without one, a command goes to every
 * running desk. A setting change has to say which desk when more than one runs.
 */
export function routeCommand(text, desks) {
  const names = [...desks.keys()];
  const words = String(text || '').trim().split(/\s+/).filter(Boolean);
  const named = words.filter((w) => desks.has(w.toLowerCase())).map((w) => w.toLowerCase());
  const rest = words.filter((w) => !desks.has(w.toLowerCase()));
  const cmd = (rest[0] || '').toLowerCase();
  const targets = named.length ? named : names;
  const tagged = (n, reply) => (names.length > 1 ? `[${n.toUpperCase()}] ${reply}` : reply);

  if (cmd === 'yes') {
    const waiting = targets.filter((n) => desks.get(n).goalHold);
    if (!waiting.length) return 'nothing is waiting for "yes"';
    return waiting.map((n) => tagged(n, desks.get(n).command('yes'))).join('\n');
  }
  if (['/live', '/auto', '/tap', '/copy'].includes(cmd)) return 'These desks are paper only. They have no wallet and cannot trade.';
  if (!DESK_COMMANDS.has(cmd)) {
    return [
      `Running: ${names.join(', ')}. PAPER ONLY.`,
      '/status /pause /resume /report go to every desk, or add a name: /status crypto',
      `/pass N /stop -N /trail N /goal N /size N change one desk${names.length > 1 ? ', so add its name: /pass 76 meme' : ''}`,
    ].join('\n');
  }
  if (SETTING_COMMANDS.has(cmd) && targets.length > 1) {
    return `More than one desk is running. Say which: ${cmd} ${rest[1] ?? 'N'} ${names.join('|')}`;
  }
  return targets.map((n) => tagged(n, desks.get(n).command(rest.join(' ')))).join('\n\n');
}
