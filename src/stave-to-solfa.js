import { parseKey, pitchFor } from './parser.js';

const FIFTHS = ['Cb', 'Gb', 'Db', 'Ab', 'Eb', 'Bb', 'F', 'C', 'G', 'D', 'A', 'E', 'B', 'F#', 'C#'];
const LETTERS = 'CDEFGAB';
const SYLLABLES = ['d', 'r', 'm', 'f', 's', 'l', 't'];
const SHARP = ['di', 'ri', null, 'fi', 'si', 'li', null];
const FLAT = [null, 'ra', 'ma', null, 'sa', 'ba', 'ta'];

const children = (node, name) => Array.from(node.children).filter((el) => el.localName === name);
const child = (node, name) => children(node, name)[0];
const text = (node, name) => child(node, name)?.textContent.trim();

function integer(value, label) {
  if (!/^-?\d+$/.test(value || '')) throw new Error(`Invalid or missing ${label}.`);
  const result = Number(value);
  if (!Number.isSafeInteger(result)) throw new Error(`Invalid ${label}.`);
  return result;
}

function pitchSyllable(pitch, key) {
  const step = text(pitch, 'step');
  const degree = (LETTERS.indexOf(step) - LETTERS.indexOf(key.letter) + 7) % 7;
  if (!step || !LETTERS.includes(step) || step.length !== 1) throw new Error('Invalid pitch step.');
  const octave = integer(text(pitch, 'octave'), 'pitch octave');
  const alterText = text(pitch, 'alter');
  const alter = alterText === undefined ? 0 : integer(alterText, 'pitch alteration');
  const base = pitchFor(key, degree, 0, 0);
  const delta = alter - base.alter;
  const syllable = delta === 0 ? SYLLABLES[degree] : delta === 1 ? SHARP[degree] : delta === -1 ? FLAT[degree] : null;
  if (!syllable) throw new Error(`Pitch ${step}${alter ? ` (${alter > 0 ? '+' : ''}${alter})` : ''} cannot be represented in the current solfa spelling.`);
  const marks = octave - base.octave;
  if (Math.abs(marks) > 4) throw new Error('Pitch octave is outside the supported range.');
  return syllable + (marks > 0 ? "'".repeat(marks) : ','.repeat(-marks));
}

// MusicXML must come from an OMR tool or notation editor; a PDF is not MusicXML.
export function musicXmlToSolfa(xml, { DOMParser: Parser = globalThis.DOMParser } = {}) {
  if (!Parser) throw new Error('An XML parser is not available.');
  const doc = new Parser().parseFromString(xml, 'application/xml');
  if (doc.getElementsByTagName('parsererror').length || doc.documentElement?.localName !== 'score-partwise') {
    throw new Error('Expected a valid, uncompressed partwise MusicXML file (.musicxml or .xml).');
  }
  const root = doc.documentElement;
  const parts = children(root, 'part');
  if (!parts.length) throw new Error('The MusicXML file contains no parts.');
  const warnings = new Set(['Check every note, rhythm and key against the original PDF; music recognition can make mistakes.']);
  const lines = [];
  const title = text(child(root, 'work') || root, 'work-title') || text(root, 'movement-title');
  if (title) lines.push(`Title: ${title.replace(/[\r\n]+/g, ' ')}`);
  let commonKey = null;
  let commonTime = null;
  let noteCount = 0;
  for (const [partIndex, part] of parts.entries()) {
    const name = `P${partIndex + 1}`;
    const measures = children(part, 'measure');
    if (!measures.length) throw new Error(`${name} contains no measures.`);
    let key = commonKey, time = commonTime, divisions = null, pendingTie = null;
    const bars = [];
    for (const [measureIndex, measure] of measures.entries()) {
      const where = `${name}, measure ${measure.getAttribute('number') || measureIndex + 1}`;
      const attrs = child(measure, 'attributes');
      if (attrs) {
        if (child(attrs, 'transpose')) throw new Error(`${where}: transposing instruments are not supported.`);
        const d = text(attrs, 'divisions');
        if (d !== undefined) divisions = integer(d, 'divisions');
        const k = child(attrs, 'key');
        if (k) {
          const fifths = integer(text(k, 'fifths'), 'key signature');
          const mode = text(k, 'mode');
          if (fifths < -7 || fifths > 7 || (mode && mode !== 'major' && mode !== 'minor')) throw new Error(`${where}: unsupported key signature or mode.`);
          const next = parseKey(FIFTHS[fifths + 7]);
          if (key && key.fifths !== next.fifths) throw new Error(`${where}: key changes or different part keys are not supported.`);
          key = next;
          if (mode === 'minor') warnings.add('Minor keys use movable doh on the relative major (lah-based minor).');
        }
        const t = child(attrs, 'time');
        if (t) {
          const num = integer(text(t, 'beats'), 'time signature');
          const den = integer(text(t, 'beat-type'), 'time signature');
          if (num < 1 || ![2, 4, 8, 16].includes(den) || children(t, 'beats').length !== 1 || children(t, 'beat-type').length !== 1) throw new Error(`${where}: unsupported time signature.`);
          const next = { num, den };
          if (time && (time.num !== num || time.den !== den)) throw new Error(`${where}: time changes or different part meters are not supported.`);
          time = next;
        }
      }
      if (!key) { key = parseKey('C'); warnings.add('No key signature was supplied; assumed C major / A minor.'); }
      if (!time) throw new Error(`${where}: a time signature is required.`);
      if (!divisions || divisions < 1) throw new Error(`${where}: positive divisions are required.`);
      if (!commonKey) commonKey = key;
      if (!commonTime) commonTime = time;
      if (key.fifths !== commonKey.fifths || time.num !== commonTime.num || time.den !== commonTime.den) throw new Error(`${where}: different part keys or meters are not supported.`);
      const compound = time.den === 8 && time.num > 3 && time.num % 3 === 0;
      const beatDuration = divisions * 4 / time.den * (compound ? 3 : 1);
      const slots = [];
      let voice = null, staff = null;
      for (const el of Array.from(measure.children)) {
        if (['backup', 'forward'].includes(el.localName)) throw new Error(`${where}: overlapping voices or skipped time are not supported.`);
        if (el.localName !== 'note') {
          if (['direction', 'barline', 'harmony'].includes(el.localName)) warnings.add('Lyrics, directions, repeats and other notation are not included in the solfa output.');
          continue;
        }
        if (child(el, 'grace') || child(el, 'chord') || child(el, 'unpitched')) throw new Error(`${where}: grace notes, chords and unpitched notes are not supported.`);
        const v = text(el, 'voice') || '1', s = text(el, 'staff') || '1';
        if ((voice && voice !== v) || (staff && staff !== s)) throw new Error(`${where}: multiple voices or staves in one part are not supported.`);
        voice = v; staff = s;
        if (child(el, 'lyric') || child(el, 'notations')) warnings.add('Lyrics, directions, repeats and other notation are not included in the solfa output.');
        const duration = integer(text(el, 'duration'), 'note duration');
        const count = duration * 4 / beatDuration;
        if (duration <= 0 || !Number.isInteger(count)) throw new Error(`${where}: rhythm is not representable in quarter-beat subdivisions (for example, tuplets).`);
        const beats = compound ? time.num / 3 : time.num;
        if (count > beats * 4 || slots.length + count > beats * 4) throw new Error(`${where}: overfull measure.`);
        const rest = !!child(el, 'rest');
        const pitch = child(el, 'pitch');
        if (!rest && !pitch) throw new Error(`${where}: note has no pitch.`);
        const syllable = rest ? '' : pitchSyllable(pitch, key);
        const notations = child(el, 'notations');
        const ties = [...children(el, 'tie'), ...(notations ? children(notations, 'tied') : [])].map((tie) => tie.getAttribute('type'));
        if (ties.some((type) => type !== 'start' && type !== 'stop')) throw new Error(`${where}: unsupported tie type.`);
        const stop = ties.includes('stop'), start = ties.includes('start');
        if (stop && (!pendingTie || pendingTie !== syllable)) throw new Error(`${where}: unmatched tie.`);
        if (pendingTie && !stop) throw new Error(`${where}: interrupted tie.`);
        if (rest && (stop || start)) throw new Error(`${where}: tied rests are not supported.`);
        slots.push(stop ? '-' : syllable);
        for (let i = 1; i < count; i++) slots.push(rest ? '' : '-');
        pendingTie = start ? syllable : null;
        if (!rest) noteCount++;
      }
      const beats = compound ? time.num / 3 : time.num;
      if (!slots.length || slots.length > beats * 4 || slots.length % 4 !== 0 || (measureIndex > 0 && slots.length !== beats * 4)) {
        throw new Error(`${where}: incomplete or overfull measure cannot be represented safely.`);
      }
      const beatText = [];
      for (let i = 0; i < slots.length; i += 4) beatText.push(`${slots[i]} , ${slots[i + 1]} . ${slots[i + 2]} , ${slots[i + 3]}`);
      bars.push(beatText.join(' : '));
    }
    if (pendingTie) throw new Error(`${name}: the final tie is incomplete.`);
    lines.push(`${name}: | ${bars.join(' | ')} |`);
  }
  if (!noteCount) throw new Error('The score contains no pitched notes.');
  lines.unshift(`Doh = ${FIFTHS[commonKey.fifths + 7]}`, `Time: ${commonTime.num}/${commonTime.den}`);
  warnings.add('Parts are named P1, P2, and so on, in MusicXML order.');
  return { text: lines.join('\n'), warnings: [...warnings] };
}
