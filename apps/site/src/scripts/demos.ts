// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The small demos (the tool cards, the "why" cards, the invoice being fixed, the use cases'
// pictures) are CSS loops. Left alone they'd all run forever, most on the same 6s clock, so
// they'd pulse together and never rest. Instead each one plays once when it scrolls into view
// or the pointer comes onto it, then rests on its finished picture. Demos that come into view
// together start a little apart, the gaps shrinking down the row.

import { fine } from "./util";

/** Every loop holds its finished picture at 88% of its cycle. */
const REST = 0.88;
/** Start offsets for demos that come into view together. */
const GAPS = [0, 140, 260, 360, 440, 500, 540];

// A loop's currentTime counts from before its delay, so the same time for every loop in a demo
// keeps them in step: the platform labels, which start 3s and 6s late, rest on the same frame
// as the highlight that moves between them.
const loops = (el: HTMLElement) =>
  el
    .getAnimations({ subtree: true })
    .filter(
      (a): a is CSSAnimation =>
        a instanceof CSSAnimation &&
        a.animationName !== "blink" &&
        a.effect?.getTiming().iterations === Number.POSITIVE_INFINITY,
    );
const length = (a: Animation) => Number(a.effect?.getTiming().duration) || 0;

const demos = [...document.querySelectorAll<HTMLElement>(".vis, .ucv, .wv, .desk")];
const played = new WeakSet<HTMLElement>();
const timers = new WeakMap<HTMLElement, number>();

/** Hold every loop in a demo on one frame: its start, or its finished picture once it played. */
function hold(el: HTMLElement): void {
  timers.delete(el);
  for (const a of loops(el)) {
    a.pause();
    a.currentTime = played.has(el) ? length(a) * REST : 0;
  }
}

function play(el: HTMLElement): void {
  const all = loops(el);
  if (!all.length || timers.has(el)) {
    return;
  }
  played.add(el);
  for (const a of all) {
    a.currentTime = 0;
    a.play();
  }
  timers.set(
    el,
    window.setTimeout(() => hold(el), Math.max(...all.map(length)) * REST),
  );
}

if (demos.length) {
  const io = new IntersectionObserver(
    (entries) => {
      entries
        .filter((e) => e.isIntersecting)
        .forEach((e, i) => {
          io.unobserve(e.target);
          window.setTimeout(
            // One the pointer already played while it was barely on screen doesn't play again.
            () => played.has(e.target as HTMLElement) || play(e.target as HTMLElement),
            GAPS[Math.min(i, GAPS.length - 1)],
          );
        });
    },
    { threshold: 0.5 },
  );
  if (fine) {
    for (const el of demos) {
      el.addEventListener("pointerenter", () => play(el));
    }
  }

  // Under reduced motion the CSS turns the loops off. When motion is allowed (at load, or
  // after the setting changes back) the browser makes them anew, running, so hold them again.
  const motion = matchMedia("(prefers-reduced-motion: reduce)");
  const start = () => {
    if (motion.matches) {
      return;
    }
    for (const el of demos) {
      clearTimeout(timers.get(el));
      hold(el);
      if (!played.has(el)) {
        io.observe(el);
      }
    }
  };
  motion.addEventListener("change", () => requestAnimationFrame(start));
  start();
}
