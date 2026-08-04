/**
 * `/x/plugins/<installed-name>/settings`
 *
 * Exposes the handful of `config.json` values the app needs at runtime. The app
 * runs in a sandboxed iframe with no filesystem access, so the countdown length
 * and downscale cap have to come over the wire.
 */

import { readConfig } from "../src/config.js";

export async function GET(): Promise<Response> {
  const { countdownSeconds, maxWidth } = readConfig();
  return Response.json({ countdownSeconds, maxWidth });
}
