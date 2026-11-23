/**
 * Imperative studio engine: pointer, spring and canvas state live here, outside
 * React, so per-frame work never triggers a rerender. React only hears about
 * coarse UI changes (dragging, undo availability, selection).
 */
import {
  buildLayout,
  clonePoses,
  hitTest,
  isNeutral,
  neighbourWeights,
  neutralPoses,
  POSTER_H,
  POSTER_W,
  pullTargets,
  TUNING,
  type Layout,
  type Pose,
} from "@/lib/pull-type/model";
import { drawComposition, PALETTES, type Palette } from "@/lib/pull-type/render";

const FONT_NAME = "PullType Display";
const FALLBACK = `"Arial Black", "Helvetica Neue", Arial, sans-serif`;

let fontPromise: Promise<string> | null = null;

/** Loads the bundled display face once. Preview and export both await this. */
export function ensureFont(): Promise<string> {
  if (!fontPromise) {
    fontPromise = (async () => {
      try {
        const face = new FontFace(FONT_NAME, "url(/pull-type/Geist-Black.woff2) format('woff2')", {
          weight: "900",
          style: "normal",
        });
        await face.load();
        document.fonts.add(face);
        await document.fonts.load(`900 100px "${FONT_NAME}"`);
        return `"${FONT_NAME}", ${FALLBACK}`;
      } catch {
        return FALLBACK;
      }
    })();
  }
  return fontPromise;
}

type Spring = { w: number; z: number };
const DRAG_NEIGHBOUR: Spring = { w: 17, z: 0.74 };
const RELEASE_ACTIVE: Spring = { w: 14, z: 0.58 }; // one restrained overshoot, ~0.5 s
const RELEASE_NEIGHBOUR: Spring = { w: 9.5, z: 0.62 }; // settles a beat later
const RESET: Spring = { w: 11, z: 0.8 };

/** Pointer movement (CSS px) below which a press counts as a tap. */
const TAP_SLOP = 4;

type Gesture = {
  pointerId: number;
  active: number;
  startX: number;
  startY: number;
  startClientX: number;
  startClientY: number;
  activeBase: Pose;
  saved: Pose[];
  moved: boolean;
};

export type UiState = {
  dragging: boolean;
  canUndo: boolean;
  settling: boolean;
  selected: number | null;
  posed: boolean;
};

export class Studio {
  private canvas: HTMLCanvasElement;
  private ctx: CanvasRenderingContext2D;
  private family = FALLBACK;
  layout: Layout | null = null;
  private saved: Pose[] = [];
  private undoPoses: Pose[] | null = null;
  private display: Pose[] = [];
  private vel: Pose[] = [];
  private target: Pose[] = [];
  private springs: Spring[] = [];
  private gesture: Gesture | null = null;
  private raf = 0;
  private last = 0;
  private dpr = 1;
  private cssW = 0;
  palette: Palette = PALETTES[0];
  hold = false;
  reduced = false;
  selected: number | null = null;
  focused = false;
  private ui: UiState = { dragging: false, canUndo: false, settling: false, selected: null, posed: false };
  onUi: (s: UiState) => void = () => {};

  constructor(canvas: HTMLCanvasElement) {
    this.canvas = canvas;
    this.ctx = canvas.getContext("2d")!;
  }

  async setText(text: string | null) {
    this.family = await ensureFont();
    this.cancelGesture(false);
    this.layout = text ? buildLayout(text, this.family, this.ctx) : null;
    const n = this.layout?.glyphs.length ?? 0;
    this.saved = this.layout ? neutralPoses(this.layout) : [];
    this.display = clonePoses(this.saved);
    this.target = clonePoses(this.saved);
    this.vel = clonePoses(this.saved);
    this.springs = Array.from({ length: n }, () => RELEASE_ACTIVE);
    this.undoPoses = null;
    this.selected = null;
    this.stop();
    this.emit();
    this.draw();
  }

  /* ------------------------------------------------------------- sizing */

  resize(cssW: number, dpr: number) {
    this.cssW = cssW;
    this.dpr = dpr;
    const w = Math.round(cssW * dpr);
    const h = Math.round(((cssW * POSTER_H) / POSTER_W) * dpr);
    if (this.canvas.width !== w || this.canvas.height !== h) {
      this.canvas.width = w;
      this.canvas.height = h;
    }
    this.draw();
  }

  /** Client coordinates → logical poster coordinates. */
  private toPoster(clientX: number, clientY: number): [number, number] {
    const r = this.canvas.getBoundingClientRect();
    return [((clientX - r.left) / r.width) * POSTER_W, ((clientY - r.top) / r.height) * POSTER_H];
  }

  private drawOrder(): number[] {
    const n = this.layout?.glyphs.length ?? 0;
    const order = Array.from({ length: n }, (_, i) => i);
    const top = this.gesture?.active ?? this.selected;
    if (top != null) {
      order.splice(order.indexOf(top), 1);
      order.push(top);
    }
    return order;
  }

  /* ------------------------------------------------------------ pointer */

  hover(clientX: number, clientY: number): boolean {
    if (!this.layout) return false;
    const [x, y] = this.toPoster(clientX, clientY);
    return hitTest(this.layout, this.display, x, y, this.drawOrder()) != null;
  }

  pointerDown(e: PointerEvent): boolean {
    if (!this.layout || this.gesture) return false;
    if (e.pointerType === "mouse" && e.button !== 0) return false;
    const [x, y] = this.toPoster(e.clientX, e.clientY);
    const hit = hitTest(this.layout, this.display, x, y, this.drawOrder());
    if (hit == null) {
      if (this.selected != null) {
        this.selected = null;
        this.emit();
        this.draw();
      }
      return false;
    }
    this.gesture = {
      pointerId: e.pointerId,
      active: hit,
      startX: x,
      startY: y,
      startClientX: e.clientX,
      startClientY: e.clientY,
      // Start from where the letter is visibly now, so it never jumps.
      activeBase: { ...this.display[hit] },
      saved: clonePoses(this.saved),
      moved: false,
    };
    this.selected = hit;
    this.vel[hit] = { dx: 0, dy: 0, lean: 0 };
    this.emit();
    this.draw();
    return true;
  }

  pointerMove(e: PointerEvent) {
    const g = this.gesture;
    if (!g || e.pointerId !== g.pointerId || !this.layout) return;
    // Coalesced events give smoother tracking on fast pen and touch input.
    const last = e.getCoalescedEvents?.().at(-1) ?? e;
    if (!g.moved && Math.hypot(last.clientX - g.startClientX, last.clientY - g.startClientY) < TAP_SLOP) return;
    if (!g.moved) {
      g.moved = true;
      this.emit();
    }
    const [x, y] = this.toPoster(last.clientX, last.clientY);
    const raw = { dx: g.activeBase.dx + x - g.startX, dy: g.activeBase.dy + y - g.startY, lean: g.activeBase.lean };
    this.target = pullTargets(this.layout, g.saved, g.active, g.activeBase, raw);
    // The active letter follows the pointer immediately; neighbours lag a little.
    this.display[g.active] = { ...this.target[g.active] };
    this.springs = this.springs.map((_, i) => (i === g.active ? RELEASE_ACTIVE : DRAG_NEIGHBOUR));
    if (this.reduced) this.snap();
    this.kick();
  }

  pointerUp(e: PointerEvent) {
    const g = this.gesture;
    if (!g || e.pointerId !== g.pointerId) return;
    this.finish(true);
  }

  /** pointercancel, lostpointercapture, window blur, Escape. */
  cancelGesture(redraw = true) {
    if (!this.gesture) return;
    this.finish(false, redraw);
  }

  private finish(commit: boolean, redraw = true) {
    const g = this.gesture!;
    this.gesture = null;
    if (commit && g.moved && this.hold) {
      this.undoPoses = g.saved;
      // Commit the intended targets, not wherever the neighbours have eased to.
      this.saved = clonePoses(this.target);
    } else {
      this.saved = g.saved;
    }
    this.target = clonePoses(this.saved);
    // A pull leaves no marker behind; a tap (or keyboard focus) keeps the selection.
    if (g.moved && !this.focused) this.selected = null;
    this.springs = this.springs.map((_, i) => (i === g.active ? RELEASE_ACTIVE : RELEASE_NEIGHBOUR));
    if (this.reduced) this.snap();
    this.emit();
    if (redraw) this.kick();
  }

  get gestureActive() {
    return this.gesture != null;
  }

  /* ----------------------------------------------------------- keyboard */

  select(i: number | null) {
    this.selected = i;
    this.emit();
    this.draw();
  }

  setFocused(f: boolean) {
    this.focused = f;
    this.draw();
  }

  /** Shift + Arrow: a committed, undoable pull in one direction. */
  nudge(ux: number, uy: number) {
    const i = this.selected;
    if (!this.layout || i == null || this.gesture) return;
    const step = TUNING.maxPullEm * this.layout.fontSize * 0.2;
    const base = this.saved[i];
    const raw = { dx: base.dx + ux * step, dy: base.dy + uy * step, lean: base.lean };
    const next = pullTargets(this.layout, this.saved, i, base, raw, false);
    if (next.every((p, k) => p.dx === this.saved[k].dx && p.dy === this.saved[k].dy && p.lean === this.saved[k].lean)) return;
    this.undoPoses = clonePoses(this.saved);
    this.saved = next;
    this.target = clonePoses(next);
    this.springs = this.springs.map((_, k) => (k === i ? RELEASE_ACTIVE : RELEASE_NEIGHBOUR));
    if (this.reduced) this.snap();
    this.emit();
    this.kick();
  }

  /* ------------------------------------------------------- composition */

  get canUndo() {
    return this.undoPoses != null;
  }

  undo(): boolean {
    if (!this.undoPoses || this.gesture) return false;
    this.saved = this.undoPoses;
    this.undoPoses = null;
    this.target = clonePoses(this.saved);
    this.springs = this.springs.map(() => RESET);
    if (this.reduced) this.snap();
    this.emit();
    this.kick();
    return true;
  }

  reset() {
    if (!this.layout) return;
    this.cancelGesture(false);
    this.saved = neutralPoses(this.layout);
    this.undoPoses = null;
    this.target = clonePoses(this.saved);
    this.springs = this.springs.map(() => RESET);
    if (this.reduced) this.snap();
    this.emit();
    this.kick();
  }

  setPalette(p: Palette) {
    this.palette = p;
    this.draw();
  }

  setReduced(r: boolean) {
    this.reduced = r;
    if (r) {
      this.snap();
      this.draw();
    }
  }

  /** Read-only snapshot of the saved composition (used by tests and export). */
  savedPoses(): Pose[] {
    return clonePoses(this.saved);
  }

  /** Renders the saved composition, never the in-flight spring, at full size. */
  async exportBlob(): Promise<Blob> {
    const family = await ensureFont();
    if (!this.layout) throw new Error("Nothing to export");
    const canvas = document.createElement("canvas");
    canvas.width = POSTER_W;
    canvas.height = POSTER_H;
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("No 2D context");
    // Re-measure with the export context so the identical face is resolved.
    const layout = family === this.family ? this.layout : buildLayout(this.layout.text, family, ctx);
    drawComposition(ctx, layout, this.saved, {
      palette: this.palette,
      scale: 1,
      drawOrder: layout.glyphs.map((_, i) => i),
    });
    return new Promise((resolve, reject) =>
      canvas.toBlob((b) => (b ? resolve(b) : reject(new Error("PNG encoding failed"))), "image/png"),
    );
  }

  /* ---------------------------------------------------------- animation */

  private snap() {
    this.display = clonePoses(this.target);
    this.vel = this.vel.map(() => ({ dx: 0, dy: 0, lean: 0 }));
  }

  private kick() {
    if (!this.raf) {
      this.last = performance.now();
      this.raf = requestAnimationFrame(this.frame);
    }
    this.draw();
  }

  private stop() {
    if (this.raf) cancelAnimationFrame(this.raf);
    this.raf = 0;
  }

  private frame = (now: number) => {
    this.raf = 0;
    // Cap large steps (e.g. after a suspended tab) and integrate in fixed substeps.
    let dt = Math.min((now - this.last) / 1000, 1 / 20);
    this.last = now;
    const h = 1 / 240;
    let resting = true;
    while (dt > 1e-6) {
      const s = Math.min(h, dt);
      dt -= s;
      for (let i = 0; i < this.display.length; i++) {
        if (this.gesture && i === this.gesture.active) continue;
        const { w, z } = this.springs[i];
        const k = w * w;
        const c = 2 * z * w;
        const p = this.display[i];
        const v = this.vel[i];
        const t = this.target[i];
        v.dx += (k * (t.dx - p.dx) - c * v.dx) * s;
        v.dy += (k * (t.dy - p.dy) - c * v.dy) * s;
        v.lean += (k * (t.lean - p.lean) - c * v.lean) * s;
        p.dx += v.dx * s;
        p.dy += v.dy * s;
        p.lean += v.lean * s;
      }
    }
    for (let i = 0; i < this.display.length; i++) {
      if (this.gesture && i === this.gesture.active) continue;
      const p = this.display[i];
      const v = this.vel[i];
      const t = this.target[i];
      const near =
        Math.abs(t.dx - p.dx) < 0.25 && Math.abs(t.dy - p.dy) < 0.25 && Math.abs(t.lean - p.lean) < 0.03 &&
        Math.abs(v.dx) < 4 && Math.abs(v.dy) < 4 && Math.abs(v.lean) < 0.5;
      if (near) {
        this.display[i] = { ...t };
        this.vel[i] = { dx: 0, dy: 0, lean: 0 };
      } else resting = false;
    }
    this.draw();
    if (!resting) this.raf = requestAnimationFrame(this.frame);
    this.emit();
  };

  /** A playful nudge: bounce one letter (and a little of its neighbours) on its spring. */
  tease(i?: number) {
    if (!this.layout || this.gesture || this.reduced) return;
    const editable = this.layout.glyphs.filter((g) => g.editable).map((g) => g.index);
    if (!editable.length) return;
    const at = i ?? editable[Math.min(1, editable.length - 1)];
    const kick = -this.layout.fontSize * 4.5; // an upward hop
    const weights = neighbourWeights(this.layout, at);
    weights.forEach((w, k) => {
      if (!w) return;
      this.vel[k].dy += kick * w;
      this.vel[k].dx -= kick * w * 0.25;
      this.springs[k] = k === at ? RELEASE_ACTIVE : RELEASE_NEIGHBOUR;
    });
    this.kick();
  }

  get animating() {
    return this.raf !== 0;
  }

  draw() {
    if (!this.cssW) return;
    drawComposition(this.ctx, this.layout, this.display, {
      palette: this.palette,
      scale: this.dpr * (this.cssW / POSTER_W),
      drawOrder: this.drawOrder(),
      // No marker while pulling: the letter itself is the feedback.
      guides: { selected: this.gesture?.moved ? null : this.selected, focused: this.focused },
    });
  }

  private emit() {
    const next: UiState = {
      dragging: !!this.gesture?.moved,
      canUndo: this.undoPoses != null,
      settling: this.raf !== 0 && !this.gesture,
      selected: this.selected,
      posed: !isNeutral(this.saved),
    };
    const u = this.ui;
    if (
      u.dragging !== next.dragging || u.canUndo !== next.canUndo || u.settling !== next.settling ||
      u.selected !== next.selected || u.posed !== next.posed
    ) {
      this.ui = next;
      this.onUi(next);
    }
  }

  destroy() {
    this.stop();
  }
}
