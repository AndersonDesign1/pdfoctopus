// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The main page view: every page stacked in one scrolling column, but only the pages on
// screen (plus one either side) exist in the DOM and get rendered. Zooming keeps the point
// under the pointer (or the middle of the view) in place.

import type { PageSize, SearchHit } from "@pdfoctopus/core";
import type { ReactNode } from "react";
import {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import type { Anchor, Layout, Size, ZoomMode } from "./layout";
import {
  anchorAt,
  clampScale,
  computeLayout,
  currentPage,
  DEFAULT_LAYOUT,
  fitScale,
  renderScale,
  scrollForAnchor,
  visibleRange,
} from "./layout";
import { PageCanvas } from "./PageCanvas";
import type { PageRenderer } from "./renderer";

export interface Zoom {
  mode: ZoomMode;
  /** CSS pixels per PDF point; used when mode is "custom". */
  scale: number;
}

export interface ViewerHandle {
  scrollToPage(index: number): void;
  scrollToHit(hit: SearchHit): void;
  /** True when the pages are wider than the view (so arrow keys should scroll sideways). */
  canScrollHorizontally(): boolean;
  /**
   * The point of a page nearest the middle of the view, in points from the page's top-left
   * corner: where something new should appear so the user sees it. Null if it isn't laid out.
   */
  visibleCentre(index: number): { x: number; y: number } | null;
}

export interface ViewerProps {
  /** The scroller's id, for the "Skip to the document" link. */
  id?: string;
  pages: PageSize[];
  labels: (string | null)[];
  renderer: PageRenderer;
  /** Dark pages: light text on dark paper, pictures in their own colours. Display only. */
  dark?: boolean;
  zoom: Zoom;
  /** Pinch and Ctrl+wheel zoom: always reported as a custom scale. */
  onZoomChange(zoom: Zoom): void;
  /** The scale actually in use (fit modes depend on the window size). */
  onScaleChange(scale: number): void;
  onCurrentPageChange(index: number): void;
  hits: SearchHit[];
  currentHit: number;
  /** Drawn on top of each page shown, such as a signature being placed or a drawing layer. */
  renderPageOverlay?(index: number, scale: number): ReactNode;
  /** A page to keep loaded even when it's scrolled out of view (one with unsaved typing). */
  keepPage?: number;
  /** Called with the point clicked on a page, in points from its top-left corner. */
  onPageClick?(index: number, point: { x: number; y: number }): void;
}

/** Render resolution waits until zooming pauses, so a pinch doesn't queue dozens of renders. */
const SETTLE_MS = 150;

function useSettled<T>(value: T, delay: number): T {
  const [settled, setSettled] = useState(value);
  useEffect(() => {
    const timer = setTimeout(() => setSettled(value), delay);
    return () => clearTimeout(timer);
  }, [value, delay]);
  return settled;
}

function quadBox(quad: number[], scale: number) {
  const xs = [quad[0], quad[2], quad[4], quad[6]] as number[];
  const ys = [quad[1], quad[3], quad[5], quad[7]] as number[];
  const left = Math.min(...xs) * scale;
  const top = Math.min(...ys) * scale;
  return {
    left,
    top,
    width: Math.max(...xs) * scale - left,
    height: Math.max(...ys) * scale - top,
  };
}

// biome-ignore lint/suspicious/noReactForwardRef: works in every React version; its type is spelled out here
export const Viewer = forwardRef<ViewerHandle, ViewerProps>(function Viewer(
  {
    id,
    pages,
    labels,
    renderer,
    dark = false,
    zoom,
    onZoomChange,
    onScaleChange,
    onCurrentPageChange,
    hits,
    currentHit,
    renderPageOverlay,
    keepPage,
    onPageClick,
  },
  ref,
) {
  const scrollRef = useRef<HTMLElement>(null);
  const [viewport, setViewport] = useState<Size>({ width: 0, height: 0 });
  const [scroll, setScroll] = useState({ top: 0, left: 0 });
  // The scroll position as of the last scroll event. When zooming out, React shrinks the
  // column before our layout effect runs and the browser clamps scrollTop, so the effect
  // must anchor from this value, not from the (possibly clamped) live one.
  const lastScrollRef = useRef({ top: 0, left: 0 });

  // Track the viewport size. The scroller is also made focusable here, so keyboard users
  // can scroll it directly (arrow keys, Page Up/Down) after tabbing to it.
  useLayoutEffect(() => {
    const el = scrollRef.current;
    if (!el) {
      return;
    }
    el.tabIndex = 0;
    // Shown again after another tab was in front: browsers may forget how far it was scrolled.
    el.scrollTop = lastScrollRef.current.top;
    el.scrollLeft = lastScrollRef.current.left;
    const update = () => setViewport({ width: el.clientWidth, height: el.clientHeight });
    update();
    const observer = new ResizeObserver(update);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  // Fit modes use the largest width and height of any page, so every page fits and the
  // zoom doesn't jump while scrolling through pages of different sizes.
  const largestPage = useMemo(
    () =>
      pages.reduce<Size>(
        (big, p) => ({
          width: Math.max(big.width, p.width),
          height: Math.max(big.height, p.height),
        }),
        { width: 1, height: 1 },
      ),
    [pages],
  );

  const scale = useMemo(() => {
    if (viewport.width === 0 || zoom.mode === "custom") {
      return clampScale(zoom.scale);
    }
    return fitScale(zoom.mode, largestPage, viewport);
  }, [zoom, viewport, largestPage]);

  useEffect(() => onScaleChange(scale), [scale, onScaleChange]);

  const layout = useMemo(() => computeLayout(pages, scale), [pages, scale]);
  // Before the viewport is measured, fit modes can't be computed yet. The first real scale
  // is not a zoom by the user, so the view should stay at the top instead of re-anchoring.
  const measuredRef = useRef(false);
  const layoutRef = useRef<Layout>(layout);
  const anchorRef = useRef<Anchor | null>(null);

  /** Remember which point of which page is at (viewportX, viewportY) in the old layout. */
  const recordAnchor = useCallback((viewportX: number, viewportY: number) => {
    const el = scrollRef.current;
    if (!el) {
      return;
    }
    anchorRef.current = anchorAt(
      layoutRef.current,
      { top: el.scrollTop, left: el.scrollLeft },
      el.clientWidth,
      viewportX,
      viewportY,
    );
  }, []);

  // When the scale changes, scroll so the anchored point stays where it was on screen.
  useLayoutEffect(() => {
    const el = scrollRef.current;
    const previous = layoutRef.current;
    layoutRef.current = layout;
    const wasMeasured = measuredRef.current;
    measuredRef.current = viewport.width > 0;
    if (!el || previous.scale === layout.scale || layout.tops.length === 0) {
      return;
    }
    if (!wasMeasured) {
      anchorRef.current = null;
      return;
    }
    // Toolbar and fit-mode zooms anchor at the middle of the view. Use the last scroll
    // position seen, since the browser may already have clamped the live one.
    const a =
      anchorRef.current ??
      anchorAt(
        previous,
        lastScrollRef.current,
        el.clientWidth,
        el.clientWidth / 2,
        el.clientHeight / 2,
      );
    anchorRef.current = null;
    if (!a) {
      return;
    }
    const target = scrollForAnchor(layout, a, el.clientWidth);
    el.scrollTop = target.top;
    el.scrollLeft = target.left;
    lastScrollRef.current = { top: el.scrollTop, left: el.scrollLeft };
    setScroll(lastScrollRef.current);
  }, [layout, viewport.width]);

  // Follow scrolling (once per frame).
  useEffect(() => {
    const el = scrollRef.current;
    if (!el) {
      return;
    }
    let frame = 0;
    const onScroll = () => {
      lastScrollRef.current = { top: el.scrollTop, left: el.scrollLeft };
      if (frame) {
        return;
      }
      frame = requestAnimationFrame(() => {
        frame = 0;
        setScroll({ top: el.scrollTop, left: el.scrollLeft });
      });
    };
    el.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      el.removeEventListener("scroll", onScroll);
      cancelAnimationFrame(frame);
    };
  }, []);

  // The page the user last asked for with "go to page", and the scroll position that left
  // us at. It stays current until the user scrolls away. This matters at the end of the
  // document, where a short last page can't be scrolled to the top of the view.
  const requestedRef = useRef<{ page: number; top: number } | null>(null);

  // The current page, reported to the toolbar.
  useEffect(() => {
    if (layout.tops.length === 0 || viewport.height === 0) {
      return;
    }
    const requested = requestedRef.current;
    if (requested && Math.abs(scroll.top - requested.top) < 2) {
      onCurrentPageChange(requested.page);
      return;
    }
    requestedRef.current = null;
    onCurrentPageChange(currentPage(layout, scroll.top, viewport.height));
  }, [layout, scroll.top, viewport.height, onCurrentPageChange]);

  // Ctrl/Cmd + wheel (and trackpad pinch, which browsers report the same way) zooms at the pointer.
  const scaleRef = useRef(scale);
  scaleRef.current = scale;
  useEffect(() => {
    const el = scrollRef.current;
    if (!el) {
      return;
    }
    const onWheel = (event: WheelEvent) => {
      if (!event.ctrlKey && !event.metaKey) {
        return;
      }
      event.preventDefault();
      const delta = event.deltaMode === 1 ? event.deltaY * 16 : event.deltaY;
      const rect = el.getBoundingClientRect();
      recordAnchor(event.clientX - rect.left, event.clientY - rect.top);
      onZoomChange({
        mode: "custom",
        scale: clampScale(scaleRef.current * Math.exp(-delta * 0.002)),
      });
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, [onZoomChange, recordAnchor]);

  // Two-finger pinch on touch screens. Touch events (not pointer events) are used because
  // a non-passive touchmove can preventDefault, which stops the browser from turning the
  // two-finger gesture into a scroll and cancelling it.
  useEffect(() => {
    const el = scrollRef.current;
    if (!el) {
      return;
    }
    let start: { distance: number; scale: number } | null = null;
    const distance = (t: TouchList) => {
      const a = t[0];
      const b = t[1];
      return a && b ? Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY) : 0;
    };
    const onStart = (e: TouchEvent) => {
      if (e.touches.length === 2) {
        start = { distance: distance(e.touches), scale: scaleRef.current };
      }
    };
    const onMove = (e: TouchEvent) => {
      if (!start || e.touches.length !== 2 || start.distance === 0) {
        return;
      }
      e.preventDefault();
      const a = e.touches[0] as Touch;
      const b = e.touches[1] as Touch;
      const rect = el.getBoundingClientRect();
      recordAnchor((a.clientX + b.clientX) / 2 - rect.left, (a.clientY + b.clientY) / 2 - rect.top);
      onZoomChange({
        mode: "custom",
        scale: clampScale((start.scale * distance(e.touches)) / start.distance),
      });
    };
    const onEnd = (e: TouchEvent) => {
      if (e.touches.length < 2) {
        start = null;
      }
    };
    el.addEventListener("touchstart", onStart, { passive: true });
    el.addEventListener("touchmove", onMove, { passive: false });
    el.addEventListener("touchend", onEnd);
    el.addEventListener("touchcancel", onEnd);
    return () => {
      el.removeEventListener("touchstart", onStart);
      el.removeEventListener("touchmove", onMove);
      el.removeEventListener("touchend", onEnd);
      el.removeEventListener("touchcancel", onEnd);
    };
  }, [onZoomChange, recordAnchor]);

  useImperativeHandle(
    ref,
    () => ({
      canScrollHorizontally() {
        const el = scrollRef.current;
        return !!el && el.scrollWidth > el.clientWidth + 1;
      },
      visibleCentre(index: number) {
        const el = scrollRef.current;
        const l = layoutRef.current;
        const top = l.tops[index];
        const width = l.widths[index];
        const height = l.heights[index];
        if (!el || top === undefined || width === undefined || height === undefined) {
          return null;
        }
        const left = (Math.max(l.totalWidth, el.clientWidth) - width) / 2;
        const x = el.scrollLeft + el.clientWidth / 2 - left;
        const y = el.scrollTop + el.clientHeight / 2 - top;
        const clamp = (v: number, max: number) => Math.min(Math.max(0, v), max);
        return { x: clamp(x, width) / l.scale, y: clamp(y, height) / l.scale };
      },
      scrollToPage(index: number) {
        const el = scrollRef.current;
        const top = layoutRef.current.tops[index];
        if (!el || top === undefined) {
          return;
        }
        el.scrollTop = top - DEFAULT_LAYOUT.padding;
        // Read back the position: the browser clamps it near the end of the document.
        requestedRef.current = { page: index, top: el.scrollTop };
        lastScrollRef.current = { top: el.scrollTop, left: el.scrollLeft };
        setScroll({ top: el.scrollTop, left: el.scrollLeft });
      },
      scrollToHit(hit: SearchHit) {
        const el = scrollRef.current;
        const l = layoutRef.current;
        const top = l.tops[hit.page];
        const quad = hit.quads[0];
        if (!el || top === undefined || !quad) {
          return;
        }
        const box = quadBox(quad, l.scale);
        const y = top + box.top;
        // Only scroll if the hit isn't comfortably on screen already.
        if (y < el.scrollTop + 40 || y + box.height > el.scrollTop + el.clientHeight - 40) {
          el.scrollTop = y - el.clientHeight / 3;
        }
        const contentWidth = Math.max(l.totalWidth, el.clientWidth);
        const left = (contentWidth - (l.widths[hit.page] as number)) / 2 + box.left;
        if (left < el.scrollLeft || left + box.width > el.scrollLeft + el.clientWidth) {
          el.scrollLeft = left - el.clientWidth / 3;
        }
      },
    }),
    [],
  );

  const range = visibleRange(layout, scroll.top, viewport.height);
  const first = Math.max(0, range.first - 1);
  const last = Math.min(pages.length - 1, range.last + 1);

  const settledScale = useSettled(scale, SETTLE_MS);
  const dpr = typeof window === "undefined" ? 1 : window.devicePixelRatio || 1;

  // Cancel queued renders for pages that scrolled away, and for zoom levels that are no
  // longer current (repeated zooming would otherwise render every intermediate level).
  useEffect(() => {
    renderer.retain(
      "page",
      (i, s) =>
        i >= first - 1 &&
        i <= last + 1 &&
        s === renderScale(pages[i] as PageSize, settledScale, dpr),
    );
  }, [renderer, first, last, pages, settledScale, dpr]);

  const hitsByPage = useMemo(() => {
    const map = new Map<number, { hit: SearchHit; index: number }[]>();
    hits.forEach((hit, index) => {
      const list = map.get(hit.page) ?? [];
      list.push({ hit, index });
      map.set(hit.page, list);
    });
    return map;
  }, [hits]);

  const contentWidth = Math.max(layout.totalWidth, viewport.width);
  const pageViews = [];
  const shown: number[] = [];
  for (let i = first; i <= last; i++) {
    shown.push(i);
  }
  if (
    keepPage !== undefined &&
    keepPage >= 0 &&
    keepPage < pages.length &&
    !shown.includes(keepPage)
  ) {
    shown.push(keepPage);
  }
  for (const i of shown) {
    const width = layout.widths[i] as number;
    const height = layout.heights[i] as number;
    const page = pages[i] as PageSize;
    const label = `Page ${i + 1} of ${pages.length}${labels[i] ? ` (${labels[i]})` : ""}`;
    pageViews.push(
      // biome-ignore lint/a11y/useKeyWithClickEvents: clicking only moves a stamp being placed, which the keyboard can also move with the arrow keys
      // biome-ignore lint/a11y/noStaticElementInteractions: as above
      // biome-ignore lint/a11y/noNoninteractiveElementInteractions: only a shortcut or a pause for the pointer; the keyboard has its own way
      <div
        key={i}
        className={`pdfo-page${onPageClick ? " placing" : ""}${dark ? " dark" : ""}`}
        style={{ top: layout.tops[i], left: (contentWidth - width) / 2, width, height }}
        onClick={
          onPageClick
            ? (e) => {
                // A button on the page (such as "Try again") does its own thing.
                if ((e.target as HTMLElement).closest("button")) {
                  return;
                }
                const box = e.currentTarget.getBoundingClientRect();
                onPageClick(i, {
                  x: (e.clientX - box.left) / scale,
                  y: (e.clientY - box.top) / scale,
                });
              }
            : undefined
        }
      >
        <PageCanvas
          renderer={renderer}
          kind="page"
          dark={dark}
          index={i}
          width={width}
          height={height}
          renderScale={renderScale(page, settledScale, dpr)}
          label={label}
        />
        {hitsByPage.get(i)?.map(({ hit, index }) =>
          hit.quads.map((quad, q) => (
            <div
              // biome-ignore lint/suspicious/noArrayIndexKey: quads have no identity of their own
              key={`${index}-${q}`}
              className={index === currentHit ? "pdfo-hit current" : "pdfo-hit"}
              style={quadBox(quad, scale)}
            />
          )),
        )}
        {renderPageOverlay?.(i, scale)}
      </div>,
    );
  }

  // Pages that fit take the width there is. `viewport.width` is rounded, and on a scaled screen
  // it can be a fraction of a pixel too wide, which shows a scrollbar with nowhere to go.
  const columnWidth = layout.totalWidth > viewport.width + 1 ? contentWidth : "100%";

  return (
    <section ref={scrollRef} id={id} className="pdfo-scroller" aria-label="Document pages">
      <div className="pdfo-column" style={{ height: layout.totalHeight, width: columnWidth }}>
        {pageViews}
      </div>
    </section>
  );
});
