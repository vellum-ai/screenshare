/**
 * The capture window: a small standalone document the app opens to hold the
 * screen-share stream.
 *
 * Why a separate window at all? The workspace panel renders an app inside
 * `<iframe sandbox="allow-scripts">` with no `allow="display-capture"`, and the
 * `display-capture` permission's default allowlist is `self` — so a
 * cross-origin (here, opaque-origin) frame is denied, and
 * `getDisplayMedia()` inside the app rejects outright.
 *
 * The sandbox does include `allow-popups-to-escape-sandbox`, which means a
 * window the app opens is a *top-level* browsing context with no sandbox flags.
 * At the top level `display-capture` resolves against the document's own origin
 * and is permitted, so that is where the picker and the `MediaStream` live. The
 * window is written into rather than navigated to, so it inherits the app's
 * origin and the two can talk over `postMessage` without any origin plumbing,
 * gateway URL, or second round of auth.
 *
 * The app keeps both buttons; this window only holds the stream, mirrors the
 * countdown, and hands back a PNG when asked. Its script is inline and
 * dependency-free because there is no build step for a document built at
 * runtime.
 */

/** Message namespace shared by both ends of the `postMessage` channel. */
export const CAPTURE_NS = "vellum-screen-share";

/** `window.open` target name — reusing it focuses the existing window. */
export const CAPTURE_WINDOW_NAME = "vellum-screen-share-capture";

export const CAPTURE_WINDOW_FEATURES =
  "popup=yes,width=460,height=420,menubar=no,toolbar=no,location=no,status=no";

/**
 * Build the capture window's HTML. `ns` is interpolated as a JSON string
 * literal, and is a module constant rather than anything caller-supplied.
 */
export function buildCaptureWindowDocument(ns: string = CAPTURE_NS): string {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>Screen Share — capture window</title>
<style>
  :root { color-scheme: light dark; }
  * { box-sizing: border-box; }
  body {
    margin: 0; padding: 16px; display: flex; flex-direction: column; gap: 12px;
    font: 13px/1.5 ui-sans-serif, system-ui, -apple-system, "Segoe UI", sans-serif;
    background: #16161a; color: #e9e9ee;
  }
  h1 { margin: 0; font-size: 14px; font-weight: 600; letter-spacing: -0.01em; }
  p { margin: 0; color: #a3a3ad; }
  .stage {
    position: relative; flex: 1; min-height: 150px; border-radius: 10px;
    overflow: hidden; background: #0d0d10; border: 1px solid #2a2a31;
    display: flex; align-items: center; justify-content: center;
  }
  video { width: 100%; height: 100%; object-fit: contain; display: none; }
  body.sharing video { display: block; }
  .placeholder { color: #6b6b78; padding: 0 20px; text-align: center; }
  body.sharing .placeholder { display: none; }
  #count {
    position: absolute; inset: 0; display: none; align-items: center;
    justify-content: center; font-size: 76px; font-weight: 600;
    font-variant-numeric: tabular-nums; color: #fff;
    background: rgba(9, 9, 12, 0.62); text-shadow: 0 2px 24px rgba(0,0,0,0.7);
  }
  button {
    font: inherit; font-weight: 550; padding: 9px 14px; border-radius: 8px;
    border: 1px solid transparent; background: #4f46e5; color: #fff; cursor: pointer;
  }
  button:hover { background: #4338ca; }
  body.sharing button { background: transparent; border-color: #3a3a44; color: #e9e9ee; }
  body.sharing button:hover { background: #24242b; }
</style>
</head>
<body>
  <h1>Screen Share capture window</h1>
  <div class="stage">
    <video id="preview" muted playsinline></video>
    <div class="placeholder">Pick a screen or window to share, then keep this window open.</div>
    <div id="count"></div>
  </div>
  <p id="status">Not sharing.</p>
  <button id="pick" type="button">Choose what to share</button>
<script>
(function () {
  var NS = ${JSON.stringify(ns)};
  var stream = null;
  var video = document.getElementById('preview');
  var statusEl = document.getElementById('status');
  var pickBtn = document.getElementById('pick');
  var countEl = document.getElementById('count');

  function post(message) {
    message.ns = NS;
    try {
      if (window.opener && !window.opener.closed) {
        window.opener.postMessage(message, '*');
      }
    } catch (e) {
      /* opener went away mid-post; nothing useful to do here. */
    }
  }

  function setStatus(text) { statusEl.textContent = text; }

  function videoTrack() {
    return stream ? stream.getVideoTracks()[0] || null : null;
  }

  function label() {
    var track = videoTrack();
    return (track && track.label) || 'screen';
  }

  function dimensions() {
    var track = videoTrack();
    var s = track && track.getSettings ? track.getSettings() : {};
    return {
      width: s.width || video.videoWidth || 0,
      height: s.height || video.videoHeight || 0
    };
  }

  function teardown(notify) {
    if (stream) {
      stream.getTracks().forEach(function (t) { t.stop(); });
      stream = null;
    }
    video.srcObject = null;
    document.body.classList.remove('sharing');
    countEl.style.display = 'none';
    pickBtn.textContent = 'Choose what to share';
    setStatus('Not sharing.');
    if (notify) { post({ type: 'state', state: 'stopped' }); }
  }

  function share() {
    if (!navigator.mediaDevices || !navigator.mediaDevices.getDisplayMedia) {
      setStatus('This browser cannot capture the screen.');
      post({ type: 'error', message: 'getDisplayMedia is unavailable in this browser.' });
      return;
    }
    setStatus('Waiting for you to pick a screen…');
    navigator.mediaDevices
      .getDisplayMedia({ video: { frameRate: { ideal: 5, max: 15 } }, audio: false })
      .then(function (captured) {
        stream = captured;
        video.srcObject = captured;
        var played = video.play();
        if (played && played.catch) { played.catch(function () {}); }

        var track = videoTrack();
        // Fires when the user stops sharing from the browser's own control.
        if (track) {
          track.addEventListener('ended', function () { teardown(true); });
        }

        document.body.classList.add('sharing');
        pickBtn.textContent = 'Stop sharing';
        setStatus('Sharing ' + label() + '. Keep this window open.');
        var size = dimensions();
        post({
          type: 'state',
          state: 'sharing',
          label: label(),
          width: size.width,
          height: size.height
        });
      })
      .catch(function (err) {
        setStatus('Screen share was not started.');
        post({ type: 'error', message: (err && err.message) || String(err) });
      });
  }

  /** Draw the current frame, scaled so its long edge is at most maxWidth. */
  function grab(maxWidth) {
    if (!stream) { throw new Error('not sharing'); }
    var w = video.videoWidth;
    var h = video.videoHeight;
    if (!w || !h) {
      throw new Error('the shared surface has not produced a frame yet');
    }
    var scale = maxWidth > 0 && w > maxWidth ? maxWidth / w : 1;
    var canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(w * scale));
    canvas.height = Math.max(1, Math.round(h * scale));
    var ctx = canvas.getContext('2d');
    if (!ctx) { throw new Error('canvas 2d context is unavailable'); }
    ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
    return {
      dataUrl: canvas.toDataURL('image/png'),
      width: canvas.width,
      height: canvas.height
    };
  }

  pickBtn.addEventListener('click', function () {
    if (stream) { teardown(true); } else { share(); }
  });

  window.addEventListener('message', function (event) {
    // Only the app that opened this window may drive it.
    if (event.source !== window.opener) { return; }
    var d = event.data;
    if (!d || d.ns !== NS) { return; }

    if (d.type === 'tick') {
      var remaining = Number(d.remaining) || 0;
      countEl.textContent = remaining > 0 ? String(remaining) : '';
      countEl.style.display = remaining > 0 ? 'flex' : 'none';
      return;
    }

    if (d.type === 'capture') {
      countEl.style.display = 'none';
      try {
        var shot = grab(Number(d.maxWidth) || 0);
        post({
          type: 'captured',
          requestId: d.requestId,
          dataUrl: shot.dataUrl,
          width: shot.width,
          height: shot.height,
          label: label()
        });
        setStatus('Captured ' + shot.width + '\\u00d7' + shot.height + '. Saved to the workspace.');
      } catch (err) {
        post({
          type: 'capture-failed',
          requestId: d.requestId,
          message: (err && err.message) || String(err)
        });
        setStatus('Capture failed.');
      }
      return;
    }

    if (d.type === 'stop') { teardown(true); }
  });

  // Closing the window ends the share; tell the app so its buttons reset.
  window.addEventListener('pagehide', function () {
    post({ type: 'state', state: 'closed' });
  });

  post({ type: 'ready' });
})();
</script>
</body>
</html>`;
}
