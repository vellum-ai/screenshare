/**
 * The capture page, served by the plugin's local capture server.
 *
 * This is the whole trick behind demo mode: the page is *navigated to* over
 * `http://127.0.0.1:<port>`, so the document has a real origin and the browser
 * will open the screen picker for it. A window written into with `document.write`
 * inherits its opener's opaque origin instead, which the picker refuses
 * ("Invalid security origin") — measured, see `apps/screen-share/src/capture.ts`.
 *
 * It talks to the app over the same `postMessage` protocol the app already
 * drives: the app owns the countdown and both buttons, this page owns the picker
 * and the `MediaStream` and hands back a PNG when asked. The script is inline and
 * dependency-free because the server hands it over as one static string.
 *
 * The page never posts to anything but its opener, and the server gates it behind
 * a per-boot token, so a page that does not know the token cannot open it and sit
 * on the receiving end of a capture.
 */

/** Message namespace shared with the app's `PopupCapturer`. */
export const CAPTURE_NS = "vellum-screen-share";

/**
 * Build the capture page. `ns` is a module constant rather than anything
 * caller-supplied, and is interpolated as a JSON string literal.
 */
export function buildCapturePage(ns: string = CAPTURE_NS): string {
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
    min-height: 100vh;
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
  .orphan { color: #fda29b; }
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

  function setStatus(text, bad) {
    statusEl.textContent = text;
    statusEl.className = bad ? 'orphan' : '';
  }

  // Opened directly rather than by the app: there is nothing to hand captures
  // back to, so do not offer to capture at all.
  if (!window.opener || window.opener.closed) {
    pickBtn.disabled = true;
    setStatus('Open this from the Screen Share app — it has no app to send captures to.', true);
    return;
  }

  function post(message) {
    message.ns = NS;
    try {
      if (window.opener && !window.opener.closed) {
        // The app frame has an opaque origin, so it cannot be named as a
        // target. The server's token gate is what keeps this page from being
        // opened by anything but the app.
        window.opener.postMessage(message, '*');
      }
    } catch (e) {
      /* opener went away mid-post; nothing useful to do here. */
    }
  }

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
      setStatus('This browser cannot capture the screen.', true);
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
        setStatus('Screen share was not started.', true);
        post({ type: 'error', message: (err && err.message) || String(err) });
      });
  }

  /** Draw the current frame, scaled so its width is at most maxWidth. */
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
        setStatus('Capture failed.', true);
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
