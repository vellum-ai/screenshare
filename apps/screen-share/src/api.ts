/**
 * Calls into this plugin's own routes, through the host's authenticated bridge.
 *
 * Paths are written as they are served — `/x/plugins/screen-share/…`; the bridge
 * prepends the `/v1` API prefix. The global `fetch` is not an option: the app's
 * origin is sandboxed and carries neither the gateway URL nor auth.
 */

import { bridge } from "./vellum.js";

export interface Settings {
  countdownSeconds: number;
  maxWidth: number;
  /**
   * URL of the capture page to open in a window, when the plugin's local
   * capture server is running. Null when it is disabled or unreachable.
   */
  captureUrl: string | null;
}

export interface StoredScreenshot {
  filename: string;
  path: string;
  sizeBytes: number;
  capturedAt: string;
}

const ROUTE_BASE = "/x/plugins/screen-share";

export const FALLBACK_SETTINGS: Settings = {
  countdownSeconds: 5,
  maxWidth: 1920,
  captureUrl: null,
};

/** Read a JSON body, turning a non-2xx into a thrown error with the route's message. */
async function readJson(response: {
  ok: boolean;
  status: number;
  json(): Promise<unknown>;
  text(): Promise<string>;
}): Promise<unknown> {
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
  throw new Error(`HTTP ${response.status}${detail}`);
}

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
 * Fetch the countdown length and downscale cap from `config.json`. Falls back to
 * the shipped defaults, since a settings hiccup should not block capture.
 */
export async function fetchSettings(): Promise<Settings> {
  try {
    const body = (await readJson(
      await requireBridge().fetch(`${ROUTE_BASE}/settings`),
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
      captureUrl:
        typeof body.captureUrl === "string" && body.captureUrl.length > 0
          ? body.captureUrl
          : null,
    };
  } catch {
    return { ...FALLBACK_SETTINGS };
  }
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
  )) as { screenshots?: StoredScreenshot[] };
  return Array.isArray(body.screenshots) ? body.screenshots : [];
}
