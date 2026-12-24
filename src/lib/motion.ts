"use client";

"use client";

import { useMemo } from "react";
import type { Variants } from "motion/react";
import { hasSeen } from "./seen";

// Reveal variants. When the visitor has already seen the page this session,
// durations collapse to zero: elements still mount in the hidden state
// (identical prerendered markup — no hydration mismatch) but resolve to
// their final state instantly, so returns never replay animations.
export function revealVariants(instant: boolean): {
  container: Variants;
  item: Variants;
} {
  if (instant) {
    return {
      container: {
        hidden: {},
        show: { transition: { staggerChildren: 0, delayChildren: 0 } },
      },
      item: {
        hidden: { opacity: 0, y: 24 },
        show: {
          opacity: 1,
          y: 0,
          transition: { duration: 0, ease: "easeOut" },
        },
      },
    };
  }
  return {
    container: {
      hidden: {},
      show: {
        transition: {
          staggerChildren: 0.08,
          delayChildren: 0.1,
        },
      },
    },
    item: {
      hidden: { opacity: 0, y: 24 },
      show: {
        opacity: 1,
        y: 0,
        transition: { duration: 0.5, ease: "easeOut" },
      },
    },
  };
}

export function useRevealVariants(): {
  container: Variants;
  item: Variants;
} {
  const instant = hasSeen();
  return useMemo(() => revealVariants(instant), [instant]);
}
