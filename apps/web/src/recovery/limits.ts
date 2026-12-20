// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The recovery store's limits, apart from the store so the app can name them without loading
// it: the store is loaded on first use, not with the app.

/**
 * How many documents keep a snapshot. The oldest is dropped beyond this, so the store can't
 * grow without end.
 */
export const MAX_DOCUMENTS = 5;

/**
 * The largest snapshot kept: 256 MiB. A bigger document isn't snapshotted at all (writing that
 * much after every edit would slow the device more than it helps), and the app says so.
 */
export const MAX_SNAPSHOT_BYTES = 256 * 1024 * 1024;
