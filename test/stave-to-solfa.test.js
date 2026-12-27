import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DOMParser } from '@xmldom/xmldom';
import { convert } from '../src/index.js';
import { musicXmlToSolfa } from '../src/stave-to-solfa.js';

const reverse = (xml) => musicXmlToSolfa(xml, { DOMParser });
const signature = (score) => score.parts.map((part) => part.measures.map((measure) =>
  measure.events.map((event) => [event.kind, event.step, event.alter, event.octave, event.dur, !!event.tieStart, !!event.tieStop])));

test('MusicXML round trips pitches, rhythms, rests, ties and multiple voices in separate parts', () => {
  const original = convert("Doh = G\nTime: 4/4\nS: | d . r : m : - : s | - : l : t : d' |\nB: | d, : - :  : s, | d, : r, : m, : f, |");
  const result = reverse(original.xml);
  const converted = convert(result.text);
  assert.deepEqual(signature(converted.score), signature(original.score));
  assert.deepEqual(converted.warnings, []);
  assert.match(result.text, /^Doh = G/m);
});

test('imports existing score and reports omitted lyrics', () => {
  const xml = readFileSync(new URL('../examples/sample.musicxml', import.meta.url), 'utf8');
  const result = reverse(xml);
  assert.equal(convert(result.text).score.parts.length, 4);
  assert.ok(result.warnings.some((w) => /Lyrics/.test(w)));
});

test('rejects chords, tuplets and changed keys instead of silently misrepresenting notes', () => {
  const xml = convert('Time: 4/4\nS: | d : r : m : f |').xml;
  assert.throws(() => reverse(xml.replace('<pitch>', '<chord/><pitch>')), /chords/);
  assert.throws(() => reverse(xml.replace('<duration>24</duration>', '<duration>8</duration>')), /quarter-beat/);
  assert.throws(() => reverse(xml.replace('</measure>', '</measure><measure number="2"><attributes><key><fifths>2</fifths></key></attributes></measure>')), /key changes/);
});

test('rejects invalid XML and a tie without its previous note', () => {
  assert.throws(() => reverse('<not-a-score/>'), /partwise MusicXML/);
  const xml = convert('S: | d : r : m : f |').xml;
  assert.throws(() => reverse(xml.replace('<type>quarter</type>', '<tie type="stop"/><type>quarter</type>')), /unmatched tie/);
});

test('preserves notation-only ties across bars', () => {
  const original = convert('Time: 2/4\nS: | d : - | - : r |');
  const notationOnly = original.xml.replace(/<tie type="(?:start|stop)"\/>/g, '');
  assert.deepEqual(signature(convert(reverse(notationOnly).text).score), signature(original.score));
});

test('maps minor to relative major and warns when key is missing', () => {
  const xml = convert('S: | l : t : d : r |').xml;
  const minor = reverse(xml.replace('<fifths>0</fifths>', '<fifths>0</fifths><mode>minor</mode>'));
  assert.match(minor.text, /^Doh = C/m);
  assert.ok(minor.warnings.some((w) => /relative major/.test(w)));
  const missing = reverse(xml.replace(/<key>.*?<\/key>/, ''));
  assert.ok(missing.warnings.some((w) => /assumed C/.test(w)));
});
