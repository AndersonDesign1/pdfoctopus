// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The small demos (the tool cards, the "why" cards, the invoice being fixed, the use cases'
// pictures) are CSS loops. Left alone they'd all run forever, most on the same 6s clock, so
// they'd pulse together and never rest. Instead each one plays once when it scrolls into view
// or the pointer comes onto it, then rests on its finished picture. Demos that come into view
// together start a little apart, the gaps shrinking down the row.

import { calm, fine } from "./util";

/** Every loop holds its finished picture at 88% of its cycle. */
const REST = 0.88;
/** Start offsets for demos that come into view together. */
const GAPS = [0, 140, 260, 360, 440, 500, 540];

const loops = (el: HTMLElement) =>
  el
    .getAnimations({ subtree: true })
    .filter(
      (a): a is CSSAnimation =>
        a instanceof CSSAnimation &&
        a.animationName !== "blink" &&
        a.effect?.getTiming().iterations === Infinity,
    );
const length = (a: Animation) => Number(a.effect?.getTiming().duration) || 0;

function setUp(el: HTMLElement): () => void {
  let timer = 0;
  let playing = false;
  const rest = () => {
    playing = false;
    for (const a of loops(el)) {
      a.pause();
      a.currentTime = length(a) * REST;
    }
  };
  // Hold the first frame until it plays.
  for (const a of loops(el)) {
    a.pause();
    a.currentTime = 0;
  }
  const play = () => {
    const all = loops(el);
    if (!all.length || playing) return;
    playing = true;
    clearTimeout(timer);
    for (const a of all) {
      a.currentTime = 0;
      a.play();
    }
    timer = window.setTimeout(rest, Math.max(...all.map(length)) * REST);
  };
  if (fine) el.addEventListener("pointerenter", play);
  return play;
}

if (!calm) {
  const demos = [...document.querySelectorAll<HTMLElement>(".vis, .ucv, .wv, .desk")];
  const plays = new Map(demos.map((el) => [el, setUp(el)]));
  const io = new IntersectionObserver(
    (entries) => {
      entries
        .filter((e) => e.isIntersecting)
        .forEach((e, i) => {
          io.unobserve(e.target);
          const play = plays.get(e.target as HTMLElement);
          window.setTimeout(() => play?.(), GAPS[Math.min(i, GAPS.length - 1)]);
        });
    },
    { threshold: 0.5 },
  );
  for (const el of demos) io.observe(el);
}
