/**
 * Act only on text from your own chat, sent after this run started. Telegram
 * keeps messages until a reader confirms them, and the last one a run reads
 * is never confirmed, so without the time check a "/pause" sent at 4am would
 * pause the next night too.
 */
export function isFreshCommand(m, chatId, startedAt) {
  return Boolean(m?.text) && String(m.chat?.id) === String(chatId) && m.date * 1000 >= startedAt - 5000;
}

/**
 * Telegram, optional. The bot token rides in the URL, so errors here never
 * print the URL. Only messages from TELEGRAM_CHAT_ID are acted on: anyone can
 * find a bot and message it.
 */
export function telegram({ token, chatId }) {
  const base = `https://api.telegram.org/bot${token}`;
  const call = async (method, body, timeoutMs = 35_000) => {
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), timeoutMs);
    try {
      const res = await fetch(`${base}/${method}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
        signal: ac.signal,
      });
      const json = await res.json().catch(() => ({}));
      if (!json.ok) throw new Error(`telegram ${method}: ${json.description || res.status}`);
      return json.result;
    } catch (err) {
      throw new Error(err.name === 'AbortError' ? `telegram ${method}: timeout` : err.message.replace(token, '***'));
    } finally {
      clearTimeout(timer);
    }
  };

  return {
    send: (text) => call('sendMessage', { chat_id: chatId, text: String(text).slice(0, 4000) }),
    updates: (offset = 0, timeout = 0) => call('getUpdates', { offset, timeout }, (timeout + 10) * 1000),
    /** Long-poll for commands until stop() returns true. */
    async listen(onText, stop, log = console.log) {
      let offset = 0;
      const startedAt = Date.now();
      while (!stop()) {
        try {
          const ups = await this.updates(offset, 25);
          for (const u of ups) {
            offset = u.update_id + 1;
            const m = u.message;
            if (!isFreshCommand(m, chatId, startedAt)) continue;
            const reply = await onText(m.text);
            if (reply) await this.send(reply);
          }
        } catch (err) {
          log(`telegram: ${err.message}`);
          await new Promise((r) => setTimeout(r, 5000));
        }
      }
    },
  };
}
