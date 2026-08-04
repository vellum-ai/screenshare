/**
 * Calls into this plugin's own routes, through the host's authenticated bridge.
 *
 * Paths are written as they are served — `/x/plugins/<name>/…`; the bridge
 * prepends the `/v1` API prefix. The global `fetch` is not an option: the app's
 * origin is sandboxed and carries neither the gateway URL nor auth.
 *
 * ## Why `<name>` is discovered rather than hardcoded
 *
 * The route namespace is the plugin's *installed directory name*, which need not
 * match its manifest name. A direct GitHub install names the directory after the
 * locator — the repo name — so this repo installs as `screenshare` even though
 * the manifest says `screen-share`, and every route call to the manifest name
 * 404s. The app cannot read its own installed name (it has no URL of its own, and
 * the bridge does not expose the app id), so it probes the names this plugin can
 * plausibly be installed under and remembers whichever answers.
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

/**
 * Namespaces to try, most likely first: the repo name (what a direct install
 * derives by default), then the manifest name. An install given an explicit
 * `--name` outside this list cannot be found, and the error says so.
 */
const NAMESPACE_CANDIDATES = ["screenshare", "screen-share"] as const;

export const FALLBACK_SETTINGS: Settings = {
  countdownSeconds: 3,
  maxWidth: 1920,
};

/** Cached once the probe finds a namespace that answers. */
let resolvedBase: string | null = null;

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
 * Find the namespace this plugin's routes are served under, by asking each
 * candidate for its settings until one answers.
 *
 * Cached after the first success, so this costs one extra request on load at
 * worst. Throws with what it tried when none answer, rather than letting the
 * first real call fail later with a bare 404.
 */
async function routeBase(): Promise<string> {
  if (resolvedBase) {
    return resolvedBase;
  }

  const attempts: string[] = [];
  for (const name of NAMESPACE_CANDIDATES) {
    const base = `/x/plugins/${name}`;
    try {
      const response = await requireBridge().fetch(`${base}/settings`);
      if (response.ok) {
        resolvedBase = base;
        return base;
      }
      attempts.push(`${name} → HTTP ${response.status}`);
    } catch (err) {
      attempts.push(
        `${name} → ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  throw new Error(
    `Could not reach this plugin's routes (tried ${attempts.join(", ")}). ` +
      "Routes are served at /x/plugins/<name>/, where <name> is the directory the " +
      "plugin is installed under. If it was installed with a custom --name, add " +
      "that name to NAMESPACE_CANDIDATES in the app's api.ts.",
  );
}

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

/**
 * Fetch the countdown length and downscale cap from `config.json`.
 *
 * Throws when the plugin's routes cannot be reached at all — that is a broken
 * install, not a hiccup. Swallowing it is what previously let the app run on
 * fallback values and then fail at the save with an unexplained 404. A route that
 * answers but returns something unexpected still degrades to the defaults.
 */
export async function fetchSettings(): Promise<Settings> {
  const base = await routeBase();
  const body = (await readJson(
    await requireBridge().fetch(`${base}/settings`),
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
  const base = await routeBase();
  const body = (await readJson(
    await requireBridge().fetch(`${base}/screenshots`, {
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
  const base = await routeBase();
  const body = (await readJson(
    await requireBridge().fetch(`${base}/screenshots?limit=${limit}`),
  )) as { screenshots?: StoredScreenshot[] };
  return Array.isArray(body.screenshots) ? body.screenshots : [];
}
