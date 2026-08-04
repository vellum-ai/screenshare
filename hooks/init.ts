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
import { ensureScreenshotsDir } from "../src/paths.js";

const init: HookFunction<InitContext> = async (ctx) => {
  const config = coerceConfig(ctx.config);

  try {
    const dir = ensureScreenshotsDir(ctx.pluginStorageDir);
    ctx.logger.info(
      { dir, ...config },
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
