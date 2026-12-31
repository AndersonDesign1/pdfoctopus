// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Small helpers shared by the site's scripts.

export const calm = matchMedia("(prefers-reduced-motion: reduce)").matches;
export const fine = matchMedia("(pointer: fine)").matches;
export const byId = <T extends HTMLElement = HTMLElement>(id: string) =>
  document.getElementById(id) as T;

/** Add a class once an element scrolls into view. */
export function once(el: HTMLElement, threshold: number, then: () => void): void {
  const io = new IntersectionObserver(
    (entries) => {
      if (!entries[0]?.isIntersecting) {
        return;
      }
      io.disconnect();
      then();
    },
    { threshold },
  );
  io.observe(el);
}
