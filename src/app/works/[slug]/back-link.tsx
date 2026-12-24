"use client";

import Link from "next/link";
import { ArrowLeft } from "lucide-react";
import { useRouter } from "next/navigation";

// "back" behaves like a browser back when the case study was opened from
// within the portfolio — Next restores the exact scroll position on POP
// navigations. Direct visits (new tab, external referral, no in-app
// history) fall back to pushing the home page, which lands at the top.
export function BackLink() {
  const router = useRouter();

  return (
    <Link
      href="/"
      onClick={(e) => {
        const state = window.history.state as { __NA?: boolean } | null;
        if (state?.__NA) {
          e.preventDefault();
          router.back();
        }
      }}
      className="inline-flex items-center gap-2 font-mono text-sm text-muted transition-colors hover:text-accent"
    >
      <ArrowLeft size={14} /> back
    </Link>
  );
}
