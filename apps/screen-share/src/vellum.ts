/**
 * The `window.vellum` bridge the host injects into the app's sandboxed iframe.
 *
 * Typed locally rather than pulled from `@vellumai/plugin-api/app`: the app is
 * compiled by the host's bundler from this directory alone, with no
 * `node_modules` of its own, so a type-only reference to the package would not
 * resolve. The shape below mirrors the bridge's `fetch` contract — a plain
 * object for headers, a pre-serialized string body, and a text-backed response.
 */

export interface VellumFetchInit {
  method?: string;
  headers?: Record<string, string>;
  body?: string | null;
}

export interface VellumFetchResponse {
  ok: boolean;
  status: number;
  statusText: string;
  json(): Promise<unknown>;
  text(): Promise<string>;
}

export interface VellumBridge {
  fetch(path: string, init?: VellumFetchInit): Promise<VellumFetchResponse>;
}

declare global {
  interface Window {
    vellum?: VellumBridge;
  }
}

/**
 * The bridge, or `null` when it hasn't been injected. The host appends the
 * bridge script after the app's own, so it is present by the time any handler
 * runs — but a null check keeps a bare-browser preview from throwing on load.
 */
export function bridge(): VellumBridge | null {
  return typeof window.vellum?.fetch === "function" ? window.vellum : null;
}
