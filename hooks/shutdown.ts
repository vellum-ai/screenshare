/**
 * `shutdown` hook: stop advertising the local capture server, and close it when
 * this process is the one holding it open.
 *
 * Note the asymmetry with `init`. `ShutdownContext` carries no logger and no
 * storage directory — and, more importantly, **shutdown may run in a different
 * process than init**: a managed uninstall runs in whichever process performs
 * the removal, which need not be the daemon that started the listener. So the
 * work here is ordered by what is reliable:
 *
 * 1. `clearHandshake()` always runs and is the part that matters. It is
 *    filesystem state, so it works from any process, and once the address is
 *    unpublished the app can no longer be pointed at the capture page.
 * 2. `stopCaptureServer()` closes the socket, but only if this process owns it —
 *    it reads module state, which is per-process. In the ordinary daemon
 *    shutdown that is the same process and the port closes immediately. For an
 *    out-of-process uninstall the socket lingers until the daemon exits, serving
 *    a page nothing is advertising any more.
 */

import { type HookFunction, type ShutdownContext } from "@vellumai/plugin-api";

import { clearHandshake, stopCaptureServer } from "../src/capture-server.js";

const shutdown: HookFunction<ShutdownContext> = async () => {
  clearHandshake();
  stopCaptureServer();
};

export default shutdown;
