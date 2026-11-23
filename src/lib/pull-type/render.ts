import { glyphMatrix, POSTER_H, POSTER_W, type Layout, type Pose } from "./model";

export type Palette = { id: "paper" | "cobalt" | "tomato"; name: string; bg: string; ink: string };

export const PALETTES: Palette[] = [
  { id: "paper", name: "Paper", bg: "#F4EFE5", ink: "#191816" },
  { id: "cobalt", name: "Cobalt", bg: "#233CCB", ink: "#FFF0B6" },
  { id: "tomato", name: "Tomato", bg: "#D9382E", ink: "#FFF6E8" },
];

export type DrawOptions = {
  palette: Palette;
  /** Device pixels per logical poster pixel. */
  scale: number;
  /** Editor-only guides. Never set for export. */
  guides?: { selected: number | null; focused: boolean };
  drawOrder: number[];
};

/** One draw function for preview and export. Works in logical poster units. */
export function drawComposition(
  ctx: CanvasRenderingContext2D,
  layout: Layout | null,
  poses: Pose[],
  opts: DrawOptions,
) {
  ctx.setTransform(opts.scale, 0, 0, opts.scale, 0, 0);
  ctx.fillStyle = opts.palette.bg;
  ctx.fillRect(0, 0, POSTER_W, POSTER_H);
  if (!layout) return;

  ctx.font = layout.font;
  ctx.textBaseline = "alphabetic";
  ctx.textAlign = "left";
  ctx.fillStyle = opts.palette.ink;
  for (const i of opts.drawOrder) {
    const g = layout.glyphs[i];
    if (!g.editable) continue;
    const m = glyphMatrix(g, poses[i], layout.fontSize);
    ctx.setTransform(
      opts.scale * m[0], opts.scale * m[1], opts.scale * m[2], opts.scale * m[3],
      opts.scale * m[4], opts.scale * m[5],
    );
    ctx.fillText(g.char, g.x, g.baseline);
  }

  const sel = opts.guides?.selected;
  if (sel != null && layout.glyphs[sel]) {
    const g = layout.glyphs[sel];
    const m = glyphMatrix(g, poses[sel], layout.fontSize);
    const pad = layout.fontSize * 0.06;
    ctx.setTransform(
      opts.scale * m[0], opts.scale * m[1], opts.scale * m[2], opts.scale * m[3],
      opts.scale * m[4], opts.scale * m[5],
    );
    const x = g.cx - g.halfW - pad;
    const y = g.cy - g.halfH - pad;
    const w = (g.halfW + pad) * 2;
    const h = (g.halfH + pad) * 2;
    const tick = Math.min(w, h) * 0.18;
    ctx.strokeStyle = opts.palette.ink;
    // Keep the hairline constant regardless of the glyph's stretch.
    ctx.lineWidth = (opts.guides?.focused ? 2.5 : 1.5) / Math.sqrt(Math.abs(m[0] * m[3] - m[1] * m[2]));
    ctx.globalAlpha = 0.55;
    ctx.setLineDash(opts.guides?.focused ? [] : [6, 6]);
    ctx.strokeRect(x, y, w, h);
    ctx.setLineDash([]);
    ctx.globalAlpha = 1;
    ctx.beginPath();
    for (const [cx, cy, sx, sy] of [
      [x, y, 1, 1], [x + w, y, -1, 1], [x + w, y + h, -1, -1], [x, y + h, 1, -1],
    ]) {
      ctx.moveTo(cx + sx * tick, cy);
      ctx.lineTo(cx, cy);
      ctx.lineTo(cx, cy + sy * tick);
    }
    ctx.lineWidth *= 2;
    ctx.stroke();
  }
  ctx.setTransform(1, 0, 0, 1, 0, 0);
}
