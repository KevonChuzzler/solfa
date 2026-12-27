// Guess the time signature from how many beats (":" separators) each bar holds.
// cells: bar texts such as "d : r . m". Returns null when there is no clear answer.
export function inferMeter(cells) {
  const bars = cells.map((c) => c.trim()).filter((c) => c && c !== '0');
  if (bars.length < 2) return null;

  const counts = new Map();
  let quarters = 0;
  let halves = 0;
  let beatTotal = 0;
  for (const bar of bars) {
    const beats = (bar.match(/:/g) || []).length + 1;
    counts.set(beats, (counts.get(beats) || 0) + 1);
    beatTotal += beats;
    // a comma straight after a note letter is an octave mark, not a subdivision
    quarters += (bar.replace(/[drmfslt][aeio]?,/g, '').match(/,/g) || []).length;
    halves += (bar.match(/\./g) || []).length;
  }
  let best = 0;
  let bestN = 0;
  for (const [n, c] of counts) if (c > best || (c === best && n > bestN)) { best = c; bestN = n; }
  const share = best / bars.length;
  if (share < 0.5 || bestN < 2 || bestN > 12) return null;

  const compound = quarters >= 1 && quarters >= 2 * halves && quarters >= 0.4 * bars.length && bestN <= 4;
  const time = compound ? { num: bestN * 3, den: 8 } : { num: bestN, den: 4 };
  return { ...time, compound, share: Math.round(share * 100) / 100, bars: bars.length, quarters, halves, beatTotal };
}
