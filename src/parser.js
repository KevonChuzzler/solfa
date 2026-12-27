// Tonic Solfa text parser -> score model. Pure JS, runs in Node and browsers.

export const DIVISIONS = 24; // per quarter note

const LETTERS = ['C', 'D', 'E', 'F', 'G', 'A', 'B'];
const NATURAL = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };
const DEG = { d: 0, r: 1, m: 2, f: 3, s: 4, l: 5, t: 6 };
const DEG_SEMIS = [0, 2, 4, 5, 7, 9, 11];

const CHROMA = {};
for (const x of ['di', 'ri', 'fi', 'si', 'li', 'de', 're', 'fe', 'se', 'le']) CHROMA[x] = [DEG[x[0]], 1];
for (const x of ['ra', 'ma', 'me', 'sa', 'ba', 'ta']) CHROMA[x] = [DEG[x[0]], -1];

const KEY_FIFTHS = { C: 0, G: 1, D: 2, A: 3, E: 4, B: 5, F: -1 };

const TEMPO_WORDS = { largo: 50, adagio: 66, andante: 80, moderato: 100, allegretto: 112, allegro: 132, vivace: 150, presto: 176 };

// "Doh is Me" / "Doh ke ma": doh sits on that syllable's pitch in C (mi = E, me/ma = E flat).
const SOLFA_KEY = /^(?:doh|do)\s*(?:=|is|ke|:)\s*([drmslt])([aeio])$/i;
const SOLFA_LETTER = { d: 'C', r: 'D', m: 'E', s: 'G', l: 'A', t: 'B' };

export function parseKey(str) {
  const sk = SOLFA_KEY.exec(str.trim());
  if (sk) {
    const d = sk[1].toLowerCase();
    const flat = /[ae]/i.test(sk[2]) && d !== 'd';
    return parseKey(SOLFA_LETTER[d] + (flat ? 'b' : ''));
  }
  const m = /^(?:(doh|do|lah|la)\s*(?:=|is|:)?\s*)?([A-Ga-g])([#b\u266f\u266d]?)\s*(m|min|minor)?$/i.exec(str.trim());
  if (!m) return null;
  let letter = m[2].toUpperCase();
  let alter = /[#\u266f]/.test(m[3]) ? 1 : /[b\u266d]/.test(m[3]) ? -1 : 0;
  const isLah = /^la/i.test(m[1] || '') || !!m[4];
  if (isLah) {
    const semis = (NATURAL[letter] + alter + 3 + 120) % 12;
    letter = LETTERS[(LETTERS.indexOf(letter) + 2) % 7];
    alter = ((semis - NATURAL[letter] + 18) % 12) - 6;
  }
  return { letter, alter, fifths: KEY_FIFTHS[letter] + 7 * alter };
}

// "Doh e ba Soh": the new doh is the old key's soh (or any other degree).
function shiftKey(key, syl) {
  const deg = 'drmfslt'.indexOf(syl);
  const major = [0, 2, 4, 5, 7, 9, 11];
  const letter = LETTERS[(LETTERS.indexOf(key.letter) + deg) % 7];
  const semis = (NATURAL[key.letter] + key.alter + major[deg] + 120) % 12;
  const alter = ((semis - NATURAL[letter] + 18) % 12) - 6;
  return { letter, alter, fifths: KEY_FIFTHS[letter] + 7 * alter };
}

export function parseTime(str) {
  const m = /(\d+)\s*\/\s*(\d+)/.exec(str);
  if (m) return { num: +m[1], den: +m[2] };
  if (/^c\b/i.test(str.trim())) return { num: 4, den: 4 };
  return null;
}

// Beat length in divisions; compound meters (6/8, 9/8, 12/8) beat on the dotted quarter.
export function beatInfo({ num, den }) {
  const compound = den === 8 && num % 3 === 0 && num > 3;
  const beatDiv = (DIVISIONS * 4 / den) * (compound ? 3 : 1);
  const measureDiv = (DIVISIONS * 4 / den) * num;
  return { beatDiv, measureDiv, beats: measureDiv / beatDiv };
}

export function pitchFor(key, deg, alter, octaveMarks) {
  const total = LETTERS.indexOf(key.letter) + deg;
  const letter = LETTERS[total % 7];
  const octave = 4 + Math.floor(total / 7) + octaveMarks;
  const tonicMidi = 60 + NATURAL[key.letter] + key.alter;
  const target = tonicMidi + DEG_SEMIS[deg] + alter + 12 * octaveMarks;
  const naturalMidi = 12 * (octave + 1) + NATURAL[letter];
  return { step: letter, alter: target - naturalMidi, octave, midi: target };
}

// Unicode sub/superscript digits after a note: low or high octave.
const MARKS = { '\u2081': -1, '\u2082': -2, '\u2083': -3, '\u00b9': 1, '\u00b2': 2, '\u00b3': 3 };

// Splits one bar into beats > halves > quarters > items.
function scanBar(seg, warn) {
  const beats = [[[[]]]];
  let beat = beats[0];
  let half = beat[0];
  let cell = half[0];
  let i = 0;
  while (i < seg.length) {
    const ch = seg[i];
    if (/\s/.test(ch)) { i++; continue; }
    if (ch === ':') { beat = [[[]]]; beats.push(beat); half = beat[0]; cell = half[0]; i++; continue; }
    if (ch === '.') { half = [[]]; beat.push(half); cell = half[0]; i++; continue; }
    if (ch === ',') { cell = []; half.push(cell); i++; continue; }
    if (ch === '-') { cell.push({ hold: true }); i++; continue; }
    if (DEG[ch] !== undefined) {
      let name = ch;
      const two = seg.slice(i, i + 2);
      if (CHROMA[two]) name = two;
      i += name.length;
      let marks = 0;
      while (i < seg.length && (seg[i] === "'" || seg[i] === ',' || MARKS[seg[i]])) {
        marks += seg[i] === "'" ? 1 : seg[i] === ',' ? -1 : MARKS[seg[i]];
        i++;
      }
      const [deg, alter] = CHROMA[name] || [DEG[name], 0];
      cell.push({ note: true, deg, alter, marks });
      continue;
    }
    warn(`Unrecognised character "${ch}" ignored`);
    i++;
  }
  return beats;
}

function barSlots(beats) {
  const slots = [];
  for (const half of beats) {
    const h = half.length;
    for (const quarters of half) {
      const q = quarters.length;
      for (const items of quarters) {
        const dur = 1 / h / q;
        if (items.length === 0) slots.push({ item: null, dur });
        else for (const item of items) slots.push({ item, dur: dur / items.length });
      }
    }
  }
  return slots;
}

function defaultOctave(name) {
  return /^(t|tenor|b|bass|bar|baritone)(s|solo)?\d*$/i.test(name) ? -1 : 0;
}

export function parseSolfa(text) {
  const warnings = [];
  const meta = { title: '', composer: '' };
  const changes = [{ at: 0, key: parseKey('C'), time: { num: 4, den: 4 }, tempo: null }];
  const parts = [];
  const partByName = new Map();
  const octaveOverrides = new Map();

  const maxMeasures = () => parts.reduce((m, p) => Math.max(m, p.measures.length), 0);
  const setChange = (props) => {
    const at = maxMeasures();
    const entry = changes.find((c) => c.at === at);
    if (entry) Object.assign(entry, props);
    else changes.push({ at, ...props });
  };
  const stateAt = (idx) => {
    const st = {};
    for (const c of changes) if (c.at <= idx) Object.assign(st, c);
    return st;
  };

  const getPart = (name) => {
    let p = partByName.get(name.toLowerCase());
    if (!p) {
      p = { name, octave: defaultOctave(name), measures: [], last: null, lineNotes: [], verse: 0 };
      parts.push(p);
      partByName.set(name.toLowerCase(), p);
    }
    return p;
  };

  const lines = text.replace(/\f/g, '\n').split(/\r?\n/);
  lines.forEach((raw, ln) => {
    const line = raw.trim();
    const warn = (msg) => warnings.push(`Line ${ln + 1}: ${msg}`);
    if (!line || line.startsWith('#') || /^[-=*_]{3,}/.test(line) || /^page\b/i.test(line)) return;

    let m;
    if (/^(title|composer|key|time|tempo|octave|direction|parts)\b|^(doh|lah|do|la)\s*(=|is|ke|e\s+ba)\b/i.test(line)) flushCarry(warn);
    if ((m = /^(title|composer|key|time|tempo|octave|direction)\b\s*[:=]?\s*(.*)$/i.exec(line))) {
      const name = m[1].toLowerCase();
      const val = m[2];
      if (name === 'direction') {
        if (!val.trim()) return warn('Direction needs text, e.g. "Direction: Reverently"');
        const at = maxMeasures();
        const entry = changes.find((c) => c.at === at) || (changes.push({ at }), changes[changes.length - 1]);
        entry.words = [...(entry.words || []), val.trim()];
      } else if (name === 'title') meta.title = val;
      else if (name === 'composer') meta.composer = val;
      else if (name === 'key') {
        const k = parseKey(val);
        k ? setChange({ key: k }) : warn(`Cannot read key "${val}"`);
      } else if (name === 'time') {
        const t = parseTime(val);
        t ? setChange({ time: t }) : warn(`Cannot read time signature "${val}"`);
      } else if (name === 'tempo') {
        const n = parseInt(val, 10) || TEMPO_WORDS[val.trim().toLowerCase()] || 0;
        n > 0 ? setChange({ tempo: n }) : warn(`Cannot read tempo "${val}"`);
      } else {
        const om = /^(\w+)\s*[=:]?\s*(-?\d+)$/.exec(val);
        if (!om) return warn('Use "Octave T = -1"');
        octaveOverrides.set(om[1].toLowerCase(), +om[2]);
        const p = partByName.get(om[1].toLowerCase());
        if (p) p.octave = +om[2];
      }
      return;
    }
    if ((m = /^(?:doh|do)\s+(?:e\s+ba|ke\s+ba)\s+([drmfslt])\w*$/i.exec(line))) {
      const cur = stateAt(maxMeasures()).key;
      setChange({ key: shiftKey(cur, m[1].toLowerCase()) });
      return;
    }
    if ((m = /^(doh|lah|do|la)\s*(?:=|is|ke)\s*(.+)$/i.exec(line))) {
      const k = parseKey(`${m[1]} = ${m[2]}`);
      k ? setChange({ key: k }) : warn(`Cannot read key "${line}"`);
      return;
    }
    if ((m = /^parts\s*[:=]\s*(.+)$/i.exec(line))) {
      m[1].split(/[\s,]+/).filter(Boolean).forEach(getPart);
      return;
    }
    if ((m = /^w\s*:\s*(.*)$/i.exec(line))) {
      const last = parts.find((p) => p.lastLineActive);
      if (!last) return warn('Lyrics line with no preceding note line');
      assignLyrics(last, m[1], warn);
      return;
    }
    if ((m = /^([A-Za-z][A-Za-z0-9]*)\s*:\s*(.*)$/.exec(line))) {
      const part = getPart(m[1]);
      if (octaveOverrides.has(part.name.toLowerCase())) part.octave = octaveOverrides.get(part.name.toLowerCase());
      for (const p of parts) p.lastLineActive = p === part;
      parseNoteLine(part, m[2], warn);
      return;
    }
    warn(`Unrecognised line: "${line}"`);
  });
  flushCarry((msg) => warnings.push(msg));

  function parseNoteLine(part, textLine, warn) {
    part.lineNotes = [];
    part.verse = 0;
    textLine = textLine.replace(/\|\|:/g, '|\u2983').replace(/:\|\|/g, '\u2984|');
    const segs = textLine.split(/\|+/);
    const closed = /\|\s*$/.test(textLine);
    segs.forEach((rawSeg, si) => {
      let seg = rawSeg;
      if (!seg.trim()) return;
      let repeatStart = seg.includes('\u2983');
      let repeatEnd = seg.includes('\u2984');
      seg = seg.replace(/[\u2983\u2984]/g, '');
      if (part.carry) {
        const c = part.carry;
        part.carry = null;
        const info0 = beatInfo(stateAt(part.measures.length).time);
        const joined = c.seg + seg;
        if (seg.trim() !== '0' && c.seg.trim() !== '0' && countBeats(joined) <= info0.beats && countBeats(c.seg) < info0.beats) {
          seg = joined;
          repeatStart = repeatStart || c.repeatStart;
        } else {
          emitBar(part, c.seg, c.repeatStart, c.repeatEnd, warn);
        }
      }
      if (si === segs.length - 1 && !closed && seg.trim() !== '0') {
        part.carry = { seg, repeatStart, repeatEnd };
        return;
      }
      emitBar(part, seg, repeatStart, repeatEnd, warn);
    });
  }

  function countBeats(seg) {
    const b = scanBar(seg, () => {});
    while (b.length > 1 && b[b.length - 1].every((h) => h.every((c) => c.length === 0))) b.pop();
    return b.length;
  }

  function flushCarry(warn) {
    for (const p of parts) {
      if (p.carry) {
        const c = p.carry;
        p.carry = null;
        emitBar(p, c.seg, c.repeatStart, c.repeatEnd, warn);
      }
    }
  }

  function emitBar(part, seg, repeatStart, repeatEnd, warn) {
    {
      const idx = part.measures.length;
      const st = stateAt(idx);
      const info = beatInfo(st.time);
      const wholeRest = seg.trim() === '0';
      const beats = wholeRest ? [[[[]]]] : scanBar(seg, warn);
      while (beats.length > info.beats && beats[beats.length - 1].every((h) => h.every((c) => c.length === 0))) beats.pop();
      const slots = wholeRest ? [{ item: null, dur: info.beats }] : barSlots(beats);

      const measure = { index: idx, key: st.key, time: st.time, tempo: st.tempo, events: [], pickup: false, repeatStart, repeatEnd };
      const own = changes.find((c) => c.at === idx);
      if (own && own.words) measure.words = own.words;
      let cum = 0;
      let prevEnd = 0;
      for (const { item, dur } of slots) {
        cum += dur;
        const end = Math.round(cum * info.beatDiv);
        const d = end - prevEnd;
        prevEnd = end;
        if (d <= 0) continue;
        pushSlot(part, measure, item, d);
      }
      if (prevEnd < info.measureDiv) {
        if (idx === 0) measure.pickup = true;
        else {
          warn(`Bar ${idx + 1} of ${part.name} is short (${prevEnd}/${info.measureDiv}); padded with a rest`);
          pushSlot(part, measure, null, info.measureDiv - prevEnd);
        }
      } else if (prevEnd > info.measureDiv) {
        warn(`Bar ${idx + 1} of ${part.name} is too long (${prevEnd}/${info.measureDiv})`);
      }
      part.measures.push(measure);
    }
  }

  function pushSlot(part, measure, item, d) {
    const evs = measure.events;
    const lastInBar = evs[evs.length - 1];
    if (item && item.note) {
      const p = pitchFor(measure.key, item.deg, item.alter, item.marks + part.octave);
      const ev = { kind: 'note', ...p, dur: d, tieStop: false, tieStart: false, lyrics: {} };
      evs.push(ev);
      part.last = ev;
      part.lineNotes.push(ev);
    } else if (item && item.hold) {
      if (lastInBar) lastInBar.dur += d;
      else if (part.last && part.last.kind === 'note') {
        part.last.tieStart = true;
        const ev = { ...part.last, dur: d, tieStop: true, tieStart: false, lyrics: {} };
        evs.push(ev);
        part.last = ev;
      } else if (part.last && part.last.kind === 'rest') {
        const ev = { kind: 'rest', dur: d };
        evs.push(ev);
        part.last = ev;
      } else {
        const ev = { kind: 'rest', dur: d };
        evs.push(ev);
        part.last = ev;
      }
    } else if (lastInBar && lastInBar.kind === 'rest') {
      lastInBar.dur += d;
    } else {
      const ev = { kind: 'rest', dur: d };
      evs.push(ev);
      part.last = ev;
    }
  }

  function assignLyrics(part, textLine, warn) {
    const verse = ++part.verse;
    const syl = [];
    for (const tok of textLine.replace(/[|:]/g, ' ').split(/\s+/).filter(Boolean)) {
      if (tok === '_') { syl.push({ skip: true }); continue; }
      if (tok === '-') { if (syl.length) syl[syl.length - 1].join = true; continue; }
      const pieces = tok.split('-');
      pieces.forEach((txt, i) => {
        if (txt === '') { if (i > 0 && syl.length) syl[syl.length - 1].join = true; return; }
        syl.push({ text: txt, join: i < pieces.length - 1 });
      });
    }
    let prevJoin = false;
    const notes = part.lineNotes;
    syl.forEach((s, k) => {
      if (k >= notes.length) return;
      if (!s.skip) {
        const syllabic = prevJoin ? (s.join ? 'middle' : 'end') : s.join ? 'begin' : 'single';
        let n = k;
        // tied continuations are not new note starts
        notes[n].lyrics[verse] = { text: s.text, syllabic };
      }
      prevJoin = !!s.join;
    });
    const real = notes.filter((n) => !n.tieStop);
    if (syl.length > real.length) warn(`Verse ${verse}: ${syl.length} syllables for ${real.length} notes in ${part.name}`);
  }

  const counts = parts.map((p) => p.measures.length);
  if (new Set(counts).size > 1) {
    warnings.push(`Parts have different bar counts: ${parts.map((p) => `${p.name}=${p.measures.length}`).join(', ')}`);
  }
  if (!parts.length) warnings.push('No music lines found (expected e.g. "S: | d : m | s : - |")');

  return { ...meta, parts, warnings };
}
