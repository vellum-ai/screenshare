/**
 * `init` hook: create the screenshot directory, and start the local capture
 * server when it is enabled.
 *
 * Runs on every boot, so it is written to be idempotent — `mkdir -p` semantics
 * and no migrations. Fail-open throughout: if the directory cannot be created
 * here the save route creates it on first capture, and if the capture server
 * cannot start the app simply reports capture as unavailable.
 */

import { type HookFunction, type InitContext } from "@vellumai/plugin-api";

import {
  clearHandshake,
  startCaptureServer,
} from "../src/capture-server.js";
import { coerceConfig } from "../src/config.js";
import { ensureScreenshotsDir, getStorageDir } from "../src/paths.js";

const init: HookFunction<InitContext> = async (ctx) => {
  const config = coerceConfig(ctx.config);

  // Routes resolve the storage directory themselves (they get no context
  // carrying it). If that resolution disagrees with the path the host just
  // handed us, saves, reads, and the capture-server handshake would land in
  // different places — worth a warning, because it points at an unexpected
  // install shape.
  const resolved = getStorageDir();
  if (resolved !== ctx.pluginStorageDir) {
    ctx.logger.warn(
      { hostStorageDir: ctx.pluginStorageDir, resolvedStorageDir: resolved },
      "storage directory resolution disagrees with the host; screenshots may not be readable by the screenshots skill",
    );
  }

  try {
    const dir = ensureScreenshotsDir(ctx.pluginStorageDir);
    ctx.logger.info(
      { dir, ...config },
      "screen-share ready: screenshots will be saved here",
    );
  } catch (err) {
    ctx.logger.warn(
      { err },
      "could not pre-create the screenshots directory; will retry on first capture",
    );
  }

  // A previous run's address must not outlive it: clear first, then republish
  // only if a listener actually comes up.
  clearHandshake();

  if (!config.localCaptureServer) {
    ctx.logger.info(
      {},
      "local capture server disabled; screen capture is unavailable until the host serves apps from a real origin (set localCaptureServer: true in config.json to enable it locally)",
    );
    return;
  }

  startCaptureServer(ctx.logger);
};

export default init;
