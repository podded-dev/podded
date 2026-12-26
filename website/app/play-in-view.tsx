"use client";

import { useEffect, useRef, type ReactNode } from "react";

/**
 * Holds a looping scene at its first frame until the visitor reaches it, so the story is seen from
 * its start, and pauses it again while it is off screen. Covers both kinds of motion a scene uses:
 * CSS animations (held by `.play-in-view` in globals.css until `data-play` is set) and the SMIL
 * inside its SVGs, which is rewound to zero on arrival so the two stay in step. Without JavaScript
 * the scene simply plays, as before.
 */
export function PlayInView({ children, className }: { children: ReactNode; className?: string }) {
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const svgs = [...el.querySelectorAll("svg")];
    for (const svg of svgs) {
      svg.pauseAnimations();
      svg.setCurrentTime(0);
    }
    const observer = new IntersectionObserver(
      ([entry]) => {
        el.toggleAttribute("data-play", entry.isIntersecting);
        for (const svg of svgs) {
          if (entry.isIntersecting) svg.unpauseAnimations();
          else svg.pauseAnimations();
        }
      },
      { threshold: 0.25 },
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  return (
    <div ref={ref} className={`play-in-view ${className ?? ""}`}>
      <noscript>
        <style>{".play-in-view *{animation-play-state:running!important}"}</style>
      </noscript>
      {children}
    </div>
  );
}
