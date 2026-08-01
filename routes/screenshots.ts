/**
 * `/x/plugins/screen-share/screenshots`
 *
 * The app's backend. `POST` takes a captured frame as a base64 data URL and
 * writes it into the workspace; `GET` lists what has been stored so the app can
 * show it and the user can see the capture actually landed.
 *
 * The app reaches these through `window.vellum.fetch`, which proxies the call
 * through the host so the assistant's auth is attached — the app's sandboxed
 * origin cannot call `fetch` directly.
 */

import { readConfig } from "../src/config.js";
import { ensureScreenshotsDir, getScreenshotsDir } from "../src/paths.js";
import {
  decodeDataUrl,
  listScreenshots,
  pruneScreenshots,
  saveScreenshot,
} from "../src/screenshots.js";

/** Cap on `?limit=` so a stray value can't ask for the whole directory. */
const MAX_LIST_LIMIT = 100;
const DEFAULT_LIST_LIMIT = 10;

/** List stored screenshots, newest first. */
export async function GET(request: Request): Promise<Response> {
  const url = new URL(request.url);
  const requested = Number(url.searchParams.get("limit"));
  const limit = Number.isFinite(requested)
    ? Math.min(MAX_LIST_LIMIT, Math.max(1, Math.round(requested)))
    : DEFAULT_LIST_LIMIT;

  const screenshots = await listScreenshots(getScreenshotsDir(), limit);
  return Response.json({
    directory: getScreenshotsDir(),
    count: screenshots.length,
    screenshots,
  });
}

/**
 * Save a captured frame.
 *
 * Body: `{ dataUrl, label?, capturedAt? }` where `dataUrl` is a base64
 * `image/png` or `image/jpeg` data URL, `label` names the shared surface (it
 * becomes part of the filename), and `capturedAt` is an ISO timestamp for when
 * the shutter actually fired.
 */
export async function POST(request: Request): Promise<Response> {
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return Response.json({ error: "body must be JSON" }, { status: 400 });
  }

  const { dataUrl, label, capturedAt } = (body ?? {}) as {
    dataUrl?: unknown;
    label?: unknown;
    capturedAt?: unknown;
  };

  let image;
  try {
    image = decodeDataUrl(dataUrl);
  } catch (err) {
    const message = err instanceof Error ? err.message : "invalid image";
    // An oversized payload is the one case that is a limit rather than a
    // malformed request, so it gets 413.
    const status = message.includes("limit") ? 413 : 400;
    return Response.json({ error: message }, { status });
  }

  // Trust the client's shutter time when it parses, since the countdown ends
  // in the browser; fall back to arrival time.
  const stampedAt =
    typeof capturedAt === "string" && !Number.isNaN(Date.parse(capturedAt))
      ? new Date(capturedAt)
      : new Date();

  const dir = ensureScreenshotsDir();
  const saved = await saveScreenshot({
    dir,
    image,
    capturedAt: stampedAt,
    label: typeof label === "string" ? label : undefined,
  });

  const pruned = await pruneScreenshots(dir, readConfig().retainCount);

  return Response.json({ screenshot: saved, pruned }, { status: 201 });
}
