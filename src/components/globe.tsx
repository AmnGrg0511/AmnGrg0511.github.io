"use client";

import { useEffect, useRef, useState } from "react";
import { useReducedMotion, useScroll, useTransform, motion } from "motion/react";
import { profile } from "@/content/profile";
import { cn } from "@/lib/cn";
import { landDots } from "@/lib/land-dots";

// Hand-rolled Canvas 2D dot-matrix globe — real 3D math, no library.
// Scroll turns the sphere from the Atlantic around to the owner's exact
// location (28.3379N, 77.3351E), then zooms gently while the pin fades in.
// The sphere can also be dragged to spin (with inertia). Kept very
// low-contrast, no atmosphere halo (see AGENTS.md).
const LAT0 = 28.3379; // owner's exact location (Google Maps share link)
const LON0 = 77.3351;
const START_LAT = 12; // start view: the Atlantic / northern South America
const START_LON = -50;
const MIN_LAT = -70; // vertical drag clamp so the globe never flips over
const MAX_LAT = 70;

const SIZE = 1000; // canvas box (CSS px), centered on the anchor point
const RADIUS = 280;
const MAX_ZOOM = 1.45;
const ROTATE_END = 0.82; // rotation completes here, gentle zoom follows

const rad = (d: number) => (d * Math.PI) / 180;
const clamp01 = (v: number) => Math.min(Math.max(v, 0), 1);
const smooth = (t: number) => t * t * (3 - 2 * t);

// unit vectors for every land dot (module scope — deterministic)
const dots: Float32Array = (() => {
  const n = landDots.length / 2;
  const out = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) {
    const phi = rad(landDots[i * 2]);
    const lambda = rad(landDots[i * 2 + 1]);
    out[i * 3] = Math.cos(phi) * Math.cos(lambda);
    out[i * 3 + 1] = Math.cos(phi) * Math.sin(lambda);
    out[i * 3 + 2] = Math.sin(phi);
  }
  return out;
})();

const OWNER: readonly [number, number, number] = (() => {
  const phi = rad(LAT0);
  const lambda = rad(LON0);
  return [Math.cos(phi) * Math.cos(lambda), Math.cos(phi) * Math.sin(lambda), Math.sin(phi)];
})();

function parseColor(input: string): [number, number, number] {
  const s = input.trim();
  const hex = s.match(/^#([0-9a-f]{6})$/i);
  if (hex) {
    const n = parseInt(hex[1], 16);
    return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
  }
  const rgb = s.match(/rgba?\(([^)]+)\)/);
  if (rgb) {
    const p = rgb[1].split(",").map((x) => parseFloat(x));
    return [p[0] || 0, p[1] || 0, p[2] || 0];
  }
  return [100, 255, 218];
}

const coordsLabel = `${LAT0.toFixed(2)}° N · ${LON0.toFixed(2)}° E — ${profile.location}`;

const BUCKETS = 4;
// near-side dots are brighter; the whole layer stays deliberately faint
const ALPHAS = [0.10, 0.17, 0.24, 0.32];
const DOT_SIZE = 1.9;

const PIN_X = 0.68; // pin anchor (fractions of the viewport)
const PIN_Y = 0.55;
const PIN_READY_AT = 0.78; // scroll progress where the pin starts to fade in
const HOVER_RADIUS = 40; // px around the pin that reveals the coordinates

// pointer-down targets that keep their native behavior (clicks, text
// selection) instead of spinning the globe
const NO_DRAG_SELECTOR =
  "a, button, input, textarea, select, label, summary, [contenteditable], p, h1, h2, h3, h4, h5, h6, li, code, pre, blockquote, span";

function canDragFrom(target: EventTarget | null) {
  const el = target as Element | null;
  return !!el && typeof el.closest === "function" && !el.closest(NO_DRAG_SELECTOR);
}

export function Globe() {
  const reduceMotion = useReducedMotion();
  const { scrollYProgress } = useScroll();
  // the pin appears as the globe finishes turning to the owner's location
  const pinOpacity = useTransform(scrollYProgress, [PIN_READY_AT, 0.86], [0, 1]);

  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const pinAnchorRef = useRef<HTMLDivElement | null>(null);

  const [hoverCoords, setHoverCoords] = useState(false);
  const hoverRef = useRef(false);
  const lastPointer = useRef<{ x: number; y: number } | null>(null);
  // updated by the canvas loop, read by pointer handlers
  const ownerScreenRef = useRef({ dx: 0, dy: 0, visible: false });
  const radiusRef = useRef(RADIUS);
  const draggingRef = useRef(false);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    // theme accent color from the CSS variable (flips with next-themes)
    const readAccent = () =>
      parseColor(
        getComputedStyle(document.documentElement).getPropertyValue("--accent") || "#64ffda"
      );
    let rgb = readAccent();

    let dpr = 0;
    const setupCanvas = () => {
      const next = Math.min(window.devicePixelRatio || 1, 2);
      if (next === dpr) return;
      dpr = next;
      canvas.width = SIZE * dpr;
      canvas.height = SIZE * dpr;
    };
    setupCanvas();

    let curLon = reduceMotion ? LON0 : START_LON;
    let curLat = reduceMotion ? LAT0 : START_LAT;
    let curZoom = reduceMotion ? MAX_ZOOM : 1;

    // user rotation offsets on top of the scroll-driven orientation, plus
    // fling velocity in degrees per millisecond
    let dragLon = 0;
    let dragLat = 0;
    let velLon = 0;
    let velLat = 0;
    let dragging = false;
    let lastX = 0;
    let lastY = 0;
    let lastMoveAt = 0;
    let lastFrameAt = 0;

    let alive = true;
    let raf = 0;

    const baseRadius = () => (window.innerWidth < 700 ? 185 : RADIUS);

    const paint = (R: number) => {
      radiusRef.current = R;
      const c = SIZE / 2;
      const [r, g, b] = rgb;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, SIZE, SIZE);

      // faint limb — no halo, the dots alone carry the sphere
      ctx.strokeStyle = `rgba(${r},${g},${b},0.12)`;
      ctx.lineWidth = 1.2;
      ctx.beginPath();
      ctx.arc(c, c, R, 0, Math.PI * 2);
      ctx.stroke();

      // project the land dots: cull the far side, bucket by depth for falloff
      const lambda0 = rad(curLon);
      const phi0 = rad(curLat);
      const cosL = Math.cos(lambda0);
      const sinL = Math.sin(lambda0);
      const cosP = Math.cos(phi0);
      const sinP = Math.sin(phi0);

      const buckets: number[][] = [[], [], [], []];
      const n = dots.length / 3;
      for (let i = 0; i < n; i++) {
        const cx = dots[i * 3];
        const cy = dots[i * 3 + 1];
        const cz = dots[i * 3 + 2];
        const a = cx * cosL + cy * sinL;
        const bb = cy * cosL - cx * sinL;
        const z = cosP * a + sinP * cz;
        if (z <= 0.02) continue;
        const x = c + R * bb;
        const y = c - R * (cz * cosP - a * sinP);
        buckets[Math.min(BUCKETS - 1, Math.floor(z * BUCKETS))].push(x, y);
      }
      const dotPx = Math.max(1.6, DOT_SIZE * (R / RADIUS));
      for (let bi = 0; bi < BUCKETS; bi++) {
        const arr = buckets[bi];
        if (arr.length === 0) continue;
        ctx.fillStyle = `rgba(${r},${g},${b},${ALPHAS[bi]})`;
        for (let j = 0; j < arr.length; j += 2) {
          ctx.fillRect(arr[j] - dotPx / 2, arr[j + 1] - dotPx / 2, dotPx, dotPx);
        }
      }

      // owner's location — a brighter marker that rotates with the globe;
      // the DOM pin follows its projected position on screen
      let ownerDx = 0;
      let ownerDy = 0;
      let ownerVisible = false;
      {
        const [ox, oy, oz] = OWNER;
        const a = ox * cosL + oy * sinL;
        const bb = oy * cosL - ox * sinL;
        const z = cosP * a + sinP * oz;
        if (z > 0.02) {
          ownerVisible = true;
          ownerDx = R * bb;
          ownerDy = -R * (oz * cosP - a * sinP);
          ctx.fillStyle = `rgba(${r},${g},${b},${(0.2 + 0.33 * z).toFixed(3)})`;
          ctx.beginPath();
          ctx.arc(c + ownerDx, c + ownerDy, 3.2, 0, Math.PI * 2);
          ctx.fill();
        }
      }
      const os = ownerScreenRef.current;
      os.dx = ownerDx;
      os.dy = ownerDy;
      os.visible = ownerVisible;
      const anchor = pinAnchorRef.current;
      if (anchor) {
        anchor.style.transform = `translate(${ownerDx.toFixed(2)}px, ${ownerDy.toFixed(2)}px)`;
        anchor.style.visibility = ownerVisible ? "visible" : "hidden";
      }
    };

    const VEL_STOP = 0.003; // deg/ms
    const MAX_VEL = 1.5; // deg/ms

    const render = () => {
      raf = 0;
      if (!alive) return;
      const now = performance.now();
      const dt = lastFrameAt ? Math.min(now - lastFrameAt, 64) : 16;
      lastFrameAt = now;

      const p = reduceMotion ? 1 : clamp01(scrollYProgress.get());
      const ease = smooth(reduceMotion ? 1 : clamp01(p / ROTATE_END));
      const baseLon = START_LON + (LON0 - START_LON) * ease;
      const baseLat = START_LAT + (LAT0 - START_LAT) * ease;
      const zoomT = reduceMotion ? 1 : clamp01((p - ROTATE_END) / (1 - ROTATE_END));
      const targetZoom = 1 + (MAX_ZOOM - 1) * smooth(zoomT);

      // inertial fling after release
      if (!dragging && !reduceMotion && (velLon !== 0 || velLat !== 0)) {
        dragLon += velLon * dt;
        dragLat += velLat * dt;
        const decay = Math.pow(0.9, dt / 16.67);
        velLon *= decay;
        velLat *= decay;
        const latWithDrag = baseLat + dragLat;
        if (latWithDrag > MAX_LAT) {
          dragLat = MAX_LAT - baseLat;
          velLat = 0;
        } else if (latWithDrag < MIN_LAT) {
          dragLat = MIN_LAT - baseLat;
          velLat = 0;
        }
        if (Math.abs(velLon) < VEL_STOP) velLon = 0;
        if (Math.abs(velLat) < VEL_STOP) velLat = 0;
      }

      const targetLon = baseLon + dragLon;
      const targetLat = Math.min(Math.max(baseLat + dragLat, MIN_LAT), MAX_LAT);

      const k = dragging || reduceMotion ? 1 : 0.16; // smooth follow on scroll
      curLon += (targetLon - curLon) * k;
      curLat += (targetLat - curLat) * k;
      curZoom += (targetZoom - curZoom) * k;

      paint(baseRadius() * curZoom);

      const settled =
        Math.abs(targetLon - curLon) < 0.02 &&
        Math.abs(targetLat - curLat) < 0.02 &&
        Math.abs(targetZoom - curZoom) < 0.0005;
      const inertial = !dragging && !reduceMotion && (velLon !== 0 || velLat !== 0);
      if ((!settled || inertial) && alive) raf = requestAnimationFrame(render);
    };

    const schedule = () => {
      if (!alive || raf) return;
      raf = requestAnimationFrame(render);
    };

    const onResize = () => {
      setupCanvas();
      schedule();
    };

    // drag-to-spin: pointer events on window, starting only inside the globe
    // disc and outside links/text inputs so page interactions keep working
    const finishDrag = () => {
      if (!dragging) return;
      dragging = false;
      draggingRef.current = false;
      document.body.style.userSelect = "";
      // no fling if the pointer rested before release or motion is reduced
      if (reduceMotion || performance.now() - lastMoveAt > 80) {
        velLon = 0;
        velLat = 0;
      }
      schedule();
    };

    const onPointerDown = (e: PointerEvent) => {
      if (e.button !== 0 || e.pointerType === "touch") return;
      if (!canDragFrom(e.target)) return;
      const dx = e.clientX - window.innerWidth * PIN_X;
      const dy = e.clientY - window.innerHeight * PIN_Y;
      const R = radiusRef.current;
      if (dx * dx + dy * dy > R * R) return;
      dragging = true;
      draggingRef.current = true;
      lastX = e.clientX;
      lastY = e.clientY;
      lastMoveAt = performance.now();
      velLon = 0;
      velLat = 0;
      document.body.style.userSelect = "none";
      schedule();
    };

    const onPointerMove = (e: PointerEvent) => {
      if (!dragging) return;
      const now = performance.now();
      const dx = e.clientX - lastX;
      const dy = e.clientY - lastY;
      if (dx === 0 && dy === 0) return;
      const dt = Math.max(now - lastMoveAt, 1);
      lastX = e.clientX;
      lastY = e.clientY;
      lastMoveAt = now;

      // drag the surface under the pointer: dragging right moves the view west
      const degPerPx = 100 / Math.max(radiusRef.current, 1);
      const dLon = -dx * degPerPx;
      const dLat = dy * degPerPx;
      dragLon += dLon;
      const p = reduceMotion ? 1 : clamp01(scrollYProgress.get());
      const baseLat =
        START_LAT +
        (LAT0 - START_LAT) * smooth(reduceMotion ? 1 : clamp01(p / ROTATE_END));
      dragLat = Math.min(Math.max(baseLat + dragLat + dLat, MIN_LAT), MAX_LAT) - baseLat;
      if (!reduceMotion) {
        velLon = Math.min(Math.max(velLon * 0.5 + (dLon / dt) * 0.5, -MAX_VEL), MAX_VEL);
        velLat = Math.min(Math.max(velLat * 0.5 + (dLat / dt) * 0.5, -MAX_VEL), MAX_VEL);
      }
      schedule();
    };

    // recolor when the theme flips (next-themes toggles the class on <html>)
    const mo = new MutationObserver(() => {
      rgb = readAccent();
      schedule();
    });
    mo.observe(document.documentElement, { attributes: true, attributeFilter: ["class"] });

    const unsubscribe = reduceMotion ? null : scrollYProgress.on("change", schedule);
    window.addEventListener("resize", onResize);
    window.addEventListener("pointerdown", onPointerDown);
    window.addEventListener("pointermove", onPointerMove, { passive: true });
    window.addEventListener("pointerup", finishDrag);
    window.addEventListener("pointercancel", finishDrag);
    window.addEventListener("blur", finishDrag);

    // reduced motion: jump straight to the final view; otherwise converge
    // from the start view to wherever the page is scrolled
    if (reduceMotion) render();
    else schedule();

    return () => {
      alive = false;
      if (raf) cancelAnimationFrame(raf);
      if (dragging) {
        dragging = false;
        draggingRef.current = false;
        document.body.style.userSelect = "";
      }
      unsubscribe?.();
      mo.disconnect();
      window.removeEventListener("resize", onResize);
      window.removeEventListener("pointerdown", onPointerDown);
      window.removeEventListener("pointermove", onPointerMove);
      window.removeEventListener("pointerup", finishDrag);
      window.removeEventListener("pointercancel", finishDrag);
      window.removeEventListener("blur", finishDrag);
    };
  }, [reduceMotion, scrollYProgress]);

  // coordinates appear only while hovering the pin (window-level pointer
  // tracking: the decorative layer sits under the z-10 content, so the pin
  // itself cannot be a DOM hover target); also switches the cursor to grab
  // over the draggable globe
  useEffect(() => {
    const setHover = (next: boolean) => {
      if (hoverRef.current === next) return;
      hoverRef.current = next;
      setHoverCoords(next);
    };
    let cursor = "";
    const setCursor = (next: string) => {
      if (cursor === next) return;
      cursor = next;
      document.documentElement.style.cursor = next;
    };
    const evaluateHover = () => {
      const pos = lastPointer.current;
      if (!pos || draggingRef.current) return setHover(false);
      const ready = !!reduceMotion || scrollYProgress.get() >= PIN_READY_AT;
      const os = ownerScreenRef.current;
      const dx = pos.x - (window.innerWidth * PIN_X + os.dx);
      const dy = pos.y - (window.innerHeight * PIN_Y + os.dy);
      setHover(ready && os.visible && dx * dx + dy * dy <= HOVER_RADIUS * HOVER_RADIUS);
    };
    const insideGlobe = (x: number, y: number) => {
      const R = radiusRef.current;
      const dx = x - window.innerWidth * PIN_X;
      const dy = y - window.innerHeight * PIN_Y;
      return dx * dx + dy * dy <= R * R;
    };
    const onMove = (e: PointerEvent) => {
      if (e.pointerType === "touch") return;
      lastPointer.current = { x: e.clientX, y: e.clientY };
      evaluateHover();
      if (draggingRef.current) {
        setCursor("grabbing");
      } else {
        const over = canDragFrom(e.target) && insideGlobe(e.clientX, e.clientY);
        setCursor(over ? "grab" : "");
      }
    };
    const onLeave = () => {
      lastPointer.current = null;
      setHover(false);
      setCursor("");
    };
    const onUp = () => {
      if (!draggingRef.current) setCursor("");
    };

    window.addEventListener("pointermove", onMove, { passive: true });
    document.documentElement.addEventListener("pointerleave", onLeave);
    window.addEventListener("blur", onLeave);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onUp);
    const unsub = scrollYProgress.on("change", evaluateHover);

    return () => {
      window.removeEventListener("pointermove", onMove);
      document.documentElement.removeEventListener("pointerleave", onLeave);
      window.removeEventListener("blur", onLeave);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onUp);
      unsub();
      document.documentElement.style.cursor = "";
    };
  }, [reduceMotion, scrollYProgress]);

  return (
    <div aria-hidden className="pointer-events-none fixed inset-0 z-0 overflow-hidden">
      {/* translucent scrim: theme background over the globe */}
      <div className="absolute inset-0 bg-background/92" />
      {/* canvas and pin share the same anchor point (68%, 55%) */}
      <canvas
        ref={canvasRef}
        className="absolute left-[68%] top-[55%] -ml-[500px] -mt-[500px] h-[1000px] w-[1000px]"
      />
      {/* owner's pin + coordinates: this wrapper is translated by the canvas
          loop to follow the owner's marker as the globe turns / is dragged */}
      <div ref={pinAnchorRef} className="invisible absolute left-[68%] top-[55%]">
        <motion.div
          style={reduceMotion ? { opacity: 1 } : { opacity: pinOpacity }}
          className="absolute -left-8 -top-8 h-16 w-16 text-accent"
        >
          <svg viewBox="-16 -16 32 32" className="h-full w-full" fill="none">
            <g className="globe-ping">
              <circle r={5} fill="none" stroke="currentColor" strokeWidth={0.75} className="opacity-50" />
            </g>
            <circle r={2.5} fill="currentColor" className="opacity-70" />
            <path
              d="M4.5 0H8M-4.5 0H-8M0 4.5V8M0 -4.5V-8"
              stroke="currentColor"
              strokeWidth={0.75}
              className="opacity-50"
            />
          </svg>
        </motion.div>
        <p
          className={cn(
            "absolute left-0 top-[56px] -translate-x-1/2 whitespace-nowrap font-mono text-[10px] text-muted transition-opacity duration-200 motion-reduce:transition-none sm:text-xs",
            hoverCoords ? "opacity-100" : "opacity-0"
          )}
        >
          {coordsLabel}
        </p>
      </div>
    </div>
  );
}
