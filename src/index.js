import { parseSolfa } from './parser.js';
import { toMusicXML } from './musicxml.js';
import { ocrToSolfaText } from './ocr.js';
import { createLogger, nullLogger } from './logger.js';
import { inferMeter } from './meter.js';
import { layoutPagesToSolfa } from './layout.js';

export function convert(text, { logger = nullLogger } = {}) {
  logger.info('convert', 'start', { chars: text.length, lines: text.split(/\r?\n/).length });
  const t0 = Date.now();
  if (!/^\s*time\b/im.test(text)) {
    const cells = [];
    for (const l of text.split(/\r?\n/)) {
      const m = /^\s*(?!w\s*:)[A-Za-z][A-Za-z0-9]*\s*:\s*(.+\|.*)$/.exec(l);
      if (m) cells.push(...m[1].split(/\|+/));
    }
    const meter = inferMeter(cells);
    if (meter) {
      logger.info('convert', 'no Time: line; inferred time signature', meter);
      text = `Time: ${meter.num}/${meter.den}\n${text}`;
    }
  }
  let score;
  try {
    score = parseSolfa(text);
  } catch (e) {
    logger.error('convert', `parse failed: ${e.message}`, { stack: e.stack });
    throw e;
  }
  for (const p of score.parts) {
    logger.info('convert', `part ${p.name}`, { bars: p.measures.length, notes: p.measures.reduce((n, m) => n + m.events.filter((e) => e.kind === 'note').length, 0) });
  }
  for (const w of score.warnings) logger.warn('convert', w);
  const xml = toMusicXML(score);
  logger.info('convert', 'done', { parts: score.parts.length, warnings: score.warnings.length, xmlBytes: xml.length, ms: Date.now() - t0 });
  return { xml, warnings: score.warnings, score };
}

export { scoreToNotes, renderPiano, encodeWav } from './playback.js';
export { parseSolfa, toMusicXML, ocrToSolfaText, createLogger, layoutPagesToSolfa, inferMeter };
