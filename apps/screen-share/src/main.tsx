/**
 * Screen Share — two buttons.
 *
 * **Share screen** starts a screen share the way any web app does: the browser's
 * own picker, so the user chooses the screen or window and nothing is captured
 * until they do. No video is streamed anywhere — the frames stay in the browser.
 *
 * **Take screenshot** counts down (5 seconds by default, so there is time to
 * switch to whatever should be in shot), grabs a single frame, and posts it to
 * this plugin's route, which writes a PNG into the assistant's workspace. That
 * file is the only thing that leaves the browser.
 *
 * The first button doubles as **Stop sharing** while a share is live, which
 * keeps the whole surface to the two buttons it should be.
 */

import { render } from "preact";
import { useCallback, useEffect, useRef, useState } from "preact/hooks";

import {
  FALLBACK_SETTINGS,
  fetchSettings,
  listScreenshots,
  saveScreenshot,
  type Settings,
  type StoredScreenshot,
} from "./api.js";
import {
  createCapturer,
  diagnoseCapture,
  type CaptureAvailability,
  type Capturer,
  type CaptureKind,
  type CaptureSource,
} from "./capture.js";
import "./styles.css";

/**
 * `idle` → `starting` (picker open) → `sharing` → `counting` → `saving` →
 * `sharing`. Anything that ends the share drops straight back to `idle`.
 */
type Phase = "idle" | "starting" | "sharing" | "counting" | "saving";

const RECENT_LIMIT = 5;

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => window.setTimeout(resolve, ms));
}

function errorMessage(err: unknown): string {
  if (err instanceof Error) {
    // The browser's own wording for a dismissed picker is unhelpful alone.
    if (err.name === "NotAllowedError") {
      return "Screen share was not started — the picker was dismissed, or the browser refused the request.";
    }
    // "Invalid security origin". The up-front check should have caught this,
    // so reaching it means the origin gate moved under us; say what it means
    // rather than passing the raw string through.
    if (err.name === "SecurityError") {
      return `The browser refused the screen picker for this page's origin (${err.message}). Screen capture needs the app to be served from a real origin, which the workspace panel does not currently do.`;
    }
    return err.message;
  }
  return String(err);
}

function formatSize(bytes: number): string {
  return bytes >= 1024 * 1024
    ? `${(bytes / 1024 / 1024).toFixed(1)} MB`
    : `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

function formatTime(iso: string): string {
  const date = new Date(iso);
  return Number.isNaN(date.getTime())
    ? ""
    : date.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
}

function App() {
  const [phase, setPhase] = useState<Phase>("idle");
  const [settings, setSettings] = useState<Settings>(FALLBACK_SETTINGS);
  // Whether the browser will run the picker for us at all, and if so from
  // where. Checked up front so an impossible setup says why rather than handing
  // the user a raw browser error after they click. It depends on whether the
  // plugin is serving a capture page, which arrives with the settings, so it
  // stays null until that answer is in.
  const [availability, setAvailability] = useState<CaptureAvailability | null>(
    null,
  );
  const [captureKind, setCaptureKind] = useState<CaptureKind | null>(null);
  const [source, setSource] = useState<CaptureSource | null>(null);
  const [remaining, setRemaining] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState<StoredScreenshot | null>(null);
  const [recent, setRecent] = useState<StoredScreenshot[]>([]);

  const capturerRef = useRef<Capturer | null>(null);
  const stageRef = useRef<HTMLDivElement | null>(null);
  /**
   * Bumped whenever a share ends, so a countdown already in flight abandons its
   * capture instead of grabbing from a stream that is gone.
   */
  const runRef = useRef(0);

  const refreshRecent = useCallback(async () => {
    try {
      setRecent(await listScreenshots(RECENT_LIMIT));
    } catch {
      // The list is a convenience. A failure here is not worth surfacing as
      // something the user has to act on.
    }
  }, []);

  useEffect(() => {
    void fetchSettings().then((next) => {
      setSettings(next);
      setAvailability(diagnoseCapture(next.captureUrl));
    });
    void refreshRecent();
  }, [refreshRecent]);

  /** Drop back to idle and forget the capturer. */
  const reset = useCallback((reason: string | null) => {
    runRef.current += 1;
    capturerRef.current = null;
    setPhase("idle");
    setCaptureKind(null);
    setSource(null);
    setRemaining(0);
    if (reason) {
      setError(reason);
    }
  }, []);

  const startSharing = useCallback(async () => {
    if (!availability?.available) {
      return;
    }
    setError(null);
    setSaved(null);

    const capturer = createCapturer({
      onSharing: (next) => {
        setSource(next);
        setError(null);
        setPhase((current) =>
          // Re-picking mid-countdown should not cancel the countdown.
          current === "counting" || current === "saving" ? current : "sharing",
        );
      },
      onEnded: (reason) => reset(reason),
    }, availability.kind, settings.captureUrl);
    capturerRef.current = capturer;
    setCaptureKind(capturer.kind);
    setPhase("starting");

    try {
      // Synchronous up to the first await inside, so the click's activation is
      // still available for the picker or the capture window.
      await capturer.start();
    } catch (err) {
      capturerRef.current = null;
      setCaptureKind(null);
      setPhase("idle");
      setError(errorMessage(err));
    }
  }, [availability, reset, settings.captureUrl]);

  const stopSharing = useCallback(() => {
    const capturer = capturerRef.current;
    if (capturer) {
      // `stop` fires `onEnded`, which resets state.
      capturer.stop();
      // A capturer that never got as far as sharing has nothing to stop, so
      // make sure we land back at idle either way.
      if (capturerRef.current === capturer) {
        reset(null);
      }
      return;
    }
    reset(null);
  }, [reset]);

  const takeScreenshot = useCallback(async () => {
    const capturer = capturerRef.current;
    if (!capturer) {
      return;
    }

    setError(null);
    setSaved(null);
    const run = runRef.current;
    setPhase("counting");

    for (let left = settings.countdownSeconds; left > 0; left--) {
      setRemaining(left);
      capturer.tick(left);
      await delay(1000);
      if (runRef.current !== run) {
        // Sharing ended mid-countdown.
        return;
      }
    }
    setRemaining(0);
    capturer.tick(0);

    setPhase("saving");
    try {
      const frame = await capturer.grab(settings.maxWidth);
      const record = await saveScreenshot({
        dataUrl: frame.dataUrl,
        label: frame.label,
        capturedAt: new Date().toISOString(),
      });
      if (runRef.current !== run) {
        return;
      }
      setSaved(record);
      setPhase("sharing");
      void refreshRecent();
    } catch (err) {
      if (runRef.current !== run) {
        return;
      }
      setError(errorMessage(err));
      setPhase("sharing");
    }
  }, [refreshRecent, settings.countdownSeconds, settings.maxWidth]);

  // Mount the live preview once sharing starts — for the path that holds the
  // stream in this frame. The popup path renders its preview in that window.
  useEffect(() => {
    const stage = stageRef.current;
    if (stage && source) {
      capturerRef.current?.mountPreview(stage);
    }
  }, [source]);

  const isSharing =
    phase === "sharing" || phase === "counting" || phase === "saving";
  const isBusy = phase === "counting" || phase === "saving";
  const inPopup = captureKind === "popup";

  return (
    <div class="app">
      <header class="header">
        <h1>Screen Share</h1>
        <p>
          Share a screen, then save a still of it to your assistant's workspace.
          No video is streamed — only the screenshots you take are stored.
        </p>
      </header>

      {availability && !availability.available ? (
        <div class="banner banner-error">
          <strong>{availability.reason}</strong>
          <span class="banner-detail">{availability.detail}</span>
        </div>
      ) : null}
      {error ? <div class="banner banner-error">{error}</div> : null}
      {saved ? (
        <div class="banner banner-ok">
          Saved <code>{saved.filename}</code> ({formatSize(saved.sizeBytes)}) to
          your workspace.
        </div>
      ) : null}

      <div class="stage" ref={stageRef}>
        {availability && !availability.available ? (
          <p class="stage-note">Screen capture is unavailable here.</p>
        ) : !source ? (
          <p class="stage-note">
            {phase === "starting"
              ? inPopup
                ? "Pick a screen or window in the capture window."
                : "Pick a screen or window to share."
              : "Nothing is being shared yet."}
          </p>
        ) : inPopup ? (
          <p class="stage-note">
            Sharing <strong>{source.label}</strong>. The live preview is in the
            capture window — keep that window open until you are done.
          </p>
        ) : null}
        {remaining > 0 ? <div class="countdown">{remaining}</div> : null}
      </div>

      <div class="actions">
        <button
          type="button"
          class={
            isSharing || phase === "starting"
              ? "button button-secondary"
              : "button button-primary"
          }
          onClick={
            isSharing || phase === "starting" ? stopSharing : startSharing
          }
          disabled={isBusy || !availability?.available}
        >
          {isSharing || phase === "starting" ? "Stop sharing" : "Share screen"}
        </button>
        <button
          type="button"
          class="button button-primary"
          onClick={takeScreenshot}
          disabled={phase !== "sharing"}
        >
          {phase === "counting"
            ? `Capturing in ${remaining}…`
            : phase === "saving"
              ? "Saving…"
              : "Take screenshot"}
        </button>
      </div>

      <p class="status">
        {availability && !availability.available
          ? "Screenshots already saved are still listed below."
          : phase === "sharing" && source
          ? `Sharing ${source.label}. Screenshots count down ${settings.countdownSeconds}s before the shutter.`
          : phase === "starting"
            ? "Waiting for you to choose what to share…"
            : phase === "idle"
              ? "Click Share screen to choose a screen or window."
              : ""}
      </p>

      {recent.length > 0 ? (
        <section class="recent">
          <h2>Recent screenshots</h2>
          <ul>
            {recent.map((entry) => (
              <li key={entry.filename}>
                <code>{entry.filename}</code>
                <span>
                  {formatTime(entry.capturedAt)} · {formatSize(entry.sizeBytes)}
                </span>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
    </div>
  );
}

const root = document.getElementById("root");
if (root) {
  render(<App />, root);
}
