import { useEffect, useRef, useState } from "react";

/** Whether an element is on screen, for a scene that should only run while someone can see it. */
export function useInView<T extends HTMLElement>(threshold = 0.35) {
  const ref = useRef<T>(null);
  const [inView, setInView] = useState(false);

  useEffect(() => {
    if (!ref.current) return;
    const observer = new IntersectionObserver(([entry]) => setInView(entry.isIntersecting), {
      threshold,
    });
    observer.observe(ref.current);
    return () => observer.disconnect();
  }, [threshold]);

  return { ref, inView };
}

export const prefersStill = () => matchMedia("(prefers-reduced-motion: reduce)").matches;
