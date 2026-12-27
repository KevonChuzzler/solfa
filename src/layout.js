import { inferMeter } from './meter.js';
import { nullLogger } from './logger.js';

// Grid-aware reading of positioned text (PDF text layer or OCR word boxes).
// items: [{ str, x, y, w, h }] with y increasing upwards, in page units.

const SUB = { 1: '\u2081', 2: '\u2082', 3: '\u2083' };
const SUP = { 1: '\u00b9', 2: '\u00b2', 3: '\u00b3' };
const MARK_RE = /[\u2081-\u2083\u00b9\u00b2\u00b3]/;
const LABEL_RE = /^(sop(?:rano)?|alto|tenor|bass|bar(?:itone)?)\s*(\d?)\s*(?:tutti|solo)?$/i;
const CANON = ['S', 'S2', 'A', 'A2', 'T', 'T2', 'B', 'B2'];
const LABEL_ONLY_RE = /^(sop(?:rano)?|alto|tenor|bass|bar(?:itone)?)\s*(\d?)\s*(?:tutti|solo)$/i;
const KEY_CHANGE_RE = /^(doh|lah)\s*(=|is|ke|e\s+ba)\s*\S/i;
const DEFAULT_NAMES = {
  1: ['S'], 2: ['S', 'A'], 3: ['S', 'A', 'B'], 4: ['S', 'A', 'T', 'B'], 5: ['S', 'A', 'T', 'T2', 'B'],
  6: ['S', 'A', 'A2', 'T', 'T2', 'B'], 7: ['S', 'S2', 'A', 'A2', 'T', 'T2', 'B'], 8: CANON,
};
const DIRECTION_RE = /^(rit\.?|rall\.?|accel\.?|a tempo|tempo|tutti|solo|(?:sop(?:rano)?|alto|tenor|bass)\s*(?:tutti|solo)|cresc\.?|dim\.?|fine)$/i;
const PERF_RE = /^(?:\(?(?:ppp|pp|mp|mf|ff|fff|sfz|fp)\)?|(?:cresc|decresc|dim|rit|rall|accel|ritard|allarg)\w*\.?|a tempo|(?:reverent|gentl|joyful|tender|solemn|majestic|prayerful|bright|sweet|soft|loud|slow|quick|broad|smooth|flowing|lively|calm|peaceful|triumphant|joyous|jubilant|stately)\w*|(?:with|molto|poco|più|piu|meno|mezzo|sempre|con)\s+[A-Za-z]+(?:\s+[A-Za-z]+)?|legato|staccato|maestoso|dolce|cantabile|espressivo|animato|grave|lento|marcato|tenuto|fermata|simile|hum(?:ming)?|(?:tempo\s+)?(?:primo|giusto)|(?:lah?)\s+only)$/i;
const TEMPO_WORDS = /^(largo|adagio|andante|moderato|allegretto|allegro|vivace|presto)$/i;
const BASE = { sop: 'S', soprano: 'S', alto: 'A', tenor: 'T', bass: 'B', bar: 'B', baritone: 'B' };
const RANK = { S: 0, A: 1, V: 2, T: 3, B: 4 };

const median = (a) => {
  const s = [...a].sort((p, q) => p - q);
  return s.length ? s[Math.floor(s.length / 2)] : 0;
};

export function createLayoutState() {
  return { namesByCount: new Map(), time: null, order: [], page: 0 };
}

function attachScripts(items, med, log, orphans = []) {
  const small = [];
  const base = [];
  for (const it of items) (it.h < med * 0.78 ? small : base).push({ ...it });
  let sub = 0;
  let sup = 0;
  let dropped = 0;
  for (const s of small) {
    const digits = s.str.trim();
    const host = /^[1-3]$/.test(digits)
      ? base
        .filter((b) => Math.abs(b.y - s.y) <= med * 0.8 && s.x >= b.x - 1 && s.x <= b.x + b.w + 3 && /[a-z]$/i.test(b.str.trim()))
        .sort((p, q) => (q.x + q.w) - (p.x + p.w))[0]
      : null;
    if (host && LABEL_RE.test(host.str.trim())) {
      host.str = host.str.trim().replace(/^(sop(?:rano)?|alto|tenor|bass|bar(?:itone)?)/i, `$1${digits}`);
      continue;
    }
    if (!host) { dropped++; if (/^\d{1,3}$/.test(digits)) orphans.push({ y: s.y, x: s.x }); continue; }
    const high = s.y - host.y > 1.6;
    host.str = host.str.trimEnd() + (high ? SUP : SUB)[digits];
    host.hasMark = true;
    high ? sup++ : sub++;
  }
  log.info('layout', 'octave marks', { low: sub, high: sup, ignoredSmallText: dropped });
  return base;
}

function toRows(items, med) {
  const sorted = [...items].sort((a, b) => b.y - a.y || a.x - b.x);
  const rows = [];
  for (const it of sorted) {
    const row = rows[rows.length - 1];
    if (row && Math.abs(row.y - it.y) <= med * 0.45) {
      row.items.push(it);
      row.y = row.items.reduce((s, i) => s + i.y, 0) / row.items.length;
    } else rows.push({ y: it.y, items: [it] });
  }
  rows.forEach((r) => r.items.sort((a, b) => a.x - b.x));
  return rows;
}

// One entry per visible character, with an estimated left edge; sub/superscript marks take the previous char's position.
function toChars(rowItems) {
  const chars = [];
  let prevRight = null;
  for (const it of rowItems) {
    const visible = [...it.str].filter((c) => !MARK_RE.test(c)).length || 1;
    const step = it.w / visible;
    if (prevRight !== null && it.x - prevRight > 1) chars.push({ ch: ' ', x: it.x - 0.5 });
    let k = 0;
    let lastX = it.x;
    for (const ch of it.str) {
      if (MARK_RE.test(ch)) { chars.push({ ch, x: lastX }); continue; }
      lastX = it.x + k * step;
      chars.push({ ch, x: lastX });
      k++;
    }
    prevRight = it.x + it.w;
  }
  return chars;
}

const cleanMusic = (s) => s
  .replace(/[\u2013\u2014\u2212]/g, '-')
  .replace(/[\u2018\u2019\u00b4`]/g, "'")
  .replace(/_+/g, '')
  .replace(/[^drmfslt aeio:.,'|\-\u2081-\u2083\u00b9\u00b2\u00b3]/g, '')
  .replace(/(^|[^drmfslt])[aeio]/g, '$1')
  .replace(/\s*\|[\s|]*/g, ' | ')
  .replace(/\s+/g, ' ')
  .replace(/^\s*\|\s*|\s*\|\s*$/g, '')
  .trim();

const VOICE_LETTER = /^[SATB]\d?$/;
const isLabelStr = (s) => LABEL_RE.test(s) || VOICE_LETTER.test(s);

function voiceFromLabels(items) {
  for (const it of items) {
    const s = it.str.trim();
    if (VOICE_LETTER.test(s)) return s[1] && s[1] !== '1' ? s : s[0];
    const m = LABEL_RE.exec(s);
    if (m) {
      const base = BASE[m[1].toLowerCase()];
      return m[2] && m[2] !== '1' ? base + m[2] : base;
    }
  }
  return null;
}

const isLabel = (it) => isLabelStr(it.str.trim()) || DIRECTION_RE.test(it.str.trim());

const SOLFA_TOKEN_RE = /^(?:[drmfslt][aeio]?[\u2081-\u2083\u00b9\u00b2\u00b3']*|[:.,|\-\u2013\u2014\u2212]+)+$/i;

function isMusicRow(items) {
  if (items.some((i) => LABEL_RE.test(i.str.trim()))) return true;
  const body = items.length > 1 && VOICE_LETTER.test(items[0].str.trim()) ? items.slice(1) : items;
  const text = body.map((i) => i.str).join(' ');
  if (!/[:|]/.test(text)) return false;
  const words = body.filter((i) => !isLabel(i)).flatMap((i) => i.str.split(/\s+/)).filter(Boolean);
  return words.length > 0 && words.every((w) => SOLFA_TOKEN_RE.test(w));
}

const isNumberItem = (i) => /^\d{1,3}$/.test(i.str.trim());

// The printed bar numbers sit centred over each box column. Their x positions, shared by every page, give the column grid.
export function detectColumns(pages) {
  const centers = [];
  for (const items of pages) {
    const med = median(items.filter((i) => i.str.trim()).map((i) => i.h)) || 10;
    const nums = items.filter((i) => isNumberItem(i) && i.h >= med * 0.78);
    const byY = new Map();
    for (const n of nums) {
      const key = [...byY.keys()].find((y) => Math.abs(y - n.y) <= 2) ?? n.y;
      byY.set(key, [...(byY.get(key) || []), n]);
    }
    for (const row of byY.values()) if (row.length >= 2) row.forEach((n) => centers.push(n.x + n.w / 2));
  }
  centers.sort((a, b) => a - b);
  const clusters = [];
  for (const c of centers) {
    const last = clusters[clusters.length - 1];
    if (last && c - last[last.length - 1] < 40) last.push(c); else clusters.push([c]);
  }
  const top = Math.max(0, ...clusters.map((c) => c.length));
  const cols = clusters.filter((c) => c.length >= top * 0.25).map((c) => c.reduce((s, x) => s + x, 0) / c.length);
  return cols.length >= 2 ? cols : null;
}

function splitCells(chars, columns) {
  const bounds = columns.slice(1).map((c, i) => (columns[i] + c) / 2);
  const cells = columns.map(() => []);
  for (const c of chars) {
    let k = 0;
    while (k < bounds.length && c.x >= bounds[k]) k++;
    cells[k].push(c);
  }
  return cells;
}

const segmentsOf = (cell) => (cell ? cell.split('|').map((s) => s.trim()).filter(Boolean) : []);

function lyricTokens(items) {
  const toks = [];
  for (const it of items) {
    if (isLabel(it)) continue;
    const re = /\S+/g;
    let m;
    const step = it.w / Math.max(it.str.length, 1);
    while ((m = re.exec(it.str))) {
      const word = m[0].replace(/_+$/, '');
      if (!word) continue;
      toks.push({ word, x: it.x + m.index * step });
    }
  }
  return toks.sort((a, b) => a.x - b.x);
}

function alignLyrics(noteXs, tokens) {
  const slots = noteXs.map(() => null);
  const used = new Set();
  const place = (tok, tol) => {
    let best = -1;
    let bestD = tol + 1;
    noteXs.forEach((nx, i) => {
      const d = Math.abs(nx - tok.x);
      if (!used.has(i) && d < bestD) { best = i; bestD = d; }
    });
    if (best < 0) return false;
    used.add(best);
    slots[best] = tok;
    return true;
  };
  const words = [];
  for (const t of tokens) {
    if (/^-+$/.test(t.word)) { if (words.length) words[words.length - 1].join = true; continue; }
    let w = t.word;
    if (w.startsWith('-')) { if (words.length) words[words.length - 1].join = true; w = w.replace(/^-+/, ''); }
    const join = /-$/.test(w);
    w = w.replace(/-+$/, '');
    if (w) words.push({ word: w, x: t.x, join });
  }
  const leftovers = [];
  for (const w of words) if (!place(w, 9)) leftovers.push(w);
  let lost = 0;
  for (const w of leftovers) if (!place(w, 26)) lost++;
  return {
    text: slots.map((s) => (s ? s.word + (s.join ? '-' : '') : '_')).join(' ').replace(/(\s_)+$/, ''),
    placed: words.length - lost,
    lost,
  };
}

function assignNames(labels, state) {
  const n = labels.length;
  const names = Array(n).fill(null);
  const used = new Set();
  const root = (nm) => nm.replace(/\d+$/, '');
  const unique = (nm) => {
    const r = root(nm);
    let k = parseInt(nm.slice(r.length), 10) || 1;
    while (used.has(k === 1 ? r : r + k)) k++;
    const out = k === 1 ? r : r + k;
    used.add(out);
    return out;
  };
  labels.forEach((l, i) => { if (l) names[i] = unique(l); });

  const prior = state.namesByCount.get(n) || DEFAULT_NAMES[n] || [];
  const canonIdx = (nm) => (nm ? CANON.indexOf(nm) : -1);
  names.forEach((nm, i) => {
    if (nm) return;
    const lo = names.slice(0, i).reduce((m, x) => Math.max(m, canonIdx(x)), -1);
    const nextNamed = names.slice(i + 1).find(Boolean);
    const hi = nextNamed && canonIdx(nextNamed) >= 0 ? canonIdx(nextNamed) : Infinity;
    const p = prior[i];
    if (p && !used.has(p) && canonIdx(p) > lo && canonIdx(p) < hi) { used.add(p); names[i] = p; return; }
    const free = CANON.find((c, k) => !used.has(c) && k > lo && k < hi);
    if (free) { used.add(free); names[i] = free; return; }
    const solo = nextNamed ? `${root(nextNamed)}S` : `X${i + 1}`;
    names[i] = unique(solo);
  });
  state.namesByCount.set(n, names.slice());
  return names;
}
function partKey(name) {
  const root = name.replace(/\d+$/, '');
  return (RANK[root[0]] ?? 2) * 100 + (parseInt(name.slice(root.length), 10) || 1) + (root.length > 1 ? 50 : 0);
}

/** Convert one page of positioned items to solfa text. state carries naming/meter between pages. */
export function layoutPageToSolfa(items, { logger = nullLogger, state = createLayoutState() } = {}) {
  state.page++;
  const log = logger;
  const clean = items.filter((i) => i.str && i.str.trim());
  if (!clean.length) return { blocks: [], systems: 0 };
  const med = median(clean.map((i) => i.h)) || 10;
  const orphans = [];
  const base = attachScripts(clean, med, log, orphans);
  const rows = toRows(base, med);
  const GAP = med * 5.5;
  const rules = items.rules || [];
  const useRules = rules.length > 0 && !clean.some((i) => i.str.includes('|'));
  if (useRules) log.info('layout', 'barlines read from drawn lines', { rules: rules.length });
  if (!state.columns) state.columns = detectColumns([items]);
  const columns = state.columns;

  const events = [];
  const systems = [];
  let cur = null;
  let lastY = null;
  let lastMusicY = null;
  let pendingLabel = null;
  let numbers = null;
  const biggest = Math.max(...base.map((i) => i.h));
  const text = (r) => r.items.map((i) => i.str).join(' ').replace(/\s+/g, ' ').trim();
  for (const row of rows) {
    const gap = lastY === null ? Infinity : lastY - row.y;
    lastY = row.y;
    const numeric = row.items.filter(isNumberItem);
    if (numeric.length >= 2) {
      numbers = numeric.map((n) => ({ no: +n.str.trim(), x: n.x + n.w / 2 }));
      cur = null;
      const rest = row.items.filter((i) => !isNumberItem(i));
      if (rest.length) events.push({ head: { y: row.y, items: rest } });
      continue;
    }
    if (isMusicRow(row.items)) {
      const numberBetween = lastMusicY !== null && orphans.some((o) => o.y < lastMusicY && o.y > row.y - med && o.y < row.y + med * 4);
      if (!cur || gap > GAP || numberBetween) {
        cur = { rows: [], numbers };
        numbers = null;
        systems.push(cur);
        events.push({ sys: cur });
      }
      lastMusicY = row.y;
      const labelItems = row.items.filter((i) => isLabelStr(i.str.trim()));
      const notes = row.items.filter((i) => !isLabel(i));
      if (useRules) {
        for (const r of rules) if (row.y >= r.y1 - 4 && row.y <= r.y2 + 2) notes.push({ str: '|', x: r.x, y: row.y, w: 1, h: med });
        notes.sort((a, b) => a.x - b.x);
      }
      cur.rows.push({ y: row.y, label: voiceFromLabels(labelItems) || pendingLabel, chars: toChars(notes), lyrics: [] });
      pendingLabel = null;
    } else if (cur && gap <= GAP && cur.rows.length) {
      const labels = row.items.filter((i) => LABEL_ONLY_RE.test(i.str.trim()));
      if (labels.length) pendingLabel = voiceFromLabels(labels);
      // Lyric rows are deliberately ignored.
    } else {
      cur = null;
      events.push({ head: row });
    }
  }
  log.info('layout', `page ${state.page}`, { rows: rows.length, systems: systems.length, columns: columns ? columns.length : 0, rowsPerSystem: systems.map((s) => s.rows.length) });

  // Titles, key/tempo changes and similar lines are attached to the system that follows them, so they take effect at the right bar.
  const before = new Map();
  let pending = [];
  events.forEach((ev, ei) => {
    if (ev.sys) { before.set(ev.sys, pending); pending = []; return; }
    if (ev.skip) return;
    const r = ev.head;
    const t = text(r);
    const big = Math.max(...r.items.map((i) => i.h));
    if (big >= biggest * 0.95 && biggest > med * 1.6 && !state.titleSeen) {
      state.titleSeen = true;
      const next = events[ei + 1] && events[ei + 1].head;
      const sub = next && next.y > r.y - big * 1.6 && text(next) === text(next).toUpperCase() ? ` \u2013 ${text(next)}` : '';
      if (sub) events[ei + 1] = { skip: true };
      pending.push(`Title: ${t}${sub}`);
    } else if (KEY_CHANGE_RE.test(t)) {
      const letter = /^(?:doh|lah)\s*(?:=|is)\s*:?\s*([A-Ga-g](?:#|b|\u266d|\u266f)?)(?=\s|$)/i.exec(t);
      const words = /^(doh|lah)\s*(?:=|is)?\s*:?\s*((?:doh|lah|ke|ma|e\s+ba)\b.*)$/i.exec(t);
      pending.push(letter ? `${/^lah/i.test(t) ? 'Lah' : 'Doh'} = ${letter[1].toUpperCase()}${letter[1].slice(1)}` : words ? t.replace(/\s+/g, ' ') : t.replace(/\s+/g, ' '));
      const timeItem = r.items.find((i) => /^time$/i.test(i.str.trim()));
      if (timeItem) {
        const digits = clean.filter((i) => /^\d{1,2}$/.test(i.str.trim()) && i.x > timeItem.x && i.x < timeItem.x + 60 && Math.abs(i.y - r.y) < 16).sort((p, q) => q.y - p.y);
        if (digits.length >= 2) pending.push(`Time: ${digits[0].str.trim()}/${digits[digits.length - 1].str.trim()}`);
      }
    }
    else if (r.items.some((i) => TEMPO_WORDS.test(i.str.trim()))) {
      const w = r.items.find((i) => TEMPO_WORDS.test(i.str.trim()));
      pending.push(`Tempo: ${w.str.trim().toLowerCase()}`);
    } else if (PERF_RE.test(t)) {
      pending.push(`Direction: ${t.replace(/\s+/g, ' ')}`);
    } else log.debug('layout', 'ignored text outside the music', { text: t });
  });

  const blocks = [];
  systems.forEach((sys, si) => {
    const where = `Page ${state.page} system ${si + 1}`;
    const names = assignNames(sys.rows.map((r) => r.label), state);
    if (state.lastCount && state.lastCount !== sys.rows.length) {
      log.info('layout', `${where}: voice rows changed from ${state.lastCount} to ${sys.rows.length}`, { names });
    }
    state.lastCount = sys.rows.length;

    const ncol = columns ? columns.length : 1;
    const rowCells = sys.rows.map((r) => {
      const split = columns ? splitCells(r.chars, columns) : [r.chars];
      return split.map((cs) => segmentsOf(cleanMusic(cs.map((c) => c.ch).join(''))));
    });
    const perCell = Array.from({ length: ncol }, (_, k) => Math.max(0, ...rowCells.map((rc) => rc[k].length)));
    const measures = perCell.reduce((s, n) => s + n, 0);
    if (!measures) return;

    // Bar numbers printed above the box: check they run on from the previous box.
    if (sys.numbers && columns) {
      const first = sys.numbers[0];
      const col = columns.reduce((best, c, k) => (Math.abs(c - first.x) < Math.abs(columns[best] - first.x) ? k : best), 0);
      const start = first.no - col;
      if (state.nextCell && start !== state.nextCell) log.warn('layout', `${where}: bar numbers jump from ${state.nextCell - 1} to ${start}; a box may be missing or misread`);
      state.nextCell = start + ncol;
    } else if (state.nextCell) state.nextCell += ncol;

    const built = sys.rows.map((r, ri) => {
      const segs = rowCells[ri].flatMap((cell, k) => [...cell, ...Array(perCell[k] - cell.length).fill('0')]);
      return { name: names[ri], segs, lyr: [] };
    });

    const time = inferMeter(built.flatMap((b) => b.segs));
    let timeLine = null;
    if (time) {
      if (!state.time || state.time.num !== time.num || state.time.den !== time.den) timeLine = `Time: ${time.num}/${time.den}`;
      state.time = time;
      log.info('layout', `${where} meter`, time);
    } else {
      log.warn('layout', `${where}: could not tell the time signature from the bar lengths`);
      if (!state.time) { timeLine = 'Time: 4/4'; state.time = { num: 4, den: 4 }; }
    }
    for (const b of built) {
      if (!state.order.includes(b.name)) state.order.push(b.name);
      b.lyr.forEach((l, vi) => {
        if (l.lost) log.warn('layout', `${where} ${b.name}: ${l.lost} lyric word(s) could not be matched to a note`, { verse: vi + 1 });
      });
    }
    log.debug('layout', `${where} voices`, { names, measuresPerCell: perCell });
    blocks.push({ before: before.get(sys) || [], timeLine, built, bars: measures });
  });
  return { blocks, systems: systems.length };
}

/** Convert all pages. Returns solfa text ready for the parser. */
export function layoutPagesToSolfa(pages, { logger = nullLogger } = {}) {
  const state = createLayoutState();
  state.columns = detectColumns(pages);
  logger.info('layout', 'column grid', { columns: state.columns });
  const blocks = [];
  pages.forEach((items, i) => {
    const r = layoutPageToSolfa(items, { logger, state });
    logger.audit('layout page', { page: i + 1, systems: r.systems });
    blocks.push(...r.blocks);
  });
  const parts = [...state.order].sort((a, b) => partKey(a) - partKey(b));
  const out = [];
  if (parts.length) out.push(`Parts: ${parts.join(' ')}`);
  for (const blk of blocks) {
    out.push(...blk.before);
    if (blk.timeLine) out.push(blk.timeLine);
    for (const name of parts) {
      const b = blk.built.find((x) => x.name === name);
      if (!b) { out.push(`${name}: ${Array(blk.bars).fill('0').join(' | ')}`); continue; }
      out.push(`${name}: ${b.segs.join(' | ')}`);
      for (const l of b.lyr) if (l.text) out.push(`w: ${l.text}`);
    }
  }
  return out.join('\n');
}