// SPDX-License-Identifier: AGPL-3.0-or-later
//
// A document's contents: the section you're reading is marked, in purple.

const links = [...document.querySelectorAll<HTMLAnchorElement>(".toc a[href^='#']")];
const sections = links
  .map((a) => document.getElementById(decodeURIComponent(a.hash.slice(1))))
  .filter((h): h is HTMLElement => h !== null);

if (links.length && sections.length) {
  const mark = () => {
    // The last heading that has passed the top third of the window.
    const line = innerHeight / 3;
    let current = 0;
    sections.forEach((h, i) => {
      if (h.getBoundingClientRect().top <= line) {
        current = i;
      }
    });
    links.forEach((a, i) => {
      if (i === current) {
        a.setAttribute("aria-current", "true");
      } else {
        a.removeAttribute("aria-current");
      }
    });
  };
  let raf = 0;
  addEventListener(
    "scroll",
    () => {
      if (!raf) {
        raf = requestAnimationFrame(() => {
          raf = 0;
          mark();
        });
      }
    },
    { passive: true },
  );
  mark();
}

// Folded documents: a link to a section (or to anything inside one) opens it first.
const folds = [...document.querySelectorAll<HTMLDetailsElement>("details.fs")];
if (folds.length) {
  const reveal = () => {
    const id = decodeURIComponent(location.hash.slice(1));
    const target = id ? document.getElementById(id) : null;
    const box = target?.closest<HTMLDetailsElement>("details.fs");
    if (!target || !box) {
      return;
    }
    box.open = true;
    target.scrollIntoView({ block: "start" });
  };
  addEventListener("hashchange", reveal);
  reveal();
}
