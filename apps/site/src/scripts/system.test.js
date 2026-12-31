// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Which system the download page offers first, for the browsers people really use.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const script = readFileSync(new URL("./system.js", import.meta.url), "utf8");

/** Runs the script as the page does and returns the system it marked, if any. */
function marked(userAgent, maxTouchPoints = 0) {
  const document = { documentElement: { dataset: {} } };
  new Function("navigator", "document", script)({ userAgent, maxTouchPoints }, document);
  return document.documentElement.dataset.os;
}

const chrome = "AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36";

test("offers Windows its installer, with or without a touch screen", () => {
  const ua = `Mozilla/5.0 (Windows NT 10.0; Win64; x64) ${chrome}`;
  assert.equal(marked(ua), "windows");
  assert.equal(marked(ua, 10), "windows");
});

test("offers desktop Linux the AppImage", () => {
  assert.equal(marked(`Mozilla/5.0 (X11; Linux x86_64) ${chrome}`), "linux");
  const firefox = "Mozilla/5.0 (X11; Ubuntu; Linux x86_64; rv:146.0) Gecko/20100101 Firefox/146.0";
  assert.equal(marked(firefox), "linux");
});

test("leaves every other system with the web app", () => {
  const others = [
    [`Mozilla/5.0 (Linux; Android 10; K) ${chrome}`, 5],
    // Chrome on Android with "Desktop site" on.
    [`Mozilla/5.0 (X11; Linux x86_64) ${chrome}`, 5],
    ["Mozilla/5.0 (X11; Linux aarch64; rv:146.0) Gecko/20100101 Firefox/146.0"],
    [`Mozilla/5.0 (X11; CrOS x86_64 14541.0.0) ${chrome}`],
    [`Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) ${chrome}`],
    ["Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15", 5],
    [`Mozilla/5.0 (Windows NT 6.1; Win64; x64) ${chrome}`],
  ];
  for (const [ua, touch] of others) {
    assert.equal(marked(ua, touch), undefined, ua);
  }
});
