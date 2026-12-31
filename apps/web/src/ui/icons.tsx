// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The app's icons: one stroke style on a 24 × 24 grid, in the text colour, so they look the
// same on every device (text symbols and emoji didn't). Decorative: the button that holds an
// icon carries its name.

const PATHS = {
  sidebar: "M5 4h14a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2zM9 4v16",
  undo: "M9 14 4 9l5-5M4 9h10a6 6 0 0 1 0 12h-3",
  redo: "m15 14 5-5-5-5M20 9H10a6 6 0 0 0 0 12h3",
  prev: "m15 6-6 6 6 6",
  next: "m9 6 6 6-6 6",
  minus: "M6 12h12",
  plus: "M6 12h12M12 6v12",
  up: "m6 15 6-6 6 6",
  down: "m6 9 6 6 6-6",
  help: "M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM9.5 9.5a2.5 2.5 0 1 1 3.5 2.3c-.6.3-1 .9-1 1.6v.3M12 17h.01",
  info: "M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM12 11v5M12 8h.01",
  sun: "M12 16a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4",
  moon: "M20 14.5A8 8 0 0 1 9.5 4a8 8 0 1 0 10.5 10.5z",
  system: "M4 5h16v11H4zM9 20h6M12 16v4",
  rotateLeft: "M4 12a8 8 0 1 0 3-6.2M4 4v5h5",
  rotateRight: "M20 12a8 8 0 1 1-3-6.2M20 4v5h-5",
  select: "M5 3l14 7-6 2-2 6z",
  highlight: "m9 15 7-7 3 3-7 7H9zM4 21h8",
  underline: "M7 4v7a5 5 0 0 0 10 0V4M5 21h14",
  strikeout:
    "M4 12h16M16 6.5C15 5 13.6 4.5 12 4.5c-2.5 0-4.5 1.3-4.5 3.5M8 17.5c1 1.5 2.4 2 4 2 2.5 0 4.5-1.3 4.5-3.5",
  ink: "M4 20l4-1 11-11-3-3L5 16z",
  rectangle: "M5 5h14v14H5z",
  ellipse: "M12 19c4.4 0 8-3.1 8-7s-3.6-7-8-7-8 3.1-8 7 3.6 7 8 7z",
  line: "M5 19 19 5",
  arrow: "M5 19 19 5M10 5h9v9",
  note: "M5 5h14v10H9l-4 4z",
  text: "M5 6h14M12 6v13",
  whiteout: "M4 6h16v12H4zM8 10h8",
  redact: "M3 9h18v6H3z",
  editText: "M9 4h6M9 20h6M12 4v16",
  sign: "M3 15c3-6 5-9 6-9s-1 8 1 8 3-5 4-5 0 4 2 4 3-2 5-2M3 20h18",
  form: "M5 4h14v16H5zM8 9l2 2 4-4M8 15h8",
  pages: "M4 4h7v7H4zM13 4h7v7h-7zM4 13h7v7H4zM13 13h7v7h-7z",
  lock: "M5 11h14v10H5zM8 11V7a4 4 0 0 1 8 0v4",
  pin: "M9 4h6l-1 6 3 3v2H7v-2l3-3zM12 15v6",
  close: "M6 6l12 12M18 6 6 18",
  details: "M4 7h10M18 7h2M4 17h4M12 17h8M16 5v4M10 15v4",
  search: "M11 18a7 7 0 1 0 0-14 7 7 0 0 0 0 14zM20 20l-3.5-3.5",
  more: "M4 12a1 1 0 1 0 2 0 1 1 0 1 0-2 0M11 12a1 1 0 1 0 2 0 1 1 0 1 0-2 0M18 12a1 1 0 1 0 2 0 1 1 0 1 0-2 0",
  file: "M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8zM14 3v5h5",
  command:
    "M9 9V6a3 3 0 1 0-3 3h3zm0 0h6m-6 0v6m6-6V6a3 3 0 1 1 3 3h-3zm0 0v6m-6 0H6a3 3 0 1 0 3 3v-3zm6 0h3a3 3 0 1 1-3 3v-3zm0 0H9",
} as const;

export type IconName = keyof typeof PATHS;

export function Icon({ name, size = 20 }: { name: IconName; size?: number }) {
  return (
    <svg
      className="pdfo-icon"
      width={size}
      height={size}
      viewBox="0 0 24 24"
      aria-hidden="true"
      focusable="false"
    >
      <path d={PATHS[name]} />
    </svg>
  );
}

/** The octopus: the same drawing as the landing page's logo. */
export function Octopus({ size = 28 }: { size?: number }) {
  return (
    <svg
      className="pdfo-octopus"
      width={size}
      height={size}
      viewBox="0 0 40 40"
      aria-hidden="true"
      focusable="false"
    >
      <path
        fill="var(--accent)"
        d="M7 18.5a13 13 0 0 1 26 0V27C33 29.6 31.6 31.2 29.8 31.2C28.1 31.2 27.7 28.8 26.6 28.8C25.4 28.8 25 31.2 23.3 31.2C21.6 31.2 21.1 28.8 20 28.8C18.9 28.8 18.4 31.2 16.7 31.2C15 31.2 14.6 28.8 13.4 28.8C12.3 28.8 11.9 31.2 10.2 31.2C8.4 31.2 7 29.6 7 27z"
      />
      <g className="pdfo-octopus-eyes">
        <circle cx="15.3" cy="19" r="2.7" fill="var(--accent-fg)" />
        <circle cx="24.7" cy="19" r="2.7" fill="var(--accent-fg)" />
        <circle cx="15.8" cy="19.4" r="1.25" fill="var(--accent)" />
        <circle cx="25.2" cy="19.4" r="1.25" fill="var(--accent)" />
      </g>
    </svg>
  );
}
