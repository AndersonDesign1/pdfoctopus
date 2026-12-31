// SPDX-License-Identifier: AGPL-3.0-or-later
//
// On every page: the octopuses that are alive glance around and watch the pointer, and the
// footer's name settles back to lie down once it scrolls into view.

import { calm, fine, once } from "./util";

/**
 * The octopus's eyes: on their own they glance left, back, right and back; when the pointer
 * moves they follow it, then drift back to glancing. Only while it's on screen.
 */
export function watch(svg: SVGSVGElement): void {
  const pupils = [...svg.querySelectorAll<SVGCircleElement>(".pu")];
  if (!pupils.length || calm) {
    return;
  }
  const base = pupils.map((c) => [
    Number(c.getAttribute("cx")) - 0.5,
    Number(c.getAttribute("cy")) - 0.4,
  ]);
  // x, y, and how long to hold there (ms)
  const glances = [
    [0, 0, 900],
    [-1.25, 0, 1300],
    [0, 0, 700],
    [1.25, 0, 1300],
    [0, 0, 1600],
    [0.9, -0.7, 1000],
    [0, 0, 1200],
  ] as const;
  let x = 0;
  let y = 0;
  let tx = 0;
  let ty = 0;
  let gi = 0;
  let until = 0;
  let pointerAt = -1e9;
  let px = 0;
  let py = 0;
  let raf = 0;
  let last = 0;
  let seen = true;
  const tick = (t: number) => {
    raf = 0;
    if (!seen) {
      return;
    }
    const dt = Math.min(64, t - (last || t));
    last = t;
    if (t - pointerAt < 2200) {
      const r = svg.getBoundingClientRect();
      const dx = px - (r.left + r.width / 2);
      const dy = py - (r.top + r.height * 0.47);
      const d = Math.hypot(dx, dy) || 1;
      const k = Math.min(1, d / 360) * 1.25;
      tx = (dx / d) * k;
      ty = (dy / d) * k;
    } else {
      if (t >= until) {
        gi = (gi + 1) % glances.length;
        until = t + (glances[gi]?.[2] ?? 1000);
      }
      tx = glances[gi]?.[0] ?? 0;
      ty = glances[gi]?.[1] ?? 0;
    }
    const ease = 1 - 0.0009 ** ((dt / 1000) * 2.2);
    x += (tx - x) * ease;
    y += (ty - y) * ease;
    pupils.forEach((c, i) => {
      const [bx, by] = base[i] as number[];
      c.setAttribute("cx", ((bx as number) + x).toFixed(2));
      c.setAttribute("cy", ((by as number) + y).toFixed(2));
    });
    raf = requestAnimationFrame(tick);
  };
  if (fine) {
    addEventListener(
      "pointermove",
      (e) => {
        px = e.clientX;
        py = e.clientY;
        pointerAt = performance.now();
      },
      { passive: true },
    );
  }
  new IntersectionObserver((entries) => {
    seen = !!entries[0]?.isIntersecting;
    if (seen && !raf) {
      last = 0;
      raf = requestAnimationFrame(tick);
    }
  }).observe(svg);
}

for (const svg of document.querySelectorAll<SVGSVGElement>("svg[data-alive]")) {
  watch(svg);
}

const name = document.getElementById("bigw");
if (name && !calm) {
  name.classList.add("pre");
  once(name, 0.4, () => {
    name.getBoundingClientRect();
    name.classList.add("up");
    requestAnimationFrame(() => name.classList.remove("pre"));
  });
}
