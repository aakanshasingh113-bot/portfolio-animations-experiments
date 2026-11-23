import { describe, expect, it } from "vitest";
import {
  buildLayout, checkText, fileNameFor, glyphMatrix, hitTest, neighbourWeights, neutralPoses,
  pullTargets, applyMatrix, POSTER_H, POSTER_MARGIN, POSTER_W, TUNING, type Measurer,
} from "@/lib/pull-type/model";

/** Monospace-ish fake: 0.6 em advance, 0.7 em cap height. */
function fakeMeasurer(): Measurer {
  let size = 100;
  return {
    get font() { return `${size}px x`; },
    set font(v: string) { size = Number(/(\d+(?:\.\d+)?)px/.exec(v)![1]); },
    measureText(t: string) {
      const w = Array.from(t).length * 0.6 * size;
      return { width: w, actualBoundingBoxLeft: 0, actualBoundingBoxRight: w, actualBoundingBoxAscent: 0.7 * size, actualBoundingBoxDescent: 0 };
    },
  };
}

describe("text checks", () => {
  it("accepts the supported set and preserves casing", () => {
    for (const t of ["PULL", "Hi-Fi", "DON'T", "TYPE TEST", "a", "ABCDEFGHIJKLMNOP"]) {
      expect(checkText(t)).toEqual({ ok: true, text: t });
    }
  });
  it("explains empty, unsupported and long input", () => {
    expect(checkText("  ")).toMatchObject({ ok: false, reason: "empty" });
    expect(checkText("héllo!")).toMatchObject({ ok: false, reason: "unsupported", bad: ["é", "!"] });
    expect(checkText("ABCDEFGHIJKLMNOPQ")).toMatchObject({ ok: false, reason: "too-long" });
  });
  it("builds filenames", () => {
    expect(fileNameFor("Hello")).toBe("pull-type-hello.png");
    expect(fileNameFor("DON'T stop")).toBe("pull-type-dont-stop.png");
  });
});

describe("layout and pulling", () => {
  const layout = buildLayout("PULL", "x", fakeMeasurer());

  it("centres the word inside the poster margin", () => {
    const first = layout.glyphs[0];
    const last = layout.glyphs.at(-1)!;
    const left = first.cx - first.halfW;
    const right = last.cx + last.halfW;
    expect(left).toBeGreaterThan(POSTER_MARGIN);
    expect(Math.abs(left + right - POSTER_W)).toBeLessThan(0.5);
    expect(Math.abs(first.cy - POSTER_H / 2)).toBeLessThan(0.5);
  });

  it("gives the first neighbour a share and tapers sharply", () => {
    const w = neighbourWeights(layout, 1);
    expect(w[1]).toBe(1);
    expect(w[0]).toBeCloseTo(0.32);
    expect(w[2]).toBeCloseTo(0.32);
    expect(w[3]).toBeLessThan(0.1);
  });

  it("weakens the response across a space", () => {
    const l = buildLayout("AB CD", "x", fakeMeasurer());
    const w = neighbourWeights(l, 1);
    expect(w[3]).toBeLessThan(w[0] * 0.5);
  });

  it("clamps repeated pulls against the neutral layout", () => {
    let saved = neutralPoses(layout);
    for (let k = 0; k < 5; k++) {
      const base = saved[1];
      saved = pullTargets(layout, saved, 1, base, { dx: base.dx + 400, dy: base.dy + 400, lean: base.lean });
    }
    const max = TUNING.maxPullEm * layout.fontSize;
    for (const p of saved) expect(Math.hypot(p.dx, p.dy)).toBeLessThanOrEqual(max + 1e-6);
    expect(Math.abs(saved[0].lean)).toBeLessThanOrEqual(TUNING.maxLeanDeg);
  });

  it("keeps stretched ink inside the poster", () => {
    const l = buildLayout("ABCDEFGHIJKLMNOP", "x", fakeMeasurer());
    const poses = pullTargets(l, neutralPoses(l), 0, neutralPoses(l)[0], { dx: -9999, dy: -9999, lean: 0 });
    const g = l.glyphs[0];
    const m = glyphMatrix(g, poses[0], l.fontSize);
    for (const [sx, sy] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) {
      const [x, y] = applyMatrix(m, g.cx + sx * g.halfW, g.cy + sy * g.halfH);
      expect(x).toBeGreaterThanOrEqual(0);
      expect(y).toBeGreaterThanOrEqual(0);
    }
  });

  it("hit-tests a moved letter at its visible position", () => {
    const poses = neutralPoses(layout);
    poses[1] = { dx: 120, dy: 140, lean: 0 };
    const g = layout.glyphs[1];
    const order = [0, 2, 3, 1];
    expect(hitTest(layout, poses, g.cx + 120, g.cy + 140, order)).toBe(1);
    expect(hitTest(layout, poses, 5, 5, order)).toBeNull();
  });
});
