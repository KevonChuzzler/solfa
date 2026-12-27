// Barlines in many exported scores are drawn as thin filled rectangles, not text. This finds them in a pdf.js operator list.
// Returns [{ x, y1, y2 }] in the same (y-up) coordinates as the text items.

const mul = (A, B) => [
  A[0] * B[0] + A[1] * B[2], A[0] * B[1] + A[1] * B[3],
  A[2] * B[0] + A[3] * B[2], A[2] * B[1] + A[3] * B[3],
  A[4] * B[0] + A[5] * B[2] + B[4], A[4] * B[1] + A[5] * B[3] + B[5],
];
const apply = (m, x, y) => [x * m[0] + y * m[2] + m[4], x * m[1] + y * m[3] + m[5]];

export function verticalRules(opList, OPS) {
  const out = [];
  let ctm = [1, 0, 0, 1, 0, 0];
  const stack = [];
  let rects = [];
  let lines = [];
  const FILL = new Set([OPS.fill, OPS.eoFill, OPS.fillStroke, OPS.eoFillStroke, OPS.stroke, OPS.closeStroke].filter((x) => x !== undefined));
  const add = (x1, y1, x2, y2) => {
    const [ax, ay] = apply(ctm, x1, y1);
    const [bx, by] = apply(ctm, x2, y2);
    const w = Math.abs(bx - ax);
    const h = Math.abs(by - ay);
    if (w <= 2.5 && h >= 6 && h <= 150) out.push({ x: (ax + bx) / 2, y1: Math.min(ay, by), y2: Math.max(ay, by) });
  };
  opList.fnArray.forEach((fn, i) => {
    const args = opList.argsArray[i];
    if (fn === OPS.save) stack.push(ctm);
    else if (fn === OPS.restore) ctm = stack.pop() || ctm;
    else if (fn === OPS.transform) ctm = mul(args, ctm);
    else if (fn === OPS.constructPath) {
      const [ops, coords] = args;
      let c = 0;
      let cur = null;
      for (const op of ops) {
        if (op === OPS.rectangle) { rects.push(coords.slice(c, c + 4)); c += 4; } else if (op === OPS.moveTo) { cur = [coords[c], coords[c + 1]]; c += 2; } else if (op === OPS.lineTo) {
          const p = [coords[c], coords[c + 1]];
          if (cur) lines.push([cur[0], cur[1], p[0], p[1]]);
          cur = p;
          c += 2;
        } else if (op === OPS.curveTo) c += 6;
        else if (op === OPS.curveTo2 || op === OPS.curveTo3) c += 4;
      }
    } else if (FILL.has(fn)) {
      for (const [x, y, w, h] of rects) add(x, y, x + w, y + h);
      if (fn === OPS.stroke || fn === OPS.closeStroke || fn === OPS.fillStroke) for (const [x1, y1, x2, y2] of lines) if (x1 === x2) add(x1, y1, x2, y2);
      rects = [];
      lines = [];
    } else if (fn === OPS.endPath || fn === OPS.clip || fn === OPS.eoClip) {
      rects = [];
      lines = [];
    }
  });
  return out;
}
