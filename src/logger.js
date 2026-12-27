// Event + audit logging. Entries stay in memory (and the browser console); nothing is sent anywhere.

const LEVELS = { debug: 10, info: 20, warn: 30, error: 40 };

export function createLogger({ level = 'info', max = 5000, sink = null } = {}) {
  const entries = [];
  let threshold = LEVELS[level] ?? 20;
  let seq = 0;

  function write(lvl, category, message, data) {
    if (LEVELS[lvl] < threshold) return;
    const entry = { seq: ++seq, time: new Date().toISOString(), level: lvl, category, message };
    if (data !== undefined) entry.data = data;
    entries.push(entry);
    if (entries.length > max) entries.shift();
    if (sink) sink(entry);
  }

  return {
    debug: (c, m, d) => write('debug', c, m, d),
    info: (c, m, d) => write('info', c, m, d),
    warn: (c, m, d) => write('warn', c, m, d),
    error: (c, m, d) => write('error', c, m, d),
    // Audit entries record user actions (file chosen, convert, download) and are always kept.
    audit: (action, data) => write('info', 'audit', action, data),
    setLevel(l) { threshold = LEVELS[l] ?? threshold; },
    entries: () => entries.slice(),
    clear() { entries.length = 0; },
    toText() {
      return entries.map((e) => `${e.time} ${e.level.toUpperCase().padEnd(5)} [${e.category}] ${e.message}${e.data !== undefined ? ' ' + JSON.stringify(e.data) : ''}`).join('\n');
    },
    toJSON: () => JSON.stringify(entries, null, 2),
  };
}

export const nullLogger = createLogger({ level: 'error', max: 0 });
