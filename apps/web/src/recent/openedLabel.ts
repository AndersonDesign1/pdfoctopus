// SPDX-License-Identifier: AGPL-3.0-or-later

/** Local midnight at the start of the day `time` is in. */
function dayOf(time: number): number {
  return new Date(time).setHours(0, 0, 0, 0);
}

/** When a file was opened, as short as it can be said: "Today, 14:05", "Yesterday", "3 Dec". */
export function openedLabel(opened: number, now: number, locale?: string): string {
  // Rounded: a day is an hour longer or shorter when the clocks change.
  const daysAgo = Math.round((dayOf(now) - dayOf(opened)) / 86_400_000);
  const date = new Date(opened);
  if (daysAgo <= 0) {
    return `Today, ${date.toLocaleTimeString(locale, { timeStyle: "short" })}`;
  }
  if (daysAgo === 1) {
    return "Yesterday";
  }
  const sameYear = date.getFullYear() === new Date(now).getFullYear();
  return date.toLocaleDateString(locale, {
    day: "numeric",
    month: "short",
    year: sameYear ? undefined : "numeric",
  });
}
