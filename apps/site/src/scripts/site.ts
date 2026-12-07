// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The landing page's behaviour. Everything is drawn at build time; this only moves it.

const calm = matchMedia("(prefers-reduced-motion: reduce)").matches;
const fine = matchMedia("(pointer: fine)").matches;
const byId = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;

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
    if (!b) return;
    if (!anim) thumb.style.transition = "none";
    thumb.style.width = `${b.offsetWidth}px`;
    thumb.style.height = `${b.offsetHeight}px`;
    thumb.style.transform = `translate(${b.offsetLeft}px,${b.offsetTop}px)`;
    if (!anim) {
      thumb.getBoundingClientRect();
      thumb.style.transition = "";
    }
  };
  const select = (i: number, anim = true, focus = false) => {
    if (i === cur) return;
    cur = i;
    buttons.forEach((b, j) => {
      b.setAttribute("aria-pressed", String(j === i));
      b.tabIndex = j === i ? 0 : -1;
    });
    place(anim);
    const b = buttons[i];
    if (!b) return;
    if (focus) b.focus({ preventScroll: true });
    if (track.scrollWidth > track.clientWidth + 1) {
      const left = b.offsetLeft - (track.clientWidth - b.offsetWidth) / 2;
      track.scrollTo({ left: Math.max(0, left), behavior: anim && !calm ? "smooth" : "auto" });
    }
    on(i, anim);
  };
  track.addEventListener("click", (e) => {
    const b = (e.target as Element).closest<HTMLElement>("[data-i]");
    if (b) select(Number(b.dataset.i));
  });
  track.addEventListener("keydown", (e) => {
    const d = (
      { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 } as Record<string, number>
    )[e.key];
    if (!d) return;
    e.preventDefault();
    select((cur + d + buttons.length) % buttons.length, true, true);
  });
  new ResizeObserver(() => place(false)).observe(track);
  document.fonts?.ready.then(() => place(false));
  select(0, false);
  return select;
}

/**
 * The octopus's eyes: on their own they glance left, back, right and back; when the pointer
 * moves they follow it, then drift back to glancing. Only while it's on screen.
 */
function watch(svg: SVGSVGElement): void {
  const pupils = [...svg.querySelectorAll<SVGCircleElement>(".pu")];
  if (!pupils.length || calm) return;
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
    if (!seen) return;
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

/** Add a class once an element scrolls into view. */
function once(el: HTMLElement, threshold: number, then: () => void): void {
  const io = new IntersectionObserver(
    (entries) => {
      if (!entries[0]?.isIntersecting) return;
      io.disconnect();
      then();
    },
    { threshold },
  );
  io.observe(el);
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
      if (j === i) img.removeAttribute("aria-hidden");
      else img.setAttribute("aria-hidden", "true");
    });
    swap(byId("fn"), names[i]?.innerHTML ?? "", anim);
    swap(byId("card"), cards[i]?.innerHTML ?? "", anim);
  });
  if (!calm) {
    const why = new Set<string>();
    const hold = (k: string, on: boolean) => {
      if (on) why.add(k);
      else why.delete(k);
      tabs.classList.toggle("paused", why.size > 0);
    };
    tabs.classList.add("auto");
    win.classList.add("auto");
    tabs.addEventListener("animationend", (e) => {
      if (e.animationName === "fill") select((cur + 1) % shots.length, true);
    });
    for (const el of [tabs, win]) {
      el.addEventListener("pointerenter", (e) => {
        if (e.pointerType === "mouse") hold("hover", true);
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

// Every octopus that's alive glances around and watches the pointer.
for (const svg of document.querySelectorAll<SVGSVGElement>("svg[data-alive]")) watch(svg);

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
    for (const t of tips) t.classList.remove("open");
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
  addEventListener("keydown", (e) => {
    if (e.key === "Escape") shut();
  });
}

// Questions: one tap opens or closes an answer.
byId("acc").addEventListener("click", (e) => {
  const b = (e.target as Element).closest<HTMLElement>("button[aria-controls]");
  const qa = b?.closest(".qa");
  if (!b || !qa) return;
  const open = !qa.classList.contains("open");
  qa.classList.toggle("open", open);
  b.setAttribute("aria-expanded", String(open));
});

// The closing card's words arrive once; the footer name settles back to lie down once.
if (!calm) {
  const cta = byId("ctac");
  cta.classList.add("rv");
  once(cta, 0.3, () => cta.classList.add("seen"));
  const name = byId("bigw");
  name.classList.add("pre");
  once(name, 0.4, () => {
    name.getBoundingClientRect();
    name.classList.add("up");
    requestAnimationFrame(() => name.classList.remove("pre"));
  });
}
