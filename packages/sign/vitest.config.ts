// SPDX-License-Identifier: AGPL-3.0-or-later

import { defineConfig } from "vitest/config";

// The first signing or MuPDF call in a file is slow, and slower still while every package's
// tests run at once (`bun run check`): the default 5 seconds isn't enough on a busy PC.
export default defineConfig({ test: { testTimeout: 30_000 } });
