/**
 * `init` hook: create the screenshot directory and report the effective config.
 *
 * Runs on every boot, so it is written to be idempotent — `mkdir -p` semantics
 * and no migrations. Fail-open: if the directory cannot be created here the
 * save route creates it on first capture, so a transient filesystem problem at
 * boot does not take the plugin down.
 */

import { type HookFunction, type InitContext } from "@vellumai/plugin-api";

import { coerceConfig } from "../src/config.js";
import {
  ensureScreenshotsDir,
  getPluginName,
  getStorageDir,
} from "../src/paths.js";

const init: HookFunction<InitContext> = async (ctx) => {
  const config = coerceConfig(ctx.config);

  // Routes and tools resolve the storage directory themselves (they get no
  // context carrying it). If that resolution disagrees with the path the host
  // just handed us, saves and reads would land in different places — worth a
  // warning, because it points at an unexpected install shape.
  const resolved = getStorageDir();
  if (resolved !== ctx.pluginStorageDir) {
    ctx.logger.warn(
      { hostStorageDir: ctx.pluginStorageDir, resolvedStorageDir: resolved },
      "storage directory resolution disagrees with the host; screenshots may not be readable by the screen_share_screenshot tool",
    );
  }

  try {
    const dir = ensureScreenshotsDir(ctx.pluginStorageDir);
    // `routeNamespace` is the installed directory name, which is what the route
    // dispatcher matches and therefore what the app must call. It is logged
    // because it need not equal the manifest name — a direct install names the
    // directory after the locator — and a mismatch shows up only as a 404 from
    // the app, which is a miserable thing to debug without this line.
    ctx.logger.info(
      { dir, routeNamespace: `/x/plugins/${getPluginName()}/`, ...config },
      "screen-share ready: screenshots will be saved here",
    );
  } catch (err) {
    ctx.logger.warn(
      { err },
      "could not pre-create the screenshots directory; will retry on first capture",
    );
  }
};

export default init;
