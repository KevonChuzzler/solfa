// Cleans OCR/PDF text of tonic solfa into the converter's text format.
import { nullLogger } from './logger.js';

const SUBSCRIPT = { '\u2081': 1, '\u2082': 2, '\u2083': 3 };
const SUPERSCRIPT = { '\u00b9': 1, '\u00b2': 2, '\u00b3': 3 };

// "sop tutti |", "alto1 tutti |", "S: |", "bass |" etc. before the first barline
const LABEL = /^(?:(?:sop(?:rano)?|alto|tenor|bass)\d*\s*(?:tutti|solo)?\s*:?|[satbSATB]\d*:|[A-Za-z]{3,10}\s*:)\s*(?=\|)/i;

export function normalizeLine(line) {
  let s = line
    .replace(/[\u00a6\u2502\u01c0\u2223\uff5c\u2016\u2503]/g, '|')
    .replace(/[\u00b7\u2022\u2219\u2024]/g, '.')
    .replace(/[\u2014\u2013\u2212]/g, '-')
    .replace(/_+/g, ' ')
    .replace(/;/g, ':')
    .replace(/[\u2018\u2019\u2032`]/g, "'");
  s = s.replace(/([drmfsltDRMFSLT][a-z]?)([\u2081-\u2083])/g, (_, n, d) => n + ','.repeat(SUBSCRIPT[d]));
  s = s.replace(/([drmfsltDRMFSLT][a-z]?)([\u00b9\u00b2\u00b3])/g, (_, n, d) => n + "'".repeat(SUPERSCRIPT[d]));
  // PDFs often flatten subscripts to plain digits ("m1" = low m). Digits only count right after a syllable.
  s = s.replace(/(^|[^A-Za-z0-9])([drmfsltDRMFSLT][eia]?)([1-3])(?![A-Za-z0-9])/g, (_, pre, n, d) => pre + n + ','.repeat(+d));
  return s;
}

// Explains why a line is or isn't treated as music (used for logging and tests).
export function classifyLine(line) {
  const norm = normalizeLine(line);
  const s = norm.replace(LABEL, '');
  const labelled = s !== norm;
  if (!/\|/.test(s)) return { note: false, reason: 'no barline', body: s };
  const body = s.replace(/[\s|:.,'\-]/g, '');
  if (!body) {
    return labelled
      ? { note: true, reason: 'rest bar', ratio: 1, body: s }
      : { note: false, reason: 'only separators', body: s };
  }
  const rest = body.replace(/[DRMFSLT]/g, (c) => c.toLowerCase()).replace(/[drmfslt][eia]?/g, '');
  const ratio = (body.length - rest.length) / body.length;
  return ratio >= 0.7
    ? { note: true, reason: 'ok', ratio, body: s }
    : { note: false, reason: `only ${Math.round(ratio * 100)}% solfa characters`, ratio, body: s };
}

export const isNoteLine = (line) => classifyLine(line).note;

const HEADER = /^(title|composer|key|time|tempo|octave|direction)\b|^(doh|lah)\s*(=|is|ke)/i;

// Note lines in each system (blank-line separated) go to the given part names in order;
// non-music lines right after a note line are lyrics.
export function ocrToSolfaText(raw, { parts = ['S'], logger = nullLogger } = {}) {
  const out = [];
  let slot = 0;
  let lastWasNote = false;
  const stats = { lines: 0, header: 0, note: 0, lyric: 0, ignored: 0 };
  raw.split(/\r?\n|\f/).forEach((original, i) => {
    const line = original.trim();
    if (!line) { slot = 0; lastWasNote = false; return; }
    stats.lines++;
    if (HEADER.test(line)) {
      out.push(line); lastWasNote = false; stats.header++;
      logger.debug('ocr', `line ${i + 1}: header`, { text: line });
      return;
    }
    const c = classifyLine(line);
    if (c.note) {
      const body = c.body.replace(/[DRMFSLT]/g, (ch) => ch.toLowerCase());
      out.push(`${parts[slot % parts.length]}: ${body}`);
      logger.debug('ocr', `line ${i + 1}: music -> ${parts[slot % parts.length]}`, { text: line, cleaned: body });
      slot++; lastWasNote = true; stats.note++;
    } else if (lastWasNote) {
      out.push(`w: ${line}`); stats.lyric++;
      logger.debug('ocr', `line ${i + 1}: lyric`, { text: line });
    } else {
      out.push(`# ${line}`); stats.ignored++;
      logger.debug('ocr', `line ${i + 1}: ignored (${c.reason})`, { text: line });
    }
  });
  logger.info('ocr', 'classified text', stats);
  if (stats.lines && !stats.note) {
    logger.warn('ocr', 'no music lines recognised; enable debug logging to see why each line was rejected', stats);
  }
  return out.join('\n');
}
