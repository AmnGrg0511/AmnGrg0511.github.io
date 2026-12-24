// Session-scoped "seen" flag: reveal animations play on the first visit of a
// tab, and every return afterwards (in-app back, reload, cross-site return)
// renders instantly. sessionStorage is per-tab, so a brand-new tab sees the
// site fresh — exactly the desired semantics.
const KEY = "portfolio:seen";

let cached: boolean | undefined;

export function hasSeen(): boolean {
  if (cached === undefined) {
    try {
      cached = sessionStorage.getItem(KEY) === "1";
    } catch {
      cached = false;
    }
  }
  return cached;
}

export function markSeen() {
  if (cached) return;
  cached = true;
  try {
    sessionStorage.setItem(KEY, "1");
  } catch {
    // storage unavailable — animations will replay per load, acceptable
  }
}
