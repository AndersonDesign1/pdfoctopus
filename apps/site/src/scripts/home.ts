// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The home page's behaviour. Everything is drawn at build time; this only moves it.

import { byId, calm, once } from "./util";

/** Swap an element's content: out in 110ms, in over 200ms; a second swap cancels the first. */
const timers = new WeakMap<HTMLElement, number>();
function swap(el: HTMLElement, html: string, anim: boolean): void {
  clearTimeout(timers.get(el));
  if (!anim || calm) {
    el.innerHTML = html;
    el.classList.remove("fading");
    return;
  }
  el.classList.add("swap", "fading");
  timers.set(
    el,
    window.setTimeout(() => {
      el.innerHTML = html;
      el.classList.remove("fading");
    }, 110),
  );
}

/**
 * A set of buttons with one selected and a thumb that slides to it; arrow keys move it too.
 * Only the row itself scrolls sideways (when it overflows): the page never moves.
 */
function group(
  track: HTMLElement,
  thumb: HTMLElement,
  on: (i: number, anim: boolean) => void,
): (i: number, anim?: boolean) => void {
  const buttons = [...track.querySelectorAll<HTMLElement>("[data-i]")];
  let cur = -1;
  const place = (anim: boolean) => {
    const b = buttons[cur];
    if (!b) {
      return;
    }
    if (!anim) {
      thumb.style.transition = "none";
    }
    thumb.style.width = `${b.offsetWidth}px`;
    thumb.style.height = `${b.offsetHeight}px`;
    thumb.style.transform = `translate(${b.offsetLeft}px,${b.offsetTop}px)`;
    if (!anim) {
      thumb.getBoundingClientRect();
      thumb.style.transition = "";
    }
  };
  const select = (i: number, anim = true, focus = false) => {
    if (i === cur) {
      return;
    }
    cur = i;
    buttons.forEach((b, j) => {
      b.setAttribute("aria-pressed", String(j === i));
      b.tabIndex = j === i ? 0 : -1;
    });
    place(anim);
    const b = buttons[i];
    if (!b) {
      return;
    }
    if (focus) {
      b.focus({ preventScroll: true });
    }
    if (track.scrollWidth > track.clientWidth + 1) {
      const left = b.offsetLeft - (track.clientWidth - b.offsetWidth) / 2;
      track.scrollTo({ left: Math.max(0, left), behavior: anim && !calm ? "smooth" : "auto" });
    }
    on(i, anim);
  };
  track.addEventListener("click", (e) => {
    const b = (e.target as Element).closest<HTMLElement>("[data-i]");
    if (b) {
      select(Number(b.dataset.i));
    }
  });
  track.addEventListener("keydown", (e) => {
    const d = (
      { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 } as Record<string, number>
    )[e.key];
    if (!d) {
      return;
    }
    e.preventDefault();
    select((cur + d + buttons.length) % buttons.length, true, true);
  });
  new ResizeObserver(() => place(false)).observe(track);
  document.fonts?.ready.then(() => place(false));
  select(0, false);
  return select;
}

// The tour: tabs switch the window's screen and the steps card, on their own every 5s. It
// pauses while you point at it or read it, or while it's off screen; off under reduced motion.
{
  const tabs = byId("tabs");
  const win = byId("win");
  const shots = [...byId("shot").querySelectorAll("img")];
  const cards = [...document.querySelectorAll<HTMLTemplateElement>("template[data-card]")];
  const names = [...document.querySelectorAll<HTMLTemplateElement>("template[data-file]")];
  let cur = 0;
  const select = group(tabs, tabs.querySelector(".thumb") as HTMLElement, (i, anim) => {
    cur = i;
    shots.forEach((img, j) => {
      img.classList.toggle("off", j !== i);
      if (j === i) {
        img.removeAttribute("aria-hidden");
      } else {
        img.setAttribute("aria-hidden", "true");
      }
    });
    swap(byId("fn"), names[i]?.innerHTML ?? "", anim);
    swap(byId("card"), cards[i]?.innerHTML ?? "", anim);
  });

  // On phones the steps card sits below the screen, in the page's flow. Each use case has a
  // different number of steps, so the card keeps the height of the longest one; otherwise the
  // page below it would jump every time the tour moves on by itself.
  const card = byId("card");
  // When someone picks a tab, screen readers read out the new steps.
  for (const type of ["pointerdown", "keydown"]) {
    tabs.addEventListener(type, () => card.setAttribute("aria-live", "polite"), { capture: true });
  }
  const reserve = () => {
    card.style.minHeight = "";
    if (getComputedStyle(card).position !== "static") {
      return;
    }
    const probe = card.cloneNode(false) as HTMLElement;
    probe.removeAttribute("id");
    probe.removeAttribute("aria-live");
    probe.setAttribute("aria-hidden", "true");
    probe.style.cssText = `position:absolute;visibility:hidden;pointer-events:none;width:${card.offsetWidth}px`;
    card.after(probe);
    let tallest = 0;
    for (const t of cards) {
      probe.innerHTML = t.innerHTML;
      tallest = Math.max(tallest, probe.offsetHeight);
    }
    probe.remove();
    card.style.minHeight = `${tallest}px`;
  };
  reserve();
  new ResizeObserver(reserve).observe(win);
  document.fonts?.ready.then(reserve);
  if (!calm) {
    const why = new Set<string>();
    const hold = (k: string, on: boolean) => {
      if (on) {
        why.add(k);
      } else {
        why.delete(k);
      }
      tabs.classList.toggle("paused", why.size > 0);
    };
    tabs.classList.add("auto");
    win.classList.add("auto");
    tabs.addEventListener("animationend", (e) => {
      if (e.animationName !== "fill") {
        return;
      }
      // Moving on by itself: screen readers aren't told, or they'd hear a new card every 5s.
      byId("card").setAttribute("aria-live", "off");
      select((cur + 1) % shots.length, true);
    });
    for (const el of [tabs, win]) {
      el.addEventListener("pointerenter", (e) => {
        if (e.pointerType === "mouse") {
          hold("hover", true);
        }
      });
      el.addEventListener("pointerleave", () => hold("hover", false));
    }
    tabs.addEventListener("focusin", () => hold("focus", true));
    tabs.addEventListener("focusout", () => hold("focus", false));
    document.addEventListener("visibilitychange", () => hold("hidden", document.hidden));
    new IntersectionObserver((entries) => hold("away", !entries[0]?.isIntersecting), {
      threshold: 0.15,
    }).observe(win);
  }
}

// The platform pills: measure them so the sliding highlight fits each label.
{
  const pills = document.querySelector<HTMLElement>(".pls");
  if (pills) {
    const fit = () => {
      const ps = [...pills.querySelectorAll<HTMLElement>(".pi")];
      const origin = ps[0]?.offsetLeft ?? 0;
      ps.forEach((p, i) => {
        pills.style.setProperty(`--w${i}`, `${p.offsetWidth}px`);
        pills.style.setProperty(`--x${i}`, `${p.offsetLeft - origin}px`);
      });
    };
    // biome-ignore lint/suspicious/noFocusedTests: fit() sizes the pills; it isn't a test
    fit();
    new ResizeObserver(fit).observe(pills);
    document.fonts?.ready.then(fit);
  }
}

// Tooltips: hover and focus show them, a tap toggles them on touch screens, and Escape or a
// tap elsewhere closes them.
{
  const tips = [...document.querySelectorAll<HTMLElement>(".tipw")];
  const shut = () => {
    for (const t of tips) {
      t.classList.remove("open");
    }
  };
  for (const w of tips) {
    w.querySelector(".q")?.addEventListener("click", (e) => {
      e.stopPropagation();
      const open = !w.classList.contains("open");
      shut();
      w.classList.toggle("open", open);
    });
  }
  document.addEventListener("click", shut);
  // Escape hides a tip even while its button has focus or the pointer is on it, until focus
  // or the pointer leaves.
  for (const w of tips) {
    const reset = () => w.classList.remove("shut");
    w.addEventListener("pointerleave", reset);
    w.addEventListener("focusout", reset);
  }
  addEventListener("keydown", (e) => {
    if (e.key !== "Escape") {
      return;
    }
    for (const t of tips) {
      if (t.matches(".open, :hover, :focus-within")) {
        t.classList.add("shut");
      }
    }
    shut();
  });
}

// Questions: one tap opens or closes an answer.
byId("acc").addEventListener("click", (e) => {
  const b = (e.target as Element).closest<HTMLElement>("button[aria-controls]");
  const qa = b?.closest(".qa");
  if (!b || !qa) {
    return;
  }
  const open = !qa.classList.contains("open");
  qa.classList.toggle("open", open);
  b.setAttribute("aria-expanded", String(open));
});

// The closing card's words arrive once.
if (!calm) {
  const cta = byId("ctac");
  cta.classList.add("rv");
  once(cta, 0.3, () => cta.classList.add("seen"));
}
