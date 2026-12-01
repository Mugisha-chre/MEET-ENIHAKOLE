/** Nearest ancestor that actually scrolls (the app scrolls inside `.main-content`, not the window). */
export function findScrollRoot(node: Element | null): Element | null {
  let el = node?.parentElement ?? null;
  while (el && el !== document.body && el !== document.documentElement) {
    if (/(auto|scroll)/.test(getComputedStyle(el).overflowY)) return el;
    el = el.parentElement;
  }
  return null;
}

/**
 * Calls `onNear` once when `node` is within `margin` px of the visible area of its scroller.
 * A plain IntersectionObserver ignores rootMargin for elements clipped by an inner scroller, which is why
 * lists used to show empty gaps until a card was already on screen; observing against the real scroller fixes that.
 */
export function observeNear(node: Element, onNear: () => void, margin = 1600): () => void {
  if (typeof IntersectionObserver === "undefined") { onNear(); return () => undefined; }
  const observer = new IntersectionObserver((entries) => {
    if (entries.some((entry) => entry.isIntersecting)) { observer.disconnect(); onNear(); }
  }, { root: findScrollRoot(node), rootMargin: `${margin}px 0px` });
  observer.observe(node);
  return () => observer.disconnect();
}
