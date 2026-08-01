/**
 * Where this plugin keeps its state on disk.
 *
 * Per the plugin contract every durable byte lives under the plugin's `data/`
 * directory, so uninstalling the plugin removes the screenshots with it and
 * leaves nothing orphaned in the workspace.
 *
 * The `init` hook is handed that directory as `InitContext.pluginStorageDir`,
 * but routes and tools receive no context carrying it, and module state is not
 * reliably shared across the loader's separate surface imports. So rather than
 * stashing the path at init, every surface resolves it here from the workspace
 * directory — the same answer, computed independently.
 *
 * Two shapes are checked because the host uses both: `<pluginDir>/data/` for a
 * user-installed plugin (this one), and `<workspaceDir>/plugins-data/<name>/`
 * for first-party defaults and bare workspace hooks.
 */

import { existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";

import { getWorkspaceDir } from "@vellumai/plugin-api";

/** Unscoped manifest name — also the plugin's directory name and route namespace. */
export const PLUGIN_NAME = "screen-share";

/** `<workspaceDir>/plugins/screen-share`. */
export function getPluginDir(): string {
  return join(getWorkspaceDir(), "plugins", PLUGIN_NAME);
}

/** The plugin's writable data directory, in whichever shape the host used. */
export function getStorageDir(): string {
  const installed = join(getPluginDir(), "data");
  if (existsSync(installed)) {
    return installed;
  }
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
