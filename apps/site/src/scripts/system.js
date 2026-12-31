// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Marks the page with the visitor's system, so the download page can offer its file first.
// It goes in the page's head as it is, so the right button is there from the first paint.
// Nothing is sent anywhere, and without a match the page stays as it was built.
(() => {
  const ua = navigator.userAgent;
  // A phone or tablet showing "desktop sites" also claims to be Linux on x86_64.
  const linux = /Linux x86_64/.test(ua) && !/Android/.test(ua) && !navigator.maxTouchPoints;
  const os = /Windows NT 1\d/.test(ua) ? "windows" : linux ? "linux" : "";
  if (os) {
    document.documentElement.dataset.os = os;
  }
})();
