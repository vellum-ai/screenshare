/**
 * Calls into this plugin's own routes, through the host's authenticated bridge.
 *
 * Paths are written as they are served — `/x/plugins/screenshare/…`; the bridge
 * prepends the `/v1` API prefix. The global `fetch` is not an option: the app's
 * origin is sandboxed and carries neither the gateway URL nor auth.
 */

import { bridge } from "./vellum.js";

export interface Settings {
  countdownSeconds: number;
  maxWidth: number;
}

export interface StoredScreenshot {
  filename: string;
  path: string;
  sizeBytes: number;
  capturedAt: string;
}

/** Where this plugin's routes are served. */
const ROUTE_BASE = "/x/plugins/screenshare";

export const FALLBACK_SETTINGS: Settings = {
  countdownSeconds: 3,
  maxWidth: 1920,
};

function requireBridge() {
  const vellum = bridge();
  if (!vellum) {
    throw new Error(
      "The Vellum bridge is unavailable — this app has to run inside the workspace panel.",
    );
  }
  return vellum;
}

/**
 * Read a JSON body, turning a non-2xx into a thrown error that says what was
 * being attempted — the status alone does not tell the user which call failed.
 */
async function readJson(
  response: {
    ok: boolean;
    status: number;
    json(): Promise<unknown>;
    text(): Promise<string>;
  },
  attempting: string,
): Promise<unknown> {
  if (response.ok) {
    return response.json();
  }

  let detail = "";
  try {
    const body = (await response.json()) as { error?: unknown };
    if (typeof body?.error === "string") {
      detail = `: ${body.error}`;
    }
  } catch {
    // Non-JSON error body; the status alone will have to do.
  }

  throw new Error(`Could not ${attempting} (HTTP ${response.status}${detail})`);
}

/**
 * Fetch the countdown length and downscale cap from `config.json`.
 *
 * Throws when the plugin's routes cannot be reached at all — that is a broken
 * install, not a hiccup. Swallowing it is what previously let the app run on
 * fallback values and then fail at the save with an unexplained 404. A route that
 * answers but returns something unexpected still degrades to the defaults.
 */
export async function fetchSettings(): Promise<Settings> {
  const body = (await readJson(
    await requireBridge().fetch(`${ROUTE_BASE}/settings`),
    "read settings",
  )) as Partial<Settings>;
  return {
    countdownSeconds:
      typeof body.countdownSeconds === "number"
        ? body.countdownSeconds
        : FALLBACK_SETTINGS.countdownSeconds,
    maxWidth:
      typeof body.maxWidth === "number"
        ? body.maxWidth
        : FALLBACK_SETTINGS.maxWidth,
  };
}

/** Write a captured frame into the workspace. */
export async function saveScreenshot(payload: {
  dataUrl: string;
  label?: string;
  capturedAt: string;
}): Promise<StoredScreenshot> {
  const body = (await readJson(
    await requireBridge().fetch(`${ROUTE_BASE}/screenshots`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(payload),
    }),
    "save the screenshot",
  )) as { screenshot?: StoredScreenshot };

  if (!body.screenshot) {
    throw new Error("the save route returned no screenshot record");
  }
  return body.screenshot;
}

/** List stored screenshots, newest first. */
export async function listScreenshots(limit = 5): Promise<StoredScreenshot[]> {
  const body = (await readJson(
    await requireBridge().fetch(`${ROUTE_BASE}/screenshots?limit=${limit}`),
    "list screenshots",
  )) as { screenshots?: StoredScreenshot[] };
  return Array.isArray(body.screenshots) ? body.screenshots : [];
}
