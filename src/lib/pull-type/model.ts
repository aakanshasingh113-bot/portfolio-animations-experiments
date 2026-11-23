/**
 * PULL TYPE — pure composition model.
 *
 * Everything here works in logical poster coordinates (1080 × 1350) and has
 * no DOM dependency, so it is shared by the preview, the export and the tests.
 */

export const POSTER_W = 1080;
export const POSTER_H = 1350;
export const MAX_CHARS = 16;

/** Outer safety margin: no ink may cross it under supported movement. */
export const POSTER_MARGIN = 64;

/** Deformation tuning, normalised to the rendered em. */
export const TUNING = {
  maxPullEm: 0.5, // absolute offset limit, relative to the neutral layout
  stretch: 0.35, // +35 % along the pull at maximum
  compress: 0.15, // −15 % across the pull at maximum
  tiltDeg: 12, // tilt following horizontal pull
  leanDeg: 3, // neighbours lean toward the pulled letter
  maxLeanDeg: 5,
  /** Share of the active letter's movement passed to the n-th editable neighbour. */
  neighbourWeights: [0.32, 0.09, 0.025],
  /** Multiplier applied for every space crossed on the way to a neighbour. */
  spaceBreak: 0.3,
} as const;

export const SUPPORTED = /^[A-Za-z0-9 .'\-]*$/;

export type Pose = { dx: number; dy: number; lean: number };
export const NEUTRAL: Pose = { dx: 0, dy: 0, lean: 0 };

export type Glyph = {
  char: string;
  index: number; // position in the text
  editable: boolean; // spaces are false
  ordinal: number; // 1-based position among editable glyphs (0 for spaces)
  x: number; // pen position (left of advance)
  baseline: number;
  cx: number; // visual (ink) centre
  cy: number;
  halfW: number; // half ink extents
  halfH: number;
};

export type Layout = {
  text: string;
  fontSize: number;
  font: string; // CSS font shorthand at fontSize
  glyphs: Glyph[];
  editableCount: number;
};

/* ------------------------------------------------------------------ text */

export type TextCheck =
  | { ok: true; text: string }
  | { ok: false; reason: "empty" | "unsupported" | "too-long"; message: string; bad?: string[] };

export function checkText(raw: string): TextCheck {
  if (raw.trim().length === 0) {
    return { ok: false, reason: "empty", message: "Type something to start." };
  }
  if (!SUPPORTED.test(raw)) {
    const bad = Array.from(new Set(Array.from(raw).filter((c) => !SUPPORTED.test(c))));
    return {
      ok: false,
      reason: "unsupported",
      bad,
      message: `${bad.map((c) => (c === "\t" ? "tab" : `“${c}”`)).join(" ")} can’t be drawn yet. Use letters A–Z, digits, spaces, hyphens, periods and apostrophes.`,
    };
  }
  if (Array.from(raw).length > MAX_CHARS) {
    return { ok: false, reason: "too-long", message: `Keep it to ${MAX_CHARS} characters, including spaces.` };
  }
  return { ok: true, text: raw };
}

export function fileNameFor(text: string): string {
  const slug = text
    .toLowerCase()
    .replace(/'/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return `pull-type-${slug || "poster"}.png`;
}

/* ---------------------------------------------------------------- layout */

/** The subset of CanvasRenderingContext2D needed to measure text. */
export type Measurer = {
  font: string;
  measureText(text: string): {
    width: number;
    actualBoundingBoxLeft: number;
    actualBoundingBoxRight: number;
    actualBoundingBoxAscent: number;
    actualBoundingBoxDescent: number;
  };
};

/**
 * Fits the text inside the poster with room for safe deformation, then
 * centres the ink box optically. Pen positions come from measured prefixes,
 * so kerning and real advances are respected.
 */
export function buildLayout(text: string, family: string, m: Measurer): Layout {
  const REF = 100;
  m.font = `900 ${REF}px ${family}`;
  const whole = m.measureText(text);
  const inkW = (whole.actualBoundingBoxLeft + whole.actualBoundingBoxRight) / REF;
  const asc = whole.actualBoundingBoxAscent / REF;
  const desc = whole.actualBoundingBoxDescent / REF;
  const inkH = Math.max(asc + desc, 0.1);

  // Leave ~0.15 em of travel at each side beyond the margin; per-glyph
  // clamping keeps the rest of the movement inside the poster.
  const allowance = 0.3;
  const availW = POSTER_W - 2 * POSTER_MARGIN;
  const availH = POSTER_H - 2 * POSTER_MARGIN;
  const fontSize = Math.min(availW / (Math.max(inkW, 0.2) + allowance), availH / (inkH + 1.2), 620);

  const font = `900 ${fontSize}px ${family}`;
  m.font = font;
  const k = fontSize / REF;
  const left = (POSTER_W - inkW * fontSize) / 2 + whole.actualBoundingBoxLeft * k;
  const baseline = POSTER_H / 2 + ((asc - desc) * fontSize) / 2;

  const chars = Array.from(text);
  let ordinal = 0;
  let prefix = "";
  const glyphs: Glyph[] = chars.map((char, index) => {
    const x = left + m.measureText(prefix).width;
    prefix += char;
    const g = m.measureText(char);
    const editable = char !== " ";
    const l = x - g.actualBoundingBoxLeft;
    const r = x + g.actualBoundingBoxRight;
    const t = baseline - g.actualBoundingBoxAscent;
    const b = baseline + g.actualBoundingBoxDescent;
    const w = Math.max(r - l, fontSize * 0.08);
    const h = Math.max(b - t, fontSize * 0.08);
    return {
      char,
      index,
      editable,
      ordinal: editable ? ++ordinal : 0,
      x,
      baseline,
      cx: editable ? (l + r) / 2 : x + g.width / 2,
      cy: editable ? (t + b) / 2 : baseline - fontSize * 0.35,
      halfW: w / 2,
      halfH: h / 2,
    };
  });
  return { text, fontSize, font, glyphs, editableCount: ordinal };
}

/* ------------------------------------------------------------- transform */

export type Affine = [number, number, number, number, number, number]; // a b c d e f

/**
 * Directional affine for a glyph at a pose: rotate by tilt, then stretch
 * along the offset direction and compress across it, all centred on the
 * glyph's visual centre, then translate by the offset.
 */
export function glyphMatrix(g: Glyph, p: Pose, fontSize: number): Affine {
  const max = TUNING.maxPullEm * fontSize;
  const len = Math.hypot(p.dx, p.dy);
  const t = Math.min(len / max, 1.15);
  const ease = t * (2 - Math.min(t, 1)); // quick onset, flattens near the limit
  const along = 1 + TUNING.stretch * Math.min(ease, 1);
  const across = 1 - TUNING.compress * Math.min(ease, 1);
  const ux = len > 1e-6 ? p.dx / len : 1;
  const uy = len > 1e-6 ? p.dy / len : 0;
  // Stretch matrix S = along·uuᵀ + across·vvᵀ (v ⟂ u).
  const s11 = along * ux * ux + across * uy * uy;
  const s12 = (along - across) * ux * uy;
  const s22 = along * uy * uy + across * ux * ux;
  const tilt = clamp(p.dx / max, -1, 1) * TUNING.tiltDeg + p.lean;
  const th = (clamp(tilt, -TUNING.tiltDeg - TUNING.maxLeanDeg, TUNING.tiltDeg + TUNING.maxLeanDeg) * Math.PI) / 180;
  const cos = Math.cos(th);
  const sin = Math.sin(th);
  // M = S · R
  const a = s11 * cos + s12 * sin;
  const b = s12 * cos + s22 * sin;
  const c = -s11 * sin + s12 * cos;
  const d = -s12 * sin + s22 * cos;
  // Centre on (cx, cy), then offset.
  const e = g.cx + p.dx - (a * g.cx + c * g.cy);
  const f = g.cy + p.dy - (b * g.cx + d * g.cy);
  return [a, b, c, d, e, f];
}

export function applyMatrix(m: Affine, x: number, y: number): [number, number] {
  return [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];
}

export function invertMatrix(m: Affine): Affine {
  const [a, b, c, d, e, f] = m;
  const det = a * d - b * c || 1e-9;
  return [d / det, -b / det, -c / det, a / det, (c * f - d * e) / det, (b * e - a * f) / det];
}

/** Topmost glyph under a logical point, honouring each glyph's transform. */
export function hitTest(
  layout: Layout,
  poses: Pose[],
  x: number,
  y: number,
  drawOrder: number[],
): number | null {
  const pad = layout.fontSize * 0.08;
  for (let k = drawOrder.length - 1; k >= 0; k--) {
    const i = drawOrder[k];
    const g = layout.glyphs[i];
    if (!g.editable) continue;
    const [lx, ly] = applyMatrix(invertMatrix(glyphMatrix(g, poses[i], layout.fontSize)), x, y);
    const hw = Math.max(g.halfW + pad, layout.fontSize * 0.18);
    const hh = g.halfH + pad;
    if (Math.abs(lx - g.cx) <= hw && Math.abs(ly - g.cy) <= hh) return i;
  }
  return null;
}

/* ---------------------------------------------------------------- limits */

export function clamp(v: number, lo: number, hi: number) {
  return v < lo ? lo : v > hi ? hi : v;
}

/** Hard absolute limit on offset, relative to the neutral layout. */
function limitOffset(p: Pose, fontSize: number): Pose {
  const max = TUNING.maxPullEm * fontSize;
  const len = Math.hypot(p.dx, p.dy);
  const k = len > max ? max / len : 1;
  return { dx: p.dx * k, dy: p.dy * k, lean: clamp(p.lean, -TUNING.maxLeanDeg, TUNING.maxLeanDeg) };
}

/** Rubber-band limit for the letter under the pointer: linear, then soft. */
export function softLimit(p: Pose, fontSize: number): Pose {
  const max = TUNING.maxPullEm * fontSize;
  const knee = 0.65 * max;
  const len = Math.hypot(p.dx, p.dy);
  if (len <= knee) return p;
  const span = max - knee;
  const soft = knee + span * Math.tanh((len - knee) / span);
  return { dx: (p.dx / len) * soft, dy: (p.dy / len) * soft, lean: p.lean };
}

/** Keeps the transformed glyph's ink inside the poster margin. */
export function keepInPoster(g: Glyph, p: Pose, fontSize: number): Pose {
  let q = p;
  for (let pass = 0; pass < 2; pass++) {
    const m = glyphMatrix(g, q, fontSize);
    let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
    for (const [sx, sy] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) {
      const [x, y] = applyMatrix(m, g.cx + sx * g.halfW, g.cy + sy * g.halfH);
      minX = Math.min(minX, x); maxX = Math.max(maxX, x);
      minY = Math.min(minY, y); maxY = Math.max(maxY, y);
    }
    let sx = 0, sy = 0;
    const M = POSTER_MARGIN * 0.5;
    if (minX < M) sx = M - minX; else if (maxX > POSTER_W - M) sx = POSTER_W - M - maxX;
    if (minY < M) sy = M - minY; else if (maxY > POSTER_H - M) sy = POSTER_H - M - maxY;
    if (!sx && !sy) break;
    q = { ...q, dx: q.dx + sx, dy: q.dy + sy };
  }
  return q;
}

export function finalisePose(g: Glyph, p: Pose, fontSize: number): Pose {
  return keepInPoster(g, limitOffset(p, fontSize), fontSize);
}

/* ------------------------------------------------------------ neighbours */

/** Share of the active letter's movement each glyph receives. Spaces weaken it. */
export function neighbourWeights(layout: Layout, active: number): number[] {
  const out = layout.glyphs.map(() => 0);
  out[active] = 1;
  for (const dir of [-1, 1]) {
    let step = 0;
    let spaces = 0;
    for (let i = active + dir; i >= 0 && i < layout.glyphs.length; i += dir) {
      const g = layout.glyphs[i];
      if (!g.editable) { spaces++; continue; }
      const w = TUNING.neighbourWeights[step];
      if (w === undefined) break;
      out[i] = w * Math.pow(TUNING.spaceBreak, spaces);
      step++;
    }
  }
  return out;
}

/**
 * Target poses for a pull: the active letter takes `activePose`, neighbours
 * take a share of how far it actually moved from `activeBase`, plus a lean
 * toward it. Every result is clamped absolutely against the neutral layout,
 * so successive pulls can never accumulate beyond the limits.
 */
export function pullTargets(
  layout: Layout,
  base: Pose[],
  active: number,
  activeBase: Pose,
  rawActive: Pose,
  soft = true,
): Pose[] {
  const fs = layout.fontSize;
  const g = layout.glyphs[active];
  const limited = soft ? softLimit(rawActive, fs) : rawActive;
  const activePose = finalisePose(g, limited, fs);
  const ddx = activePose.dx - activeBase.dx;
  const ddy = activePose.dy - activeBase.dy;
  const mag = Math.min(Math.hypot(ddx, ddy) / (TUNING.maxPullEm * fs), 1);
  const weights = neighbourWeights(layout, active);
  return layout.glyphs.map((n, i) => {
    if (i === active) return activePose;
    const w = weights[i];
    if (!w || !n.editable) return base[i];
    const toward = Math.sign(g.cx - n.cx); // +1: active is to the right
    const leanSign = ddy >= 0 ? toward : -toward; // top tips toward a downward pull
    const lean = base[i].lean + leanSign * (w / TUNING.neighbourWeights[0]) * mag * TUNING.leanDeg;
    return finalisePose(n, { dx: base[i].dx + ddx * w, dy: base[i].dy + ddy * w, lean }, fs);
  });
}

export function neutralPoses(layout: Layout): Pose[] {
  return layout.glyphs.map(() => ({ ...NEUTRAL }));
}

export function isNeutral(poses: Pose[]): boolean {
  return poses.every((p) => Math.abs(p.dx) < 0.01 && Math.abs(p.dy) < 0.01 && Math.abs(p.lean) < 0.01);
}

export function clonePoses(poses: Pose[]): Pose[] {
  return poses.map((p) => ({ ...p }));
}
