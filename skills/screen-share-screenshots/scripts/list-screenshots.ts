#!/usr/bin/env bun
/**
 * List saved screenshots, newest first, one per line:
 *
 *     2026-08-01 16:15:00   412 KB   /…/data/screenshots/screenshot-20260801-161500-screen-1.png
 *
 * The absolute path is the last column so it is easy to copy straight into
 * `file_read`. Takes an optional count (default 10).
 *
 * Runs as a standalone `bun` process rather than inside the daemon, so it cannot
 * import `@vellumai/plugin-api` — the plugin-api resolves through a boot-time
 * shim that only exists in the assistant. The store directory is therefore
 * derived from this script's own location, and the listing logic is imported
 * from the plugin's `src/screenshots.ts`, which is kept free of host imports for
 * exactly this reason. No duplicated ordering rules.
 */

import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { listScreenshots } from "../../../src/screenshots.js";

/** `<plugin>/skills/screen-share-screenshots/scripts` → `<plugin>/data/screenshots`. */
const SCREENSHOTS_DIR = join(
  dirname(fileURLToPath(import.meta.url)),
  "..",
  "..",
  "..",
  "data",
  "screenshots",
);

const DEFAULT_COUNT = 10;

function parseCount(raw: string | undefined): number {
  const n = Number(raw);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : DEFAULT_COUNT;
}

function formatSize(bytes: number): string {
  return bytes >= 1024 * 1024
    ? `${(bytes / 1024 / 1024).toFixed(1)} MB`
    : `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

/** `2026-08-01 16:15:00` in local time, to match the filename's stamp. */
function formatCapturedAt(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) {
    return "unknown".padEnd(19);
  }
  const pad = (n: number) => String(n).padStart(2, "0");
  return (
    `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}` +
    ` ${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`
  );
}

const screenshots = await listScreenshots(
  SCREENSHOTS_DIR,
  parseCount(process.argv[2]),
);

if (screenshots.length === 0) {
  console.log(
    "No screenshots have been captured yet.\n" +
      "The user needs to open the Screen Share app, click Share screen to pick a " +
      "screen or window, then Take screenshot.",
  );
  process.exit(0);
}

for (const entry of screenshots) {
  const size = formatSize(entry.sizeBytes).padStart(8);
  console.log(`${formatCapturedAt(entry.capturedAt)}  ${size}  ${entry.path}`);
}
