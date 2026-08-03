/**
 * `/x/plugins/screen-share/settings`
 *
 * Exposes the runtime values the app cannot read for itself. It runs in a
 * sandboxed iframe with no filesystem access, so the countdown length, the
 * downscale cap, and the capture window's URL all have to come over the wire.
 */

import { getCaptureUrl } from "../src/capture-server.js";
import { readConfig } from "../src/config.js";

export async function GET(): Promise<Response> {
  const { countdownSeconds, maxWidth } = readConfig();
  return Response.json({
    countdownSeconds,
    maxWidth,
    // Absent unless the local capture server is enabled and listening. Its
    // presence is what tells the app a real-origin capture window is available.
    captureUrl: getCaptureUrl(),
  });
}
