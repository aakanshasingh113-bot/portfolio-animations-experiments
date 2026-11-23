"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { checkText, fileNameFor, MAX_CHARS } from "@/lib/pull-type/model";
import { PALETTES, type Palette } from "@/lib/pull-type/render";
import { Studio, type UiState } from "./engine";
import "./pull-type.css";

const INITIAL_TEXT = "PULL";

export function PullTypeStudio() {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const frameRef = useRef<HTMLDivElement>(null);
  const studioRef = useRef<Studio | null>(null);
  const glyphRefs = useRef<(HTMLButtonElement | null)[]>([]);

  const [raw, setRaw] = useState(INITIAL_TEXT);
  const [text, setText] = useState<string | null>(INITIAL_TEXT); // last valid, rendered text
  const [ready, setReady] = useState(false);
  const [palette, setPalette] = useState<Palette>(PALETTES[0]);
  const [hold, setHold] = useState(false);
  const [ui, setUi] = useState<UiState>({ dragging: false, canUndo: false, settling: false, selected: null, posed: false });
  const [rover, setRover] = useState(0); // glyph index holding tabindex=0
  const [editorFocus, setEditorFocus] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [status, setStatus] = useState("");

  const check = checkText(raw);
  const shown = text;
  const glyphs = shown ? Array.from(shown) : [];
  const editableCount = glyphs.filter((c) => c !== " ").length;

  /* ---------------------------------------------------------------- setup */

  useEffect(() => {
    const canvas = canvasRef.current!;
    const frame = frameRef.current!;
    const studio = new Studio(canvas);
    studioRef.current = studio;
    studio.onUi = setUi;
    // Dev-only handle for browser verification scripts.
    if (process.env.NODE_ENV !== "production") (window as unknown as { __pullType?: Studio }).__pullType = studio;

    const ro = new ResizeObserver(() => studio.resize(frame.clientWidth, window.devicePixelRatio || 1));
    ro.observe(frame);

    const mq = window.matchMedia("(prefers-reduced-motion: reduce)");
    studio.setReduced(mq.matches);
    const onMotion = () => studio.setReduced(mq.matches);
    mq.addEventListener("change", onMotion);

    const setCursor = (c: string) => {
      if (canvas.style.cursor !== c) canvas.style.cursor = c;
    };
    const down = (e: PointerEvent) => {
      if (!e.isPrimary && studio.gestureActive) return;
      if (studio.pointerDown(e)) {
        e.preventDefault();
        canvas.setPointerCapture(e.pointerId);
        setCursor("grabbing");
        if (studio.selected != null) setRover(studio.selected);
      }
    };
    const move = (e: PointerEvent) => {
      if (studio.gestureActive) studio.pointerMove(e);
      else if (e.pointerType !== "touch") setCursor(studio.hover(e.clientX, e.clientY) ? "grab" : "default");
    };
    const up = (e: PointerEvent) => {
      studio.pointerUp(e);
      setCursor(studio.hover(e.clientX, e.clientY) ? "grab" : "default");
    };
    const cancel = () => {
      if (studio.gestureActive) studio.cancelGesture();
      setCursor("default");
    };
    canvas.addEventListener("pointerdown", down);
    canvas.addEventListener("pointermove", move);
    canvas.addEventListener("pointerup", up);
    canvas.addEventListener("pointercancel", cancel);
    canvas.addEventListener("lostpointercapture", cancel);
    window.addEventListener("blur", cancel);

    let teaseTimer = 0;
    studio.setText(INITIAL_TEXT).then(() => {
      setReady(true);
      // Invite the first pull with a small bounce on the U.
      teaseTimer = window.setTimeout(() => studio.tease(), 700);
    });
    canvas.addEventListener("pointerdown", () => clearTimeout(teaseTimer), { once: true });

    return () => {
      clearTimeout(teaseTimer);
      ro.disconnect();
      mq.removeEventListener("change", onMotion);
      canvas.removeEventListener("pointerdown", down);
      canvas.removeEventListener("pointermove", move);
      canvas.removeEventListener("pointerup", up);
      canvas.removeEventListener("pointercancel", cancel);
      canvas.removeEventListener("lostpointercapture", cancel);
      window.removeEventListener("blur", cancel);
      studio.destroy();
      studioRef.current = null;
    };
  }, []);

  /* ----------------------------------------------------------------- text */

  const onTextChange = (value: string) => {
    setRaw(value);
    const c = checkText(value);
    const studio = studioRef.current;
    if (c.ok) {
      if (c.text !== text) {
        setText(c.text);
        setRover(c.text.search(/[^ ]/));
        studio?.setText(c.text);
      }
    } else if (c.reason === "empty") {
      setText(null);
      studio?.setText(null);
    }
    // Unsupported or too long: keep the last valid word on the canvas and explain.
  };

  /* -------------------------------------------------------------- actions */

  const toggleHold = (on: boolean) => {
    setHold(on);
    if (studioRef.current) studioRef.current.hold = on;
    setStatus(on ? "Hold pose on. Pulls stay where you leave them." : "Hold pose off. Pulls spring back to your saved pose.");
  };

  const undo = () => {
    if (studioRef.current?.undo()) setStatus("Last pose edit undone.");
  };

  const reset = () => {
    studioRef.current?.reset();
    setStatus("Pose reset.");
  };

  const choosePalette = (p: Palette) => {
    setPalette(p);
    studioRef.current?.setPalette(p);
  };

  const canExport = ready && check.ok && !!text && text.trim().length > 0 && !ui.dragging && !exporting;

  const exportPng = useCallback(async () => {
    const studio = studioRef.current;
    if (!studio || !text || studio.gestureActive) return;
    const settling = studio.animating;
    setExporting(true);
    setStatus("Exporting…");
    try {
      const blob = await studio.exportBlob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = fileNameFor(text);
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 4000);
      setStatus(`${settling ? "Exported the settled pose" : "Exported"} as ${a.download}.`);
    } catch {
      setStatus("Export failed. Try again.");
    } finally {
      setExporting(false);
    }
  }, [text]);

  /* --------------------------------------------------------- glyph editor */

  const editableIndices = glyphs.map((c, i) => (c === " " ? -1 : i)).filter((i) => i >= 0);

  const focusGlyph = (i: number) => {
    setRover(i);
    glyphRefs.current[i]?.focus();
  };

  const onGlyphKey = (e: React.KeyboardEvent, i: number) => {
    const studio = studioRef.current;
    if (!studio) return;
    const pos = editableIndices.indexOf(i);
    const dirs: Record<string, [number, number]> = {
      ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1],
    };
    if (e.key in dirs && e.shiftKey) {
      e.preventDefault();
      if (studio.selected !== i) studio.select(i);
      const [x, y] = dirs[e.key];
      studio.nudge(x, y);
      return;
    }
    if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
      e.preventDefault();
      const next = editableIndices[Math.max(0, Math.min(editableIndices.length - 1, pos + (e.key === "ArrowLeft" ? -1 : 1)))];
      focusGlyph(next);
      studio.select(next);
    } else if (e.key === "Home" || e.key === "End") {
      e.preventDefault();
      const next = e.key === "Home" ? editableIndices[0] : editableIndices.at(-1)!;
      focusGlyph(next);
      studio.select(next);
    } else if (e.key === "Escape") {
      e.preventDefault();
      if (studio.gestureActive) studio.cancelGesture();
      else studio.select(null);
    } else if ((e.key === "z" || e.key === "Z") && (e.metaKey || e.ctrlKey) && !e.shiftKey) {
      e.preventDefault();
      undo();
    } else if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      studio.select(studio.selected === i ? null : i);
    }
  };

  const roverIndex = editableIndices.includes(rover) ? rover : editableIndices[0];
  const counterOver = check.ok ? false : check.reason === "too-long";
  const fieldError = !check.ok && check.reason !== "empty" ? check.message : null;
  const instruction = editorFocus
    ? "← → choose a letter · Shift + arrows pull · Esc clears"
    : "Grab a letter and pull.";

  return (
    <div className="pt-page" data-palette={palette.id}>
      <main className="pt-studio">
        <header className="pt-masthead">
          <h1 className="pt-title" aria-label="PULL TYPE">
            {Array.from("PULL TYPE").map((c, i) => (
              <span key={i} aria-hidden="true" style={{ "--i": i } as React.CSSProperties}>{c === " " ? "\u00a0" : c}</span>
            ))}
          </h1>
          <p className="pt-kicker">Grab a letter. Pull. Let go. Repeat.</p>
        </header>

        <section className={`pt-group pt-write`} aria-labelledby="pt-write">
          <h2 id="pt-write" className="pt-groupLabel">Write</h2>
          <div className="pt-fieldRow">
            <label htmlFor="pt-text" className="pt-label">Your text</label>
            <span id="pt-count" className="pt-counter" data-over={counterOver || undefined}>
              {Array.from(raw).length} / {MAX_CHARS}
            </span>
          </div>
          <input
            id="pt-text"
            className="pt-input"
            value={raw}
            onChange={(e) => onTextChange(e.target.value)}
            autoComplete="off"
            autoCapitalize="characters"
            spellCheck={false}
            aria-invalid={fieldError ? true : undefined}
            aria-describedby={`pt-count pt-hint`}
          />
          <p id="pt-hint" className="pt-hint" data-error={fieldError ? true : undefined}>
            {fieldError ?? "Letters, digits, spaces, hyphens, periods and apostrophes."}
          </p>
        </section>

        <section className={`pt-group pt-compose`} aria-labelledby="pt-compose">
          <h2 id="pt-compose" className="pt-groupLabel">Compose</h2>
          <div className="pt-actions">
            <label className="pt-switch">
              <input
                type="checkbox"
                role="switch"
                checked={hold}
                onChange={(e) => toggleHold(e.target.checked)}
              />
              <span className="pt-track" aria-hidden="true"><span className="pt-thumb" /></span>
              <span>Hold pose</span>
            </label>
            <button type="button" className="pt-button" onClick={undo} disabled={!ui.canUndo || ui.dragging}>
              <UndoIcon />
              Undo
            </button>
            <button type="button" className="pt-button" onClick={reset} disabled={!text || (!ui.posed && !ui.canUndo && !ui.settling)}>
              Reset pose
            </button>
          </div>
        </section>

        <section className="pt-stage" aria-label="Poster" data-hold={hold || undefined}>
          <div className="pt-stageBar">
            <p className="pt-instruction" aria-hidden={editorFocus ? undefined : true}>{instruction}</p>
            <p className="pt-mode">{hold ? "Holding pose" : "Live spring-back"}</p>
          </div>
          <div className="pt-frame" ref={frameRef}>
            <canvas
              ref={canvasRef}
              className="pt-canvas"
              aria-hidden="true"
              data-testid="poster"
            />
            {!text && (
              <p className="pt-empty" style={{ color: palette.ink }}>Type something to start</p>
            )}
            {text && (
              <div
                className="pt-glyphEditor"
                role="group"
                aria-label={`Letters of ${text}. Left and Right choose a letter, Shift with arrow keys pulls it.`}
                onFocus={() => {
                  setEditorFocus(true);
                  studioRef.current?.setFocused(true);
                }}
                onBlur={(e) => {
                  if (e.currentTarget.contains(e.relatedTarget as Node)) return;
                  setEditorFocus(false);
                  studioRef.current?.setFocused(false);
                }}
              >
                {glyphs.map((c, i) =>
                  c === " " ? null : (
                    <button
                      key={`${text}-${i}`}
                      ref={(el) => { glyphRefs.current[i] = el; }}
                      type="button"
                      className="pt-glyphButton"
                      tabIndex={i === roverIndex ? 0 : -1}
                      aria-pressed={ui.selected === i}
                      aria-label={`${c === "'" ? "apostrophe" : c === "." ? "period" : c === "-" ? "hyphen" : c}, letter ${editableIndices.indexOf(i) + 1} of ${editableCount}`}
                      onFocus={() => {
                        setRover(i);
                        studioRef.current?.select(i);
                      }}
                      onKeyDown={(e) => onGlyphKey(e, i)}
                    />
                  ),
                )}
              </div>
            )}
          </div>
        </section>

        <section className={`pt-group pt-export`} aria-labelledby="pt-export">
          <h2 id="pt-export" className="pt-groupLabel">Export</h2>
          <fieldset className="pt-palettes">
            <legend className="pt-label">Palette</legend>
            <div className="pt-swatches">
              {PALETTES.map((p) => (
                <label key={p.id} className="pt-swatch">
                  <input
                    type="radio"
                    name="pt-palette"
                    value={p.id}
                    checked={palette.id === p.id}
                    onChange={() => choosePalette(p)}
                  />
                  <span className="pt-chip" style={{ background: p.bg, color: p.ink }} aria-hidden="true">Aa</span>
                  <span>{p.name}</span>
                </label>
              ))}
            </div>
          </fieldset>
          <div className="pt-exportRow">
            <button type="button" className={`pt-button pt-primary`} onClick={exportPng} disabled={!canExport}>
              <DownloadIcon />
              {exporting ? "Exporting…" : "Export PNG"}
            </button>
            <span className="pt-spec">
              {ui.settling ? "Exports the settled pose" : "1080 × 1350 PNG"}
            </span>
          </div>
        </section>

        <p className="pt-status" role="status" aria-live="polite">{status}</p>
      </main>
    </div>
  );
}

function UndoIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.6">
      <path d="M5.5 3.5 2.5 6.5l3 3" strokeLinecap="square" />
      <path d="M3 6.5h6.5a3.5 3.5 0 0 1 0 7H7" strokeLinecap="square" />
    </svg>
  );
}

function DownloadIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.6">
      <path d="M8 2.5v8M4.5 7 8 10.5 11.5 7" strokeLinecap="square" />
      <path d="M2.5 13.5h11" strokeLinecap="square" />
    </svg>
  );
}
