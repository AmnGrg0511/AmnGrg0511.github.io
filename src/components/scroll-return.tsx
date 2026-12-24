"use client";

import { useEffect } from "react";
import { markSeen } from "@/lib/seen";

// Cross-site scroll restoration. Leaving the portfolio for an external page
// (a project's live site, a CP profile, LinkedIn) saves the exact scroll
// position; returning from an external site restores it. Grace's page lives
// on the same origin, so the saved point is readable when its back link
// brings the visitor home. Internal navigation is unaffected, and bfcache
// restores are skipped (the browser already preserved the scroll natively).
const KEY = "portfolio:return";

function saveReturnPoint() {
  try {
    sessionStorage.setItem(
      KEY,
      JSON.stringify({ path: location.pathname, y: window.scrollY })
    );
  } catch {
    // storage unavailable — the return point is best-effort
  }
}

function restoreIfReturning() {
  try {
    const saved = sessionStorage.getItem(KEY);
    if (!saved) return;
    const { path, y } = JSON.parse(saved) as { path: string; y: number };
    if (path === location.pathname && Math.abs(window.scrollY - y) > 4) {
      // "instant" defeats the page's CSS smooth-scrolling for restoration
      window.scrollTo({ top: y, behavior: "instant" });
    }
    sessionStorage.removeItem(KEY);
  } catch {
    try {
      sessionStorage.removeItem(KEY);
    } catch {
      // nothing to clean up
    }
  }
}

export function ScrollReturn() {
  useEffect(() => {
    // first visit of this tab: from now on, reveals render instantly
    markSeen();

    // capture external navigation clicks — save before the browser leaves
    function onClickCapture(e: MouseEvent) {
      if (e.defaultPrevented || e.button !== 0) return;
      if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
      const el = e.target as HTMLElement | null;
      const a = el?.closest?.("a");
      if (!a) return;
      let external = a.getAttribute("target") === "_blank";
      if (!external) {
        try {
          external = new URL(a.href, location.href).origin !== location.origin;
        } catch {
          external = false;
        }
      }
      if (external) saveReturnPoint();
    }
    document.addEventListener("click", onClickCapture, true);

    // only restore when the visitor came back from outside the portfolio
    const cameFromOutside = (() => {
      if (!document.referrer) return false;
      try {
        const ref = new URL(document.referrer);
        // our own pages live on this origin at "/" and "/works/*"; anything
        // else — Grace's /grace/, Vercel (another origin with its own "/"),
        // external sites — is a departure from outside
        const isOwnPage =
          ref.origin === location.origin &&
          (ref.pathname === "/" || ref.pathname.startsWith("/works"));
        return !isOwnPage;
      } catch {
        return false;
      }
    })();

    if (cameFromOutside) {
      restoreIfReturning();
      // guards against late layout shifts (fonts, images settling)
      if (document.readyState !== "complete") {
        window.addEventListener("load", restoreIfReturning, { once: true });
      }
      const late = window.setTimeout(restoreIfReturning, 400);
      const onPageshow = (e: PageTransitionEvent) => {
        if (!e.persisted) restoreIfReturning();
      };
      window.addEventListener("pageshow", onPageshow);
      return () => {
        window.clearTimeout(late);
        document.removeEventListener("click", onClickCapture, true);
        window.removeEventListener("pageshow", onPageshow);
      };
    }

    const onPageshow = (e: PageTransitionEvent) => {
      if (!e.persisted) restoreIfReturning();
    };
    window.addEventListener("pageshow", onPageshow);
    return () => {
      document.removeEventListener("click", onClickCapture, true);
      window.removeEventListener("pageshow", onPageshow);
    };
  }, []);

  return null;
}
