import { DIVISIONS } from './parser.js';

const DEFAULT_TEMPO = 90;
const HARMONICS = [1, 0.55, 0.3, 0.18, 0.1];

/** Flatten the score into timed notes: { part, midi, start, dur } in seconds. Ties are merged. */
export function scoreToNotes(score) {
  const bars = Math.max(0, ...score.parts.map((p) => p.measures.length));
  const barDiv = [];
  const tempo = [];
  let t = DEFAULT_TEMPO;
  for (let i = 0; i < bars; i++) {
    let len = 0;
    for (const p of score.parts) {
      const m = p.measures[i];
      if (!m) continue;
      len = Math.max(len, m.events.reduce((s, e) => s + e.dur, 0));
      if (m.tempo) t = m.tempo;
    }
    barDiv.push(len);
    tempo.push(t);
  }
  const barStart = [];
  let at = 0;
  for (let i = 0; i < bars; i++) {
    barStart.push(at);
    at += (barDiv[i] / DIVISIONS) * (60 / tempo[i]);
  }
  const notes = [];
  score.parts.forEach((p, pi) => {
    let last = null;
    p.measures.forEach((m, i) => {
      const sec = 60 / tempo[i] / DIVISIONS;
      let off = 0;
      for (const e of m.events) {
        if (e.kind === 'note') {
          if (e.tieStop && last) last.dur += e.dur * sec;
          else {
            last = { part: pi, midi: e.midi, start: barStart[i] + off * sec, dur: e.dur * sec };
            notes.push(last);
          }
        } else last = null;
        off += e.dur;
      }
    });
  });
  return { notes, seconds: at };
}

function addPianoNote(buf, sr, n, gain) {
  const f0 = 440 * 2 ** ((n.midi - 69) / 12);
  const decay = 1.1 + Math.max(0, n.midi - 48) * 0.035;
  const rel = 0.1;
  const total = Math.min(n.dur + rel, 4);
  const first = Math.floor(n.start * sr);
  const count = Math.min(Math.floor(total * sr), buf.length - first);
  if (count <= 0) return;
  const velocity = 0.8;
  HARMONICS.forEach((h, k) => {
    const f = f0 * (k + 1);
    if (f > sr / 2.2) return;
    const w = (2 * Math.PI * f) / sr;
    const cr = Math.cos(w);
    const sr2 = Math.sin(w);
    const hd = decay * (1 + k * 0.6);
    let re = 1;
    let im = 0;
    for (let i = 0; i < count; i++) {
      const t = i / sr;
      let env = Math.exp(-t * hd);
      if (t < 0.005) env *= t / 0.005;
      if (t > n.dur) env *= Math.max(0, 1 - (t - n.dur) / rel);
      buf[first + i] += im * env * h * gain * velocity;
      const nr = re * cr - im * sr2;
      im = re * sr2 + im * cr;
      re = nr;
    }
  });
}

/** Render the chosen parts (indexes; default all) with a piano-like tone. Returns { samples, sampleRate }. */
export function renderPiano(score, { parts, sampleRate = 22050 } = {}) {
  const { notes, seconds } = scoreToNotes(score);
  const chosen = new Set(parts || score.parts.map((_, i) => i));
  const picked = notes.filter((n) => chosen.has(n.part));
  const samples = new Float32Array(Math.ceil((seconds + 1.5) * sampleRate));
  for (const n of picked) addPianoNote(samples, sampleRate, n, 0.25);
  let peak = 0;
  for (let i = 0; i < samples.length; i++) peak = Math.max(peak, Math.abs(samples[i]));
  if (peak > 0) {
    const g = 0.9 / peak;
    for (let i = 0; i < samples.length; i++) samples[i] *= g;
  }
  return { samples, sampleRate, seconds, notes: picked.length };
}

/** 16-bit mono WAV file bytes. */
export function encodeWav(samples, sampleRate) {
  const out = new Uint8Array(44 + samples.length * 2);
  const v = new DataView(out.buffer);
  const str = (o, s) => [...s].forEach((c, i) => v.setUint8(o + i, c.charCodeAt(0)));
  str(0, 'RIFF'); v.setUint32(4, 36 + samples.length * 2, true); str(8, 'WAVE');
  str(12, 'fmt '); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
  v.setUint32(24, sampleRate, true); v.setUint32(28, sampleRate * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true);
  str(36, 'data'); v.setUint32(40, samples.length * 2, true);
  for (let i = 0; i < samples.length; i++) v.setInt16(44 + i * 2, Math.max(-1, Math.min(1, samples[i])) * 32767, true);
  return out;
}
