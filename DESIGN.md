<!-- SPDX-License-Identifier: AGPL-3.0-or-later -->

# Design rules

Rules for how PDFoctopus looks, reads and moves. They come from Anderson's own corrections during
the December 2026 app redesign, each with the reason behind it. They cover the landing page and
the app, which ships to both the web and the desktop app.

## Copy

- **Keep text short: two sentences at most per section.** People skim. A section that needs more
  than two sentences is usually two sections, or has words to cut.

## Privacy message

- **Tell people their files stay on their device once, in the first-run tour, and nowhere else in
  the app.** The landing page already makes that promise. Repeating it as a badge or a line under
  every screen adds noise, and someone who has installed the app has already heard it. The tour
  is the one place in the app for it, as its first step.

## Interaction

- **Hover effects only run on devices that hover: wrap them in `@media (hover: hover)`.** On a
  touch screen a hover style sticks after a tap, so a card stays lifted or a button stays
  tinted.

## Look

- **The app looks like the landing page: the same white background, soft greys, Inter and
  Outfit.** People arrive from the landing page, so a different look feels like a different
  product.
- **Dark mode uses the landing page's dark band colours, with depth from lighter surfaces, not
  borders.** Blue-grey panels with outlines looked heavy next to the light theme.
- **The one edge is the faint dashed line round the start screen's drop area.** On a plain
  page it shows where a file goes.

## Layout

- **Keep it simple: the editor's top bar holds the file, Find an action, a few icons and Save.**
  File actions live under More, and page, zoom and find in a small bar above the pages; on a
  phone the icons fold into More too, so nothing is lost and nothing crowds.
- **Every control says what it does when you rest on it or Tab to it.** A short tip with its
  shortcut answers "what's this?" without a manual, and stuck people get a "Need a hand?" card.
