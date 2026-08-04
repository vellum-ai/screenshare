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
  PLUGIN_NAME,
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
      "storage directory resolution disagrees with the host; screenshots may not be readable by the screenshot tool",
    );
  }

  // Routes are served under the installed directory name, and the app calls
  // `/x/plugins/<PLUGIN_NAME>/`. If the plugin was installed under some other
  // name, every route call 404s while the app itself loads fine — which is
  // near-undebuggable without being told. So say it here, loudly.
  const installedName = getPluginName();
  if (installedName !== PLUGIN_NAME) {
    ctx.logger.warn(
      {
        installedAs: installedName,
        expected: PLUGIN_NAME,
        routesServedAt: `/x/plugins/${installedName}/`,
        appCalls: `/x/plugins/${PLUGIN_NAME}/`,
      },
      `screenshare is installed as "${installedName}", but its app calls /x/plugins/${PLUGIN_NAME}/ — saving screenshots will fail with 404. Reinstall without --name, or rename the directory to "${PLUGIN_NAME}".`,
    );
  }

  try {
    const dir = ensureScreenshotsDir(ctx.pluginStorageDir);
    ctx.logger.info(
      { dir, routeNamespace: `/x/plugins/${installedName}/`, ...config },
      "screenshare ready: screenshots will be saved here",
    );
  } catch (err) {
    ctx.logger.warn(
      { err },
      "could not pre-create the screenshots directory; will retry on first capture",
    );
  }
};

export default init;
