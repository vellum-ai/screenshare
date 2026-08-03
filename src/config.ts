/**
 * Plugin configuration: the user-editable knobs in `config.json`.
 *
 * `config.json` is a preserved entry at the plugin root, so the defaults
 * shipped in this repo can be edited in place and survive upgrades. The `init`
 * hook receives the parsed contents as `InitContext.config`; routes and tools
 * get no such context, so they read the file through {@link readConfig}.
 *
 * Every field is optional and every reader is fail-open: a missing, malformed,
 * or out-of-range value falls back to {@link DEFAULT_CONFIG} rather than
 * breaking capture.
 */

import { readFileSync } from "node:fs";
import { join } from "node:path";

import { getPluginDir } from "./paths.js";

export interface ScreenShareConfig {
  /** Seconds to count down before grabbing the frame. */
  countdownSeconds: number;
  /** Longest edge, in pixels, a saved screenshot is scaled down to. */
  maxWidth: number;
  /** How many screenshots to keep; the oldest beyond this are pruned. */
  retainCount: number;
  /**
   * Run the local capture server, which is what makes capture possible at all
   * today. Off by default: it only works when the browser and the daemon are on
   * the same machine, and it opens a loopback listening socket. See
   * `src/capture-server.ts`.
   */
  localCaptureServer: boolean;
}

export const DEFAULT_CONFIG: ScreenShareConfig = {
  countdownSeconds: 5,
  maxWidth: 1920,
  retainCount: 200,
  localCaptureServer: false,
};

/** Clamp a value into a range, falling back when it isn't a finite number. */
function clampInt(
  raw: unknown,
  fallback: number,
  min: number,
  max: number,
): number {
  const n = typeof raw === "number" ? raw : Number(raw);
  if (!Number.isFinite(n)) {
    return fallback;
  }
  return Math.min(max, Math.max(min, Math.round(n)));
}

/**
 * Normalize an untrusted config value (a parsed `config.json`, or the
 * `InitContext.config` the host hands the `init` hook) into a complete
 * {@link ScreenShareConfig}.
 */
export function coerceConfig(raw: unknown): ScreenShareConfig {
  const obj = (raw ?? {}) as Record<string, unknown>;
  return {
    // A 0s countdown is allowed — it means "capture immediately".
    countdownSeconds: clampInt(
      obj.countdownSeconds,
      DEFAULT_CONFIG.countdownSeconds,
      0,
      60,
    ),
    maxWidth: clampInt(obj.maxWidth, DEFAULT_CONFIG.maxWidth, 320, 7680),
    retainCount: clampInt(
      obj.retainCount,
      DEFAULT_CONFIG.retainCount,
      1,
      100_000,
    ),
    // Strictly `true` opts in. Anything else — absent, a string, a truthy
    // typo — leaves the socket closed, which is the safe direction to fail.
    localCaptureServer: obj.localCaptureServer === true,
  };
}

/** Read and normalize `<pluginDir>/config.json`, or the defaults when absent. */
export function readConfig(): ScreenShareConfig {
  try {
    const raw = readFileSync(join(getPluginDir(), "config.json"), "utf-8");
    return coerceConfig(JSON.parse(raw));
  } catch {
    return { ...DEFAULT_CONFIG };
  }
}
