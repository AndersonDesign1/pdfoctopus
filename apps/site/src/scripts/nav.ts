// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The menu on narrow screens: the button opens it below the bar, and Escape, a link, the
// button again or a wider window closes it. The page behind doesn't scroll while it's open.

const nav = document.getElementById("nav");
const button = nav?.querySelector<HTMLButtonElement>(".burger");
const menu = document.getElementById("menu");

if (nav && button && menu) {
  const wide = matchMedia("(min-width: 901px)");
  const set = (open: boolean, refocus = false) => {
    nav.classList.toggle("open", open);
    button.setAttribute("aria-expanded", String(open));
    button.setAttribute("aria-label", open ? "Close menu" : "Menu");
    document.documentElement.classList.toggle("locked", open);
    menu.inert = !open;
    // The open menu covers the page, so the page behind it can't take focus either.
    for (const el of document.querySelectorAll<HTMLElement>("body > :not(#nav, script)")) {
      el.inert = open;
    }
    if (!open && refocus) {
      button.focus();
    }
  };
  set(false);
  button.addEventListener("click", () => set(!nav.classList.contains("open")));
  menu.addEventListener("click", (e) => {
    if ((e.target as Element).closest("a")) {
      set(false);
    }
  });
  addEventListener("keydown", (e) => {
    if (e.key === "Escape" && nav.classList.contains("open")) {
      set(false, true);
    }
  });
  wide.addEventListener("change", () => {
    if (wide.matches) {
      set(false);
    }
  });
}
