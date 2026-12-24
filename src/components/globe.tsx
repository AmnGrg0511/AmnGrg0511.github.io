"use client";

import { useEffect, useRef, useState } from "react";
import { useReducedMotion, useScroll, useTransform, motion } from "motion/react";
import { profile } from "@/content/profile";
import { cn } from "@/lib/cn";
import { landDots } from "@/lib/land-dots";

// Hand-rolled Canvas 2D dot-matrix globe — real 3D math, no library.
// Scroll turns the sphere from the Atlantic around to the owner's exact
// location (28.3379N, 77.3351E), then zooms gently while the pin and
// coordinates fade in. Kept very low-contrast (see AGENTS.md).
const LAT0 = 28.3379; // owner's exact location (Google Maps share link)
const LON0 = 77.3351;
const START_LAT = 12; // start view: the Atlantic / northern South America
const START_LON = -50;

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

export function Globe() {
  const reduceMotion = useReducedMotion();
  const { scrollYProgress } = useScroll();
  // the pin appears as the globe finishes turning to the owner's location
  const pinOpacity = useTransform(scrollYProgress, [PIN_READY_AT, 0.86], [0, 1]);

  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [hoverCoords, setHoverCoords] = useState(false);
  const hoverRef = useRef(false);
  const lastPointer = useRef<{ x: number; y: number } | null>(null);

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

    let alive = true;
    let raf = 0;

    const paint = (R: number) => {
      const c = SIZE / 2;
      const [r, g, b] = rgb;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, SIZE, SIZE);

      // atmosphere glow behind the sphere
      const glow = ctx.createRadialGradient(c, c, R * 0.78, c, c, R * 1.22);
      glow.addColorStop(0, `rgba(${r},${g},${b},0)`);
      glow.addColorStop(0.7, `rgba(${r},${g},${b},0.06)`);
      glow.addColorStop(1, `rgba(${r},${g},${b},0)`);
      ctx.fillStyle = glow;
      ctx.beginPath();
      ctx.arc(c, c, R * 1.22, 0, Math.PI * 2);
      ctx.fill();

      // faint limb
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

      // owner's location — a bright dot that rotates with the globe
      {
        const [ox, oy, oz] = OWNER;
        const a = ox * cosL + oy * sinL;
        const bb = oy * cosL - ox * sinL;
        const z = cosP * a + sinP * oz;
        if (z > 0) {
          const x = c + R * bb;
          const y = c - R * (oz * cosP - a * sinP);
          ctx.fillStyle = `rgba(${r},${g},${b},${(0.2 + 0.33 * z).toFixed(3)})`;
          ctx.beginPath();
          ctx.arc(x, y, 3.2, 0, Math.PI * 2);
          ctx.fill();
        }
      }
    };

    const render = () => {
      raf = 0;
      if (!alive) return;

      const p = reduceMotion ? 1 : clamp01(scrollYProgress.get());
      const ease = smooth(reduceMotion ? 1 : clamp01(p / ROTATE_END));
      const targetLon = START_LON + (LON0 - START_LON) * ease;
      const targetLat = START_LAT + (LAT0 - START_LAT) * ease;
      const zoomT = reduceMotion ? 1 : clamp01((p - ROTATE_END) / (1 - ROTATE_END));
      const targetZoom = 1 + (MAX_ZOOM - 1) * smooth(zoomT);

      const k = reduceMotion ? 1 : 0.16; // smooth follow on scroll
      curLon += (targetLon - curLon) * k;
      curLat += (targetLat - curLat) * k;
      curZoom += (targetZoom - curZoom) * k;

      const baseRadius = window.innerWidth < 700 ? 185 : RADIUS;
      paint(baseRadius * curZoom);

      const settled =
        Math.abs(targetLon - curLon) < 0.02 &&
        Math.abs(targetLat - curLat) < 0.02 &&
        Math.abs(targetZoom - curZoom) < 0.0005;
      if (!settled && alive) raf = requestAnimationFrame(render);
    };

    const schedule = () => {
      if (!alive || raf) return;
      raf = requestAnimationFrame(render);
    };

    const onResize = () => {
      setupCanvas();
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

    // reduced motion: jump straight to the final view; otherwise converge
    // from the start view to wherever the page is scrolled
    if (reduceMotion) render();
    else schedule();

    return () => {
      alive = false;
      if (raf) cancelAnimationFrame(raf);
      unsubscribe?.();
      window.removeEventListener("resize", onResize);
      mo.disconnect();
    };
  }, [reduceMotion, scrollYProgress]);

  // coordinates appear only while hovering the pin (window-level pointer
  // tracking: the decorative layer sits under the z-10 content, so the pin
  // itself cannot be a DOM hover target)
  useEffect(() => {
    const setHover = (next: boolean) => {
      if (hoverRef.current === next) return;
      hoverRef.current = next;
      setHoverCoords(next);
    };
    const evaluate = () => {
      const pos = lastPointer.current;
      if (!pos) return setHover(false);
      const ready = !!reduceMotion || scrollYProgress.get() >= PIN_READY_AT;
      const dx = pos.x - window.innerWidth * PIN_X;
      const dy = pos.y - window.innerHeight * PIN_Y;
      setHover(ready && dx * dx + dy * dy <= HOVER_RADIUS * HOVER_RADIUS);
    };
    const onMove = (e: PointerEvent) => {
      lastPointer.current = { x: e.clientX, y: e.clientY };
      evaluate();
    };
    const onLeave = () => {
      lastPointer.current = null;
      setHover(false);
    };

    window.addEventListener("pointermove", onMove, { passive: true });
    document.documentElement.addEventListener("pointerleave", onLeave);
    window.addEventListener("blur", onLeave);
    const unsub = scrollYProgress.on("change", evaluate);

    return () => {
      window.removeEventListener("pointermove", onMove);
      document.documentElement.removeEventListener("pointerleave", onLeave);
      window.removeEventListener("blur", onLeave);
      unsub();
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
      {/* owner's pin — fades in as the globe finishes turning to the location */}
      <motion.div
        style={reduceMotion ? { opacity: 1 } : { opacity: pinOpacity }}
        className="absolute left-[68%] top-[55%] -ml-8 -mt-8 h-16 w-16 text-accent"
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
          "absolute left-[68%] top-[calc(55%+56px)] -translate-x-1/2 whitespace-nowrap font-mono text-[10px] text-muted transition-opacity duration-200 motion-reduce:transition-none sm:text-xs",
          hoverCoords ? "opacity-100" : "opacity-0"
        )}
      >
        {coordsLabel}
      </p>
    </div>
  );
}
