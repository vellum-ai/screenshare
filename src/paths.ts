/**
 * Where this plugin lives and keeps its state on disk.
 *
 * Per the plugin contract every durable byte lives under the plugin's `data/`
 * directory, so uninstalling the plugin removes the screenshots with it and
 * leaves nothing orphaned in the workspace.
 *
 * The plugin root is derived from *this module's own location* rather than from
 * its name, because an install can be given any directory name it likes
 * (`--name`). Hardcoding the name meant writing screenshots into a
 * `plugins/<name>/data/` that nothing else knew about and no uninstall would
 * clean up. Asking the filesystem where we are cannot drift.
 *
 * The `init` hook is handed the storage directory as
 * `InitContext.pluginStorageDir`, but routes and tools receive no context
 * carrying it, and module state is not reliably shared across the loader's
 * separate surface imports. So each surface resolves it here independently.
 */

import { existsSync, mkdirSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { getWorkspaceDir } from "@vellumai/plugin-api";

/**
 * The plugin's canonical name: its manifest name, and the directory a default
 * install creates — a direct install names the directory after the locator, and
 * this repo is `vellum-ai/screenshare`.
 *
 * Load-bearing, because the app hardcodes `/x/plugins/screenshare/` as its route
 * namespace and the route dispatcher matches that against the *directory* name.
 * An install under any other directory name cannot reach the routes; {@link
 * getPluginName} reports what it actually is and `init` warns when they differ.
 */
export const PLUGIN_NAME = "screenshare";

/**
 * This plugin's root, found by walking up from `<pluginDir>/src/paths.ts`.
 * Returns null when the layout is not what we expect, so callers fall back.
 */
function derivePluginDir(): string | null {
  try {
    // `<pluginDir>/src` → `<pluginDir>`
    const candidate = dirname(dirname(fileURLToPath(import.meta.url)));
    // A plugin root always carries the manifest; this confirms we walked up the
    // right number of levels rather than trusting the shape blindly.
    return existsSync(join(candidate, "package.json")) ? candidate : null;
  } catch {
    // Not a file URL (e.g. bundled into a binary). Fall back to the name.
    return null;
  }
}

const DERIVED_PLUGIN_DIR = derivePluginDir();

/** Absolute path to the installed plugin directory. */
export function getPluginDir(): string {
  return (
    DERIVED_PLUGIN_DIR ?? join(getWorkspaceDir(), "plugins", PLUGIN_NAME)
  );
}

/**
 * The name this plugin is actually installed under — the directory basename.
 *
 * This is what the route dispatcher matches, so it is also the namespace the
 * app has to call: `/x/plugins/<this>/…`.
 */
export function getPluginName(): string {
  return basename(getPluginDir());
}

/** The plugin's writable data directory, in whichever shape the host used. */
export function getStorageDir(): string {
  const installed = join(getPluginDir(), "data");
  if (existsSync(installed)) {
    return installed;
  }
  // First-party defaults and bare workspace hooks get this shape instead.
  const hosted = join(getWorkspaceDir(), "plugins-data", getPluginName());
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
