import { useEffect } from "react";

/** Lightweight placeholder shown while the Ijambo page code, feed and first track are loading. */
export function IjamboSkeleton({ standalone = false }: { standalone?: boolean }) {
  useEffect(() => {
    if (!standalone) return;
    const root = document.documentElement;
    root.classList.add("ijambo-route");
    return () => { if (!root.classList.contains("ijambo-create-route")) root.classList.remove("ijambo-route"); };
  }, [standalone]);
  const stage = (
    <div className="ij-skel" role="status" aria-label="Loading Ijambo">
      <span className="ij-skel-sweep" aria-hidden="true"/>
      <div className="ij-skel-quote" aria-hidden="true"><i/><i/><i/><i/></div>
      <div className="ij-skel-rail" aria-hidden="true"><i/><i/><i/></div>
      <div className="ij-skel-caption" aria-hidden="true"><i/><i/><b/></div>
      <div className="ij-skel-music" aria-hidden="true"><i/><span/></div>
    </div>
  );
  return standalone ? <section className="ij-page ij-page-skeleton" aria-label="Ijambo — Word of God"><div className="ij-stage ij-stage-skeleton">{stage}</div></section> : stage;
}
