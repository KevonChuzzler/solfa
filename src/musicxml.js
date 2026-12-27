import { DIVISIONS, beatInfo } from './parser.js';

const STANDARD = [
  [96, 'whole', 0], [72, 'half', 1], [48, 'half', 0], [36, 'quarter', 1], [24, 'quarter', 0],
  [18, 'eighth', 1], [12, 'eighth', 0], [9, '16th', 1], [6, '16th', 0], [3, '32nd', 0],
];
const TRIPLET = { 16: 'quarter', 8: 'eighth', 4: '16th' };

const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

// Split a duration into notatable pieces. Each piece: { dur, type, dots, triplet }.
export function splitDuration(dur) {
  const exact = STANDARD.find(([d]) => d === dur);
  if (exact) return [{ dur, type: exact[1], dots: exact[2] }];
  if (TRIPLET[dur]) return [{ dur, type: TRIPLET[dur], dots: 0, triplet: true }];
  const out = [];
  let left = dur;
  while (left > 0) {
    const s = STANDARD.find(([d]) => d <= left);
    if (!s) { out.push({ dur: left, type: '32nd', dots: 0 }); break; }
    out.push({ dur: s[0], type: s[1], dots: s[2] });
    left -= s[0];
  }
  return out;
}

function pickClef(part) {
  const notes = part.measures.flatMap((m) => m.events).filter((e) => e.kind === 'note');
  if (!notes.length) return { sign: 'G', line: 2 };
  const avg = notes.reduce((s, n) => s + n.midi, 0) / notes.length;
  if (avg >= 57) return { sign: 'G', line: 2 };
  if (avg >= 45) return { sign: 'G', line: 2, octave: -1 };
  return { sign: 'F', line: 4 };
}

function noteXml(ev, piece, first, last) {
  const tieStop = ev.tieStop || !first;
  const tieStart = ev.tieStart || !last;
  let x = '<note>';
  if (ev.kind === 'rest') x += '<rest/>';
  else {
    x += `<pitch><step>${ev.step}</step>${ev.alter ? `<alter>${ev.alter}</alter>` : ''}<octave>${ev.octave}</octave></pitch>`;
  }
  x += `<duration>${piece.dur}</duration>`;
  if (ev.kind === 'note') {
    if (tieStop) x += '<tie type="stop"/>';
    if (tieStart) x += '<tie type="start"/>';
  }
  x += `<type>${piece.type}</type>${'<dot/>'.repeat(piece.dots)}`;
  if (piece.triplet) x += '<time-modification><actual-notes>3</actual-notes><normal-notes>2</normal-notes></time-modification>';
  if (ev.kind === 'note') {
    if (tieStop || tieStart) {
      x += '<notations>' + (tieStop ? '<tied type="stop"/>' : '') + (tieStart ? '<tied type="start"/>' : '') + '</notations>';
    }
    if (first) {
      for (const [v, l] of Object.entries(ev.lyrics || {})) {
        x += `<lyric number="${v}"><syllabic>${l.syllabic}</syllabic><text>${esc(l.text)}</text></lyric>`;
      }
    }
  }
  return x + '</note>';
}

export function toMusicXML(score) {
  let x = '<?xml version="1.0" encoding="UTF-8"?>\n';
  x += '<!DOCTYPE score-partwise PUBLIC "-//Recordare//DTD MusicXML 3.1 Partwise//EN" "http://www.musicxml.org/dtds/partwise.dtd">\n';
  x += '<score-partwise version="3.1">\n';
  x += `<work><work-title>${esc(score.title || 'Untitled')}</work-title></work>\n`;
  x += '<identification>';
  if (score.composer) x += `<creator type="composer">${esc(score.composer)}</creator>`;
  x += '<encoding><software>solfa2xml</software></encoding></identification>\n';
  x += '<part-list>';
  score.parts.forEach((p, i) => { x += `<score-part id="P${i + 1}"><part-name>${esc(p.name)}</part-name></score-part>`; });
  x += '</part-list>\n';

  score.parts.forEach((part, pi) => {
    x += `<part id="P${pi + 1}">\n`;
    const clef = pickClef(part);
    let prev = null;
    part.measures.forEach((m, mi) => {
      x += `<measure number="${m.pickup ? 0 : mi + (part.measures[0].pickup ? 0 : 1)}"${m.pickup ? ' implicit="yes"' : ''}>`;
      if (m.repeatStart) x += '<barline location="left"><bar-style>heavy-light</bar-style><repeat direction="forward"/></barline>';
      const keyChanged = !prev || prev.key.fifths !== m.key.fifths;
      const timeChanged = !prev || prev.time.num !== m.time.num || prev.time.den !== m.time.den;
      if (!prev || keyChanged || timeChanged) {
        x += '<attributes>';
        if (!prev) x += `<divisions>${DIVISIONS}</divisions>`;
        if (keyChanged) x += `<key><fifths>${m.key.fifths}</fifths></key>`;
        if (timeChanged) x += `<time><beats>${m.time.num}</beats><beat-type>${m.time.den}</beat-type></time>`;
        if (!prev) {
          x += `<clef><sign>${clef.sign}</sign><line>${clef.line}</line>${clef.octave ? `<clef-octave-change>${clef.octave}</clef-octave-change>` : ''}</clef>`;
        }
        x += '</attributes>';
      }
      if (pi === 0 && m.tempo && (!prev || prev.tempo !== m.tempo)) {
        x += `<direction placement="above"><direction-type><metronome><beat-unit>quarter</beat-unit><per-minute>${m.tempo}</per-minute></metronome></direction-type><sound tempo="${m.tempo}"/></direction>`;
      }
      if (pi === 0 && m.words) {
        for (const w of m.words) {
          const dyn = /^(ppp|pp|p|mp|mf|f|ff|fff|sfz|fp)$/i.exec(w.trim());
          x += dyn
            ? `<direction placement="below"><direction-type><dynamics><${dyn[1].toLowerCase()}/></dynamics></direction-type></direction>`
            : `<direction placement="above"><direction-type><words font-style="italic">${esc(w)}</words></direction-type></direction>`;
        }
      }
      for (const ev of m.events) {
        const pieces = splitDuration(ev.dur);
        pieces.forEach((piece, k) => { x += noteXml(ev, piece, k === 0, k === pieces.length - 1); });
      }
      if (m.repeatEnd) x += '<barline location="right"><bar-style>light-heavy</bar-style><repeat direction="backward"/></barline>';
      else if (mi === part.measures.length - 1) x += '<barline location="right"><bar-style>light-heavy</bar-style></barline>';
      x += '</measure>\n';
      prev = m;
    });
    x += '</part>\n';
  });
  return x + '</score-partwise>\n';
}

export { beatInfo };
