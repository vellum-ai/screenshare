/**
 * The local capture server — an opt-in, local-only way to get screen capture
 * working without any change to the assistant client.
 *
 * ## Why this exists
 *
 * The workspace panel renders apps from a `srcdoc` document in a sandboxed
 * frame, which gives them an opaque origin, and browsers refuse to open the
 * screen picker for one. A window the app opens onto `about:blank` inherits that
 * origin, so the app cannot escape it by itself.
 *
 * A window *navigated to a real URL* does have a real origin. The gateway is no
 * help there — its auth is attached by the app-side fetch bridge, and a
 * top-level navigation carries none of it — so this binds its own listener on
 * loopback, outside the gateway entirely, and serves exactly one page. The app
 * opens `http://127.0.0.1:<port>/capture?t=<token>`, which has a real origin,
 * and the picker opens.
 *
 * ## Why it is off by default
 *
 * It only works when the browser and the daemon are on the same machine, so it
 * does nothing for a remote workspace. And it opens a listening socket, which is
 * not something a plugin should do to someone who did not ask. Set
 * `localCaptureServer: true` in `config.json` to turn it on.
 *
 * ## Keeping it narrow
 *
 * - Bound to `127.0.0.1`, never `0.0.0.0`.
 * - An ephemeral port, so nothing can guess it.
 * - One route, serving one static page. No endpoint accepts data, so nothing
 *   here can write to the workspace — captures still travel the app's normal
 *   authenticated route.
 * - Gated on a token minted per boot. Any local page can reach a loopback port,
 *   so without this a hostile page could open the capture page and receive the
 *   captures itself by being the opener.
 * - `frame-ancestors 'none'` so it cannot be framed.
 */

import { randomBytes } from "node:crypto";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { buildCapturePage } from "./capture-page.js";
import { getStorageDir } from "./paths.js";

/**
 * Where the running server's address is published.
 *
 * The `init` hook starts the server, but the settings route has to tell the app
 * where it is — and surface files are loaded independently, so module state is
 * not reliably shared between them. A small file in `data/` is the dependable
 * channel. It is rewritten on every boot and removed on shutdown.
 */
function handshakePath(): string {
  return join(getStorageDir(), "capture-server.json");
}

export interface CaptureServerHandshake {
  /** Origin to open, e.g. `http://127.0.0.1:53219`. */
  origin: string;
  /** Per-boot token required on the capture URL. */
  token: string;
  /** Process that owns the listener, so a stale file can be spotted. */
  pid: number;
}

/** A running server, or null when it is disabled or failed to bind. */
export interface CaptureServer {
  origin: string;
  token: string;
  stop(): void;
}

/**
 * The listener this process owns, so `shutdown` can close it without the handle
 * being threaded through hook contexts. Hooks in the same plugin share module
 * state — both resolve `../src/capture-server.js` to the same module — which is
 * the same arrangement the first-party plugins use for their own storage
 * handles. Routes deliberately do *not* rely on this and read the handshake file
 * instead, since they are loaded lazily by a separate dispatcher.
 */
let running: CaptureServer | null = null;

interface ServerLogger {
  info(obj: unknown, msg?: string): void;
  warn(obj: unknown, msg?: string): void;
}

/** Minimal shape we use from `Bun.serve`, so this file needs no Bun types. */
interface BunLikeServer {
  port: number;
  stop(closeActiveConnections?: boolean): void;
}

type BunGlobal = {
  serve(options: {
    hostname: string;
    port: number;
    fetch(request: Request): Response | Promise<Response>;
  }): BunLikeServer;
};

function bun(): BunGlobal | null {
  const candidate = (globalThis as { Bun?: unknown }).Bun;
  return candidate && typeof (candidate as BunGlobal).serve === "function"
    ? (candidate as BunGlobal)
    : null;
}

/**
 * Start the capture server and publish its address.
 *
 * Fail-open: returns null when disabled, when `Bun.serve` is unavailable, or
 * when the port cannot be bound. The app then reports capture as unavailable,
 * which is the same place it was before this existed.
 */
export function startCaptureServer(logger: ServerLogger): CaptureServer | null {
  // `init` runs on every boot, including in-place reloads. Never leave a
  // previous listener behind holding its port.
  stopCaptureServer();

  const runtime = bun();
  if (!runtime) {
    logger.warn(
      {},
      "local capture server needs Bun.serve, which is unavailable here",
    );
    return null;
  }

  const token = randomBytes(24).toString("base64url");
  const page = buildCapturePage();

  let server: BunLikeServer;
  try {
    server = runtime.serve({
      hostname: "127.0.0.1",
      // 0 asks the OS for an ephemeral port.
      port: 0,
      fetch(request: Request): Response {
        const url = new URL(request.url);
        if (url.pathname !== "/capture") {
          return new Response("not found", { status: 404 });
        }
        // Compared as plain strings: the token is a fresh 192-bit random value
        // per boot, so there is no low-entropy secret to tease out by timing.
        if (url.searchParams.get("t") !== token) {
          return new Response("not found", { status: 404 });
        }
        return new Response(page, {
          headers: {
            "content-type": "text/html; charset=utf-8",
            "cache-control": "no-store",
            "content-security-policy": "frame-ancestors 'none'",
            "referrer-policy": "no-referrer",
            "x-content-type-options": "nosniff",
          },
        });
      },
    });
  } catch (err) {
    logger.warn({ err }, "local capture server could not bind a port");
    return null;
  }

  const origin = `http://127.0.0.1:${server.port}`;
  const handshake: CaptureServerHandshake = {
    origin,
    token,
    pid: process.pid,
  };

  try {
    writeFileSync(handshakePath(), JSON.stringify(handshake), { mode: 0o600 });
  } catch (err) {
    logger.warn({ err }, "could not publish the capture server address");
    server.stop(true);
    return null;
  }

  logger.info(
    { origin },
    "local capture server listening — screen capture is available in this workspace",
  );

  running = {
    origin,
    token,
    stop() {
      try {
        server.stop(true);
      } catch {
        // Already stopped.
      }
      clearHandshake();
    },
  };
  return running;
}

/** Close the listener this process owns, if any. Safe to call repeatedly. */
export function stopCaptureServer(): void {
  const current = running;
  running = null;
  current?.stop();
}

/** Remove the published address, so a stopped server is not advertised. */
export function clearHandshake(): void {
  try {
    rmSync(handshakePath(), { force: true });
  } catch {
    // Nothing to remove, or not ours to remove.
  }
}

/**
 * Read the running server's address, or null when there is none.
 *
 * A handshake naming a process that is no longer alive is a leftover from a
 * crash — the port is gone with it, so it is treated as absent rather than
 * handed to the app as an address that will not load.
 */
export function readHandshake(): CaptureServerHandshake | null {
  const path = handshakePath();
  if (!existsSync(path)) {
    return null;
  }
  try {
    const parsed = JSON.parse(readFileSync(path, "utf-8")) as
      | Partial<CaptureServerHandshake>
      | null;
    if (
      !parsed ||
      typeof parsed.origin !== "string" ||
      typeof parsed.token !== "string" ||
      typeof parsed.pid !== "number"
    ) {
      return null;
    }
    if (!isProcessAlive(parsed.pid)) {
      return null;
    }
    return { origin: parsed.origin, token: parsed.token, pid: parsed.pid };
  } catch {
    return null;
  }
}

/** Signal 0 probes for existence without delivering anything. */
function isProcessAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

/** The URL the app should open, or null when no server is running. */
export function getCaptureUrl(): string | null {
  const handshake = readHandshake();
  if (!handshake) {
    return null;
  }
  return `${handshake.origin}/capture?t=${encodeURIComponent(handshake.token)}`;
}
