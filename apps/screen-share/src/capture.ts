/**
 * Screen capture, in whichever context the browser will allow it.
 *
 * Two implementations behind one interface:
 *
 * - {@link InFrameCapturer} calls `getDisplayMedia()` right here in the app.
 *   This is the direct path, and the one that needs no extra window — but it
 *   only works when the host grants the app's iframe the `display-capture`
 *   permission.
 * - {@link PopupCapturer} moves the picker and the `MediaStream` into a small
 *   window the app opens, which escapes the sandbox and is therefore allowed to
 *   capture. See `capture-window.ts` for why.
 *
 * {@link createCapturer} picks between them by asking Permissions Policy rather
 * than by trying and failing: `getDisplayMedia()` consumes the click's transient
 * activation, so a failed attempt would leave `window.open` looking like an
 * unattended popup and get it blocked. Asking first keeps a single click enough.
 *
 * Either way the app owns the countdown and both buttons; a capturer only
 * answers "give me the current frame as a PNG".
 */

/** Message namespace shared with the served capture page. */
const CAPTURE_NS = "vellum-screen-share";

/** `window.open` target name — reusing it focuses the existing window. */
const CAPTURE_WINDOW_NAME = "vellum-screen-share-capture";

const CAPTURE_WINDOW_FEATURES =
  "popup=yes,width=460,height=420,menubar=no,toolbar=no,location=no,status=no";

export type CaptureKind = "in-frame" | "popup";

export interface CaptureSource {
  /** The track's label — typically the screen or window the user picked. */
  label: string;
  width: number;
  height: number;
}

export interface CapturedFrame {
  /** `data:image/png;base64,…` */
  dataUrl: string;
  width: number;
  height: number;
  label: string;
}

export interface CapturerEvents {
  /** Sharing has begun (or been re-picked). */
  onSharing(source: CaptureSource): void;
  /** Sharing has ended. `reason` is null for an intentional stop. */
  onEnded(reason: string | null): void;
}

export interface Capturer {
  readonly kind: CaptureKind;
  /**
   * Begin the share. Must be called straight from a click handler: both paths
   * need the transient user activation, one for the picker and one for the
   * window.
   */
  start(): Promise<void>;
  /** Mirror the app's countdown wherever the preview lives. */
  tick(remaining: number): void;
  /** Grab the current frame, scaled so its width is at most `maxWidth`. */
  grab(maxWidth: number): Promise<CapturedFrame>;
  /** Stop sharing and release everything. */
  stop(): void;
  /**
   * Mount a live preview into `container`, when the stream is held in this
   * frame. A no-op for the popup path, where the preview is in the window.
   */
  mountPreview(container: HTMLElement): void;
}

/** How long to wait for the capture window to hand back a frame. */
const GRAB_TIMEOUT_MS = 20_000;

/** Whether capture can work here at all, and if so where it has to happen. */
export type CaptureAvailability =
  | { available: true; kind: CaptureKind }
  | { available: false; reason: string; detail: string };

/**
 * Whether this document has an origin a browser will run the screen picker for.
 *
 * The picker has to name the requester to the user ("… wants to share the
 * contents of your screen"), so an *opaque* origin is refused outright —
 * Chrome rejects with `SecurityError: Invalid security origin`. This gate is
 * separate from Permissions Policy and stricter: satisfying `display-capture`
 * does not get past it.
 *
 * The workspace panel renders apps from a `srcdoc` document in a sandboxed
 * frame, which is an opaque origin, and a window opened onto `about:blank`
 * inherits that origin — so escaping the sandbox does not escape this. Measured
 * in Chromium against a replica of the panel's frame:
 *
 * | frame                                  | origin | policy | getDisplayMedia |
 * | -------------------------------------- | ------ | ------ | --------------- |
 * | srcdoc + sandbox (the panel today)     | null   | false  | policy error    |
 * | srcdoc + sandbox + allow               | null   | true   | SecurityError   |
 * | srcdoc + sandbox + same-origin + allow | null   | true   | SecurityError   |
 * | escaped-sandbox popup from that frame  | null   | true   | SecurityError   |
 * | src= URL + allow-same-origin           | real   | true   | resolves        |
 *
 * So the fix is a real origin, which only the host can grant. An opaque origin
 * serializes as the string `"null"`.
 */
export function hasCapturableOrigin(): boolean {
  try {
    const origin =
      typeof window.origin === "string" ? window.origin : location.origin;
    return typeof origin === "string" && origin !== "null" && origin !== "";
  } catch {
    return false;
  }
}

/**
 * Whether this document is allowed to call `getDisplayMedia()`.
 *
 * `document.featurePolicy` is Chromium-only and non-standard, so its absence is
 * not proof of anything. It is treated as a denial anyway: the workspace panel
 * runs apps in a sandboxed, opaque-origin iframe, where the feature's default
 * `self` allowlist does not match and capture is refused. Guessing "allowed"
 * would burn the user's click on a rejected picker.
 */
export function canCaptureInFrame(): boolean {
  try {
    if (!navigator.mediaDevices?.getDisplayMedia) {
      return false;
    }
    const policy = (
      document as unknown as {
        featurePolicy?: { allowsFeature?(feature: string): boolean };
      }
    ).featurePolicy;
    if (typeof policy?.allowsFeature === "function") {
      return policy.allowsFeature("display-capture") === true;
    }
    return false;
  } catch {
    return false;
  }
}

/** True when the browser can open a capture window for us at all. */
export function canOpenCaptureWindow(): boolean {
  return typeof window.open === "function";
}

/**
 * Draw a video element's current frame to a canvas and encode it as a PNG,
 * scaled down so its width is at most `maxWidth` (0 or less means no scaling).
 */
function frameToPng(
  video: HTMLVideoElement,
  maxWidth: number,
): { dataUrl: string; width: number; height: number } {
  const w = video.videoWidth;
  const h = video.videoHeight;
  if (!w || !h) {
    throw new Error("the shared surface has not produced a frame yet");
  }
  const scale = maxWidth > 0 && w > maxWidth ? maxWidth / w : 1;
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(w * scale));
  canvas.height = Math.max(1, Math.round(h * scale));
  const ctx = canvas.getContext("2d");
  if (!ctx) {
    throw new Error("canvas 2d context is unavailable");
  }
  ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
  return {
    dataUrl: canvas.toDataURL("image/png"),
    width: canvas.width,
    height: canvas.height,
  };
}

/** Capture from a `MediaStream` held by this document. */
class InFrameCapturer implements Capturer {
  readonly kind = "in-frame" as const;

  private stream: MediaStream | null = null;
  private readonly video: HTMLVideoElement;

  constructor(private readonly events: CapturerEvents) {
    this.video = document.createElement("video");
    this.video.muted = true;
    this.video.playsInline = true;
    this.video.className = "preview-video";
  }

  mountPreview(container: HTMLElement): void {
    if (this.video.parentElement !== container) {
      container.appendChild(this.video);
    }
  }

  async start(): Promise<void> {
    const stream = await navigator.mediaDevices.getDisplayMedia({
      video: { frameRate: { ideal: 5, max: 15 } },
      audio: false,
    });
    this.stream = stream;
    this.video.srcObject = stream;
    void this.video.play().catch(() => {
      // Autoplay of a muted stream is permitted; a rejection here still leaves
      // the element decoding frames, which is all grab() needs.
    });

    const track = stream.getVideoTracks()[0] ?? null;
    track?.addEventListener("ended", () => {
      // The user stopped sharing from the browser's own control. Guarded so an
      // already-released share does not report ending twice.
      if (!this.stream) {
        return;
      }
      this.release();
      this.events.onEnded(null);
    });

    const settings = track?.getSettings?.() ?? {};
    this.events.onSharing({
      label: track?.label || "screen",
      width: settings.width ?? 0,
      height: settings.height ?? 0,
    });
  }

  tick(): void {
    // The countdown is already on screen in the app itself.
  }

  async grab(maxWidth: number): Promise<CapturedFrame> {
    if (!this.stream) {
      throw new Error("not sharing");
    }
    const shot = frameToPng(this.video, maxWidth);
    return {
      ...shot,
      label: this.stream.getVideoTracks()[0]?.label || "screen",
    };
  }

  stop(): void {
    if (!this.stream) {
      return;
    }
    this.release();
    this.events.onEnded(null);
  }

  private release(): void {
    this.stream?.getTracks().forEach((track) => track.stop());
    this.stream = null;
    this.video.srcObject = null;
  }
}

interface PendingGrab {
  resolve(frame: CapturedFrame): void;
  reject(err: Error): void;
  timer: number;
}

/**
 * Capture from a `MediaStream` held by a window the app opened.
 *
 * The window is *navigated to* a URL the plugin serves, never written into: a
 * document at `about:blank` inherits its opener's origin, and an opaque one is
 * refused by the picker. Navigating gives it a real origin, which is the whole
 * reason this path can work at all.
 */
class PopupCapturer implements Capturer {
  readonly kind = "popup" as const;

  private win: Window | null = null;
  private sharing = false;
  private closeWatch: number | null = null;
  private nextRequestId = 1;
  private readonly pending = new Map<string, PendingGrab>();
  private readonly onMessage: (event: MessageEvent) => void;

  constructor(
    private readonly events: CapturerEvents,
    private readonly captureUrl: string,
  ) {
    this.onMessage = (event) => this.handleMessage(event);
  }

  mountPreview(): void {
    // The preview lives in the capture window.
  }

  async start(): Promise<void> {
    // Must be the first thing after the click: `window.open` needs the
    // activation, and anything awaited before it would spend it.
    const win = window.open(
      this.captureUrl,
      CAPTURE_WINDOW_NAME,
      CAPTURE_WINDOW_FEATURES,
    );
    if (!win) {
      throw new Error(
        "The capture window was blocked. Allow pop-ups for this site, then click Share screen again.",
      );
    }

    this.win = win;
    window.addEventListener("message", this.onMessage);
    win.focus();

    // `pagehide` in the window is not guaranteed to arrive, so also poll.
    this.closeWatch = window.setInterval(() => {
      if (this.win?.closed) {
        const wasSharing = this.sharing;
        this.teardown();
        this.events.onEnded(
          wasSharing ? null : "The capture window was closed.",
        );
      }
    }, 800);
  }

  tick(remaining: number): void {
    this.send({ type: "tick", remaining });
  }

  grab(maxWidth: number): Promise<CapturedFrame> {
    if (!this.win || this.win.closed) {
      return Promise.reject(new Error("the capture window is not open"));
    }
    if (!this.sharing) {
      return Promise.reject(new Error("not sharing"));
    }

    const requestId = `g${this.nextRequestId++}`;
    return new Promise<CapturedFrame>((resolve, reject) => {
      const timer = window.setTimeout(() => {
        this.pending.delete(requestId);
        reject(new Error("the capture window did not respond"));
      }, GRAB_TIMEOUT_MS);
      this.pending.set(requestId, { resolve, reject, timer });
      this.send({ type: "capture", requestId, maxWidth });
    });
  }

  stop(): void {
    if (!this.win) {
      return;
    }
    this.send({ type: "stop" });
    this.teardown();
    this.events.onEnded(null);
  }

  private send(message: Record<string, unknown>): void {
    if (!this.win || this.win.closed) {
      return;
    }
    this.win.postMessage({ ...message, ns: CAPTURE_NS }, "*");
  }

  private handleMessage(event: MessageEvent): void {
    // Only the window we opened may drive this app.
    if (!this.win || event.source !== this.win) {
      return;
    }
    const data = event.data as Record<string, unknown> | null;
    if (!data || data.ns !== CAPTURE_NS) {
      return;
    }

    switch (data.type) {
      case "state": {
        if (data.state === "sharing") {
          this.sharing = true;
          this.events.onSharing({
            label: typeof data.label === "string" ? data.label : "screen",
            width: Number(data.width) || 0,
            height: Number(data.height) || 0,
          });
          return;
        }
        // "stopped" from the window's own control, or "closed" as it unloads.
        // Tearing down here is what keeps the close-watch from reporting the
        // same ending a second time as an error.
        this.teardown();
        this.events.onEnded(null);
        return;
      }
      case "error": {
        // The picker was dismissed or refused. Close the window rather than
        // leave it live with no app state behind it; the app drops to idle and
        // Share screen opens a fresh one.
        this.teardown();
        this.events.onEnded(
          typeof data.message === "string"
            ? data.message
            : "Screen share was not started.",
        );
        return;
      }
      case "captured": {
        const entry = this.takePending(data.requestId);
        entry?.resolve({
          dataUrl: String(data.dataUrl ?? ""),
          width: Number(data.width) || 0,
          height: Number(data.height) || 0,
          label: typeof data.label === "string" ? data.label : "screen",
        });
        return;
      }
      case "capture-failed": {
        const entry = this.takePending(data.requestId);
        entry?.reject(
          new Error(
            typeof data.message === "string" ? data.message : "capture failed",
          ),
        );
        return;
      }
      default:
        // "ready", and anything a future window version adds.
        return;
    }
  }

  private takePending(requestId: unknown): PendingGrab | undefined {
    if (typeof requestId !== "string") {
      return undefined;
    }
    const entry = this.pending.get(requestId);
    if (entry) {
      window.clearTimeout(entry.timer);
      this.pending.delete(requestId);
    }
    return entry;
  }

  private failPending(reason: string): void {
    for (const [, entry] of this.pending) {
      window.clearTimeout(entry.timer);
      entry.reject(new Error(reason));
    }
    this.pending.clear();
  }

  private teardown(): void {
    this.failPending("the capture window closed");
    this.sharing = false;
    if (this.closeWatch !== null) {
      window.clearInterval(this.closeWatch);
      this.closeWatch = null;
    }
    window.removeEventListener("message", this.onMessage);
    try {
      this.win?.close();
    } catch {
      // Already gone.
    }
    this.win = null;
  }
}

/**
 * Work out whether capture is possible here, and where it has to happen.
 *
 * Two independent gates, in the order the browser applies them:
 *
 * 1. **Origin.** Opaque origins are refused by the picker outright, and nothing
 *    the app can open escapes an opaque origin. If this fails, no path works.
 * 2. **Permissions Policy.** `display-capture` defaults to a `self` allowlist,
 *    which a cross-origin frame fails without an explicit `allow` attribute.
 *    This one *is* escapable: a window the app opens is top-level, where the
 *    feature resolves against the document's own origin.
 *
 * So a real origin with the permission means capture in-frame; a real origin
 * without it means capture in an opened window; an opaque origin means neither.
 */
export function diagnoseCapture(
  captureUrl: string | null,
): CaptureAvailability {
  if (!navigator.mediaDevices?.getDisplayMedia) {
    return {
      available: false,
      reason: "This browser cannot capture the screen.",
      detail:
        "navigator.mediaDevices.getDisplayMedia is unavailable. Screen capture needs a current desktop browser over a secure connection.",
    };
  }

  // Capture in this frame when the frame itself is allowed to.
  if (hasCapturableOrigin() && canCaptureInFrame()) {
    return { available: true, kind: "in-frame" };
  }

  // Otherwise a window navigated to a served page has a real origin of its own,
  // which satisfies both gates regardless of what this frame is allowed. That
  // needs somewhere to navigate *to*, which is what the plugin's local capture
  // server provides.
  if (captureUrl && canOpenCaptureWindow()) {
    return { available: true, kind: "popup" };
  }

  // A real origin here but no permission and nowhere to navigate: the window
  // would still work, there is just no page for it.
  if (hasCapturableOrigin()) {
    return {
      available: false,
      reason: "This app is not permitted to capture the screen.",
      detail:
        'The frame has a usable origin but Permissions Policy denies display-capture, and no capture page is available to open in a window. Granting the app frame allow="display-capture", or enabling localCaptureServer in the plugin\'s config.json, unblocks it.',
    };
  }

  return {
    available: false,
    reason: "Screen capture is not available in the workspace panel.",
    detail:
      'Apps are rendered from a srcdoc document in a sandboxed frame, which gives them an opaque origin, and browsers refuse to open the screen picker for one — Chrome reports "Invalid security origin". A window opened onto about:blank inherits that origin, so the app cannot escape it unaided. Two ways out: set localCaptureServer: true in the plugin\'s config.json to capture in a window served from a real local origin, or have the host serve app documents from a real URL instead of srcdoc.',
  };
}

/** Build the capturer for whichever path {@link diagnoseCapture} allows. */
export function createCapturer(
  events: CapturerEvents,
  kind: CaptureKind,
  captureUrl: string | null,
): Capturer {
  if (kind === "in-frame") {
    return new InFrameCapturer(events);
  }
  if (!captureUrl) {
    // diagnoseCapture only returns "popup" when a URL exists, so this is a
    // programming error rather than a runtime condition.
    throw new Error("the capture window needs a URL to navigate to");
  }
  return new PopupCapturer(events, captureUrl);
}
