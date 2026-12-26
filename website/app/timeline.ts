// ——— CSS timelines for the site's looping scenes ———
// Each scene is one loop; every actor gets its own keyframes, written in percent of that loop,
// so they stay in step. Everything built during the loop fades out after `end`.

export type Window = [number, number];

export function timeline(loop: string, end: number) {
  const rule = (name: string, frames: string, easing = "linear") =>
    `@keyframes ${name}{${frames}}\n.${name}{opacity:0;animation:${name} ${loop} ${easing} infinite}`;

  return {
    /** Appears at `at` and stays until the end of the loop. */
    fade: (name: string, at: number) =>
      rule(name, `0%,${at}%{opacity:0}${at + 2}%,${end}%{opacity:1}${end + 3}%,100%{opacity:0}`),

    /** Shown during each window. */
    during: (name: string, windows: Window[]) =>
      rule(
        name,
        `0%{opacity:0}${windows.map(([a, b]) => `${a}%{opacity:0}${a + 2}%,${b - 1}%{opacity:1}${b + 1}%{opacity:0}`).join("")}100%{opacity:0}`,
      ),

    /** Slides in from the left at `at` and stays until the end of the loop. */
    slide: (name: string, at: number) =>
      rule(
        name,
        `0%,${at}%{opacity:0;transform:translateX(-8px)}${at + 2}%,${end}%{opacity:1;transform:translateX(0)}${end + 3}%,100%{opacity:0;transform:translateX(0)}`,
      ),

    /** Rises out of the floor at `at`, growing from its bottom edge, and stays. */
    grow: (name: string, at: number) =>
      `${rule(
        name,
        `0%,${at}%{opacity:0;transform:scaleY(.05)}${at + 1}%{opacity:1}${at + 5}%,${end}%{opacity:1;transform:scaleY(1)}${end + 3}%,100%{opacity:0;transform:scaleY(1)}`,
        "cubic-bezier(.3,.7,.4,1)",
      )}\n.${name}{transform-box:fill-box;transform-origin:50% 100%}`,

    /** A bar that fills from the left across the window, then stays full. */
    sweep: (name: string, [a, b]: Window) =>
      `${rule(
        name,
        `0%,${a}%{opacity:1;transform:scaleX(0)}${b}%,${end}%{opacity:1;transform:scaleX(1)}${end + 3}%,100%{opacity:0;transform:scaleX(1)}`,
      )}\n.${name}{transform-box:fill-box;transform-origin:0 50%}`,

    /** A short flash at `at`. */
    flash: (name: string, at: number) =>
      rule(name, `0%,${at}%{opacity:0}${at + 2}%{opacity:1}${at + 6}%,100%{opacity:0}`),
  };
}
