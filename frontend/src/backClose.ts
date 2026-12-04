import { useEffect, useRef } from "react";

/** Removes every dialog/guard history entry in one jump, then runs `then` (used when leaving the room so Back never returns into it). */
export function unwindDialogHistory(then: () => void) {
  const count = backCloseStack.length;
  backCloseStack.length = 0;
  if (count === 0) { then(); return; }
  pendingBacks += 1;
  afterBack.push(then);
  window.history.go(-count);
  // If the browser never reports the jump, continue anyway.
  window.setTimeout(() => { if (afterBack.includes(then)) { pendingBacks = 0; afterBack.splice(0).forEach((run) => run()); } }, 1200);
}

/** Phone/browser Back closes the open dialog instead of leaving the page. Opening pushes one history entry; closing by any means removes it again. */
const backCloseStack: string[] = [];
// When one dialog closes and another opens in the same moment, the new entry waits until the old one has finished going back.
let pendingBacks = 0;
const afterBack: Array<() => void> = [];
if (typeof window !== "undefined") {
  window.addEventListener("popstate", () => {
    if (pendingBacks <= 0) return;
    pendingBacks -= 1;
    if (pendingBacks === 0) window.setTimeout(() => afterBack.splice(0).forEach((run) => run()), 0);
  });
}
export function useBackClose(active: boolean, onClose: () => void, keep = false) {
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  useEffect(() => {
    if (!active) return;
    const id = `m${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
    let pushed = false;
    let cancelled = false;
    const isOurs = () => (window.history.state as { __modal?: string } | null)?.__modal === id;
    const onPop = () => {
      // Only the top-most dialog reacts, and only once its own history entry has been popped.
      if (!pushed || backCloseStack[backCloseStack.length - 1] !== id || isOurs()) return;
      backCloseStack.pop(); pushed = false;
      closeRef.current();
      // A guard (the room) puts its entry back, so every further Back press is caught the same way.
      if (keep) window.setTimeout(() => { if (!cancelled && !pushed) push(); }, 0);
    };
    // Deferred by a tick so React StrictMode's immediate re-mount does not leave a stray entry.
    const push = () => {
      if (cancelled) return;
      try { window.history.pushState({ ...(window.history.state || {}), __modal: id }, ""); backCloseStack.push(id); pushed = true; } catch { /* History unavailable: Back simply behaves as before. */ }
    };
    const timer = window.setTimeout(() => { if (pendingBacks > 0) afterBack.push(push); else push(); }, 0);
    window.addEventListener("popstate", onPop);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
      window.removeEventListener("popstate", onPop);
      if (!pushed) return;
      const index = backCloseStack.lastIndexOf(id);
      if (index < 0) return;
      const wasTop = index === backCloseStack.length - 1;
      if (index >= 0) backCloseStack.splice(index, 1);
      // Closed with a button or by tapping outside: remove the extra entry so Back goes to the real previous page.
      if (wasTop && isOurs()) { pendingBacks += 1; window.history.back(); }
    };
  }, [active]);
}

