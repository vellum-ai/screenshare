/**
 * Where this plugin lives and keeps its state on disk.
 *
 * Per the plugin contract every durable byte lives under the plugin's `data/`
 * directory, so uninstalling the plugin removes the screenshots with it and
 * leaves nothing orphaned in the workspace.
 *
 * The `init` hook is handed the storage directory as
 * `InitContext.pluginStorageDir`, but routes and tools receive no context
 * carrying it, so each surface resolves it here independently.
 */

import { existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";

import { getWorkspaceDir } from "@vellumai/plugin-api";

/**
 * This plugin's name — its manifest name, its installed directory, and the
 * namespace its routes are served under (`/x/plugins/screenshare/`). Install it
 * under this name; nothing here accommodates any other.
 */
export const PLUGIN_NAME = "screenshare";

/** Absolute path to the installed plugin directory. */
export function getPluginDir(): string {
  return join(getWorkspaceDir(), "plugins", PLUGIN_NAME);
}

/** The plugin's writable data directory, in whichever shape the host used. */
export function getStorageDir(): string {
  const installed = join(getPluginDir(), "data");
  if (existsSync(installed)) {
    return installed;
  }
  // First-party defaults and bare workspace hooks get this shape instead.
  const hosted = join(getWorkspaceDir(), "plugins-data", PLUGIN_NAME);
  if (existsSync(hosted)) {
    return hosted;
  }
  // Neither exists yet (first run, before `init` created it). The
  // user-installed shape is the right one to create.
  return installed;
}

/**
 * Directory holding the saved PNGs.
 *
 * Pass `storageDir` when the caller has the authoritative path — the `init`
 * hook gets it as `InitContext.pluginStorageDir`. Everything else omits it and
 * takes {@link getStorageDir}'s answer.
 */
export function getScreenshotsDir(storageDir?: string): string {
  return join(storageDir ?? getStorageDir(), "screenshots");
}

/** Create the screenshots directory if needed and return it. */
export function ensureScreenshotsDir(storageDir?: string): string {
  const dir = getScreenshotsDir(storageDir);
  mkdirSync(dir, { recursive: true });
  return dir;
}
