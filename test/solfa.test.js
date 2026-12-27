import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { convert, parseSolfa, createLogger, layoutPagesToSolfa, scoreToNotes, renderPiano, encodeWav } from '../src/index.js';
import { splitDuration } from '../src/musicxml.js';
import { ocrToSolfaText, isNoteLine } from '../src/ocr.js';

const pitches = (score, p = 0) =>
  score.parts[p].measures.flatMap((m) => m.events).filter((e) => e.kind === 'note').map((e) => `${e.step}${e.alter > 0 ? '#' : e.alter < 0 ? 'b' : ''}${e.octave}`);

test('maps syllables to pitches in G (doh = G4)', () => {
  const s = parseSolfa("Doh = G\nS: | d : r : m : f | s : l : t : d' |");
  assert.deepEqual(pitches(s), ['G4', 'A4', 'B4', 'C5', 'D5', 'E5', 'F#5', 'G5']);
  assert.deepEqual(s.warnings, []);
});

test('chromatics and octave marks', () => {
  const s = parseSolfa("Doh = C\nS: | d : fe : ta : d, |");
  assert.deepEqual(pitches(s), ['C4', 'F#4', 'Bb4', 'C3']);
});

test('flat key and lah-based minor', () => {
  assert.equal(parseSolfa('Doh = Bb\nS: | d : - |').parts[0].measures[0].key.fifths, -2);
  const k = parseSolfa('Lah = A\nTime: 2/4\nS: | l : m |').parts[0].measures[0].key;
  assert.equal(k.fifths, 0);
  assert.equal(k.letter, 'C');
});

test('half beats, quarter beats and holds produce correct durations', () => {
  const s = parseSolfa('Time: 4/4\nS: | d . r : m , f . s , l : - |');
  assert.deepEqual(s.parts[0].measures[0].events.map((e) => e.dur), [12, 12, 6, 6, 6, 30]);
  assert.deepEqual(s.warnings, []);
});

test('holds across a barline become tied notes', () => {
  const s = parseSolfa('Time: 2/4\nS: | d : - | - : r |');
  const [m1, m2] = s.parts[0].measures;
  assert.equal(m1.events[0].tieStart, true);
  assert.equal(m2.events[0].tieStop, true);
  assert.equal(m2.events[0].step, m1.events[0].step);
  const { xml } = convert('Time: 2/4\nS: | d : - | - : r |');
  assert.match(xml, /<tie type="start"\/>/);
  assert.match(xml, /<tie type="stop"\/>/);
});

test('short bars warn and are padded; first short bar is a pickup', () => {
  const pick = parseSolfa('Time: 4/4\nS: | s : | d : - : - : - |');
  assert.equal(pick.parts[0].measures[0].pickup, true);
  assert.deepEqual(pick.warnings, []);
  const short = parseSolfa('Time: 4/4\nS: | d : - : - : - | d : r |');
  assert.equal(short.warnings.length, 1);
  assert.equal(short.parts[0].measures[1].events.reduce((a, e) => a + e.dur, 0), 96);
});

test('compound meter 6/8 has two beats per bar', () => {
  const s = parseSolfa('Time: 6/8\nS: | d : r |');
  assert.deepEqual(s.parts[0].measures[0].events.map((e) => e.dur), [36, 36]);
});

test('lyrics are attached with syllabic info', () => {
  const s = parseSolfa('Time: 4/4\nS: | d : r : m : f |\nw: Glo-ry to _');
  const ev = s.parts[0].measures[0].events;
  assert.deepEqual(ev[0].lyrics[1], { text: 'Glo', syllabic: 'begin' });
  assert.deepEqual(ev[1].lyrics[1], { text: 'ry', syllabic: 'end' });
  assert.deepEqual(ev[2].lyrics[1], { text: 'to', syllabic: 'single' });
  assert.equal(ev[3].lyrics[1], undefined);
});

test('splitDuration handles dotted, tied and triplet values', () => {
  assert.deepEqual(splitDuration(36), [{ dur: 36, type: 'quarter', dots: 1 }]);
  assert.equal(splitDuration(120).length, 2);
  assert.equal(splitDuration(8)[0].triplet, true);
});

test('PDF-style text: flattened subscript digits and voice labels are recognised', () => {
  assert.equal(isNoteLine('d : -.s1 |m1 :d'), true);
  assert.equal(isNoteLine('d : |d :d , -, m'), true);
  assert.equal(isNoteLine('Si - - -'), false);
  const text = ocrToSolfaText('sop tutti | :\nalto1 tutti | :\nd1 : - | - :m1', { parts: ['S', 'A', 'T'] });
  assert.match(text, /^S: \| :/m);
  assert.match(text, /^A: \| :/m);
  assert.match(text, /^T: d, : - \| - :m,/m);
});

test('logger records levels, audit entries and respects the threshold', () => {
  const log = createLogger({ level: 'info' });
  log.debug('x', 'hidden');
  log.info('x', 'shown', { a: 1 });
  log.audit('clicked');
  log.setLevel('debug');
  log.debug('x', 'now shown');
  assert.deepEqual(log.entries().map((e) => e.message), ['shown', 'clicked', 'now shown']);
  assert.equal(log.entries()[1].category, 'audit');
  assert.match(log.toText(), /\[x\] shown \{"a":1\}/);
});

test('convert logs part stats and warnings', () => {
  const log = createLogger({ level: 'debug' });
  convert('Time: 4/4\nS: | d : - : - : - | d : r |', { logger: log });
  const msgs = log.entries().map((e) => e.message);
  assert.ok(msgs.includes('part S'));
  assert.ok(log.entries().some((e) => e.level === 'warn' && /short/.test(e.message)));
});

function checkWellFormed(xml) {
  const stack = [];
  for (const m of xml.matchAll(/<(\/?)([A-Za-z][\w-]*)[^>]*?(\/?)>/g)) {
    if (m[3]) continue;
    if (m[1]) assert.equal(stack.pop(), m[2]);
    else stack.push(m[2]);
  }
  assert.equal(stack.length, 0);
}

test('sample multi-page SATB converts cleanly to well-formed MusicXML', () => {
  const { xml, warnings, score } = convert(readFileSync(new URL('../examples/sample.txt', import.meta.url), 'utf8'));
  assert.deepEqual(warnings, []);
  assert.equal(score.parts.length, 4);
  assert.ok(score.parts.every((p) => p.measures.length === 8));
  checkWellFormed(xml);
  assert.match(xml, /<score-partwise version="3.1">/);
  assert.match(xml, /<fifths>1<\/fifths>/);
  assert.match(xml, /<sign>F<\/sign>/); // bass clef chosen automatically
});

test('OCR cleanup normalises symbols and assigns parts and lyrics', () => {
  assert.equal(isNoteLine('¦ d : m ¦ s : - ¦'), true);
  assert.equal(isNoteLine('Glory to God in the highest'), false);
  const text = ocrToSolfaText('Doh = G\nD : M ¦ S : - ¦\nGlo-ry to\nS₁ : D ¦ M : - ¦', { parts: ['S', 'A'] });
  assert.match(text, /^S: d : m \| s : - \|/m);
  assert.match(text, /^w: Glo-ry to/m);
  assert.match(text, /^A: s, : d \| m : - \|/m);
});

test('solfa-syllable key, tempo word and meter inference', () => {
  const r = convert('Doh ke ma\nTempo: moderato\nS: | d : r : m | f : s : l |');
  assert.equal(r.score.parts[0].measures[0].time.num, 3);
  assert.equal(r.score.parts[0].measures[0].key.letter, 'E');
  assert.equal(r.score.parts[0].measures[0].key.alter, -1);
  assert.equal(r.score.parts[0].measures[0].tempo, 100);
});

test('"Doh e ba Soh" moves doh to the old soh (E♭ -> B♭)', () => {
  const s = parseSolfa('Time: 2/4\nDoh ke ma\nS: d : r | m : f\nDoh e ba Soh\nS: d : r | m : f');
  assert.equal(s.parts[0].measures[2].key.letter, 'B');
  assert.equal(s.parts[0].measures[2].key.alter, -1);
});

test('piano playback: timing, ties, per-voice rendering and WAV encoding', () => {
  const { score } = convert('Time: 2/4\nTempo: 120\nDoh = C\nS: d : - | r : r\nA: m : m | f : -');
  const { notes, seconds } = scoreToNotes(score);
  assert.equal(seconds, 2);
  const s0 = notes.filter((n) => n.part === 0);
  assert.equal(s0.length, 3);
  assert.equal(s0[0].dur, 1);
  assert.equal(s0[1].start, 1);
  const all = renderPiano(score);
  const one = renderPiano(score, { parts: [1] });
  assert.equal(one.notes, 3);
  assert.ok(all.notes > one.notes && all.samples.some((x) => x !== 0));
  const wav = encodeWav(one.samples, one.sampleRate);
  assert.equal(String.fromCharCode(...wav.slice(0, 4)), 'RIFF');
  assert.equal(wav.length, 44 + one.samples.length * 2);
});

test('whole-bar rest, repeats and a bar split across two lines', () => {
  const s = parseSolfa('Time: 2/4\nParts: S A\nS: ||: d : r | m : f :||\nA: 0 | 0 | 0 | 0 | 0\nS: d : - | -\nS: : r | s : -');
  assert.equal(s.parts[1].measures[0].events[0].kind, 'rest');
  assert.ok(s.parts[0].measures[0].repeatStart && s.parts[0].measures[1].repeatEnd);
  assert.equal(s.warnings.length, 0);
});

test('grid layout reader aligns rows by barlines and reads sub-octave marks', () => {
  const mk = (str, x, y, h = 11) => ({ str, x, y, w: 4 * str.length, h });
  const row = (y, cells) => cells.flatMap((c, i) => [mk(c, 80 + i * 60, y), mk('|', 130 + i * 60, y)]);
  const items = [
    ...row(300, ['d :r', 'm :f']), ...row(287, ['s', 'l']), mk('1', 86, 285, 7),
    mk('Si', 80, 273), mk('o', 140, 273),
  ];
  const text = layoutPagesToSolfa([items]);
  assert.match(text, /^[A-Za-z0-9]+: d :r \| m :f/m);
  assert.match(text, /: s₁ \| l/m);
  assert.equal(convert(text).score.parts.length, 2);
});
test('performance directions from text and from a PDF layout become MusicXML words and dynamics', () => {
  const { xml } = convert('Direction: Reverently\nDirection: mf\nS: d : r : m | f : s : l\nDirection: rit.\nS: s : - : -');
  assert.match(xml, /<words font-style="italic">Reverently<\/words>/);
  assert.match(xml, /<dynamics><mf\/><\/dynamics>/);
  assert.match(xml, /<words font-style="italic">rit\.<\/words>/);
  const mk = (str, x, y, h = 11) => ({ str, x, y, w: 4 * str.length, h });
  const row = (y, cells) => cells.flatMap((c, i) => [mk(c, 80 + i * 60, y), mk('|', 130 + i * 60, y)]);
  const text = layoutPagesToSolfa([[mk('Reverently', 80, 330), ...row(300, ['d :r', 'm :f']), ...row(287, ['s', 'l'])]]);
  assert.match(text, /^Direction: Reverently$/m);
});
