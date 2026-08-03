# screen-share

A Vellum assistant plugin that ships an app with two buttons:

- **Share screen** — opens the browser's own screen picker, exactly like sharing
  into Google Meet. You choose a screen, window, or tab.
- **Take screenshot** — counts down from 5, grabs a single frame of whatever you
  are sharing, and saves it as a PNG in your assistant's workspace.

The difference from Meet is what happens in between: nothing. No video is
streamed to the assistant, and no frames leave the browser until you press the
second button. The only thing that ever reaches the workspace is a still you
asked for.

While a share is live the first button becomes **Stop sharing**, so the whole
surface stays at two buttons.

## Install

```
assistant plugins install https://github.com/vellum-ai/screenshare
```

Then open the **screen-share** app from the workspace panel.

## What's in the plugin

| Surface                            | What it does                                                    |
| ---------------------------------- | --------------------------------------------------------------- |
| `apps/screen-share/`               | The two-button UI, compiled from `src/` to `dist/` by the host   |
| `routes/screenshots.ts`            | `POST` saves a captured frame; `GET` lists what's stored         |
| `routes/settings.ts`               | Serves the `config.json` values the app needs at runtime         |
| `tools/screen_share_screenshot.ts` | Lets the assistant actually *look* at a screenshot you took     |
| `hooks/init.ts`                    | Creates the screenshot directory on boot                         |

### Where screenshots go

`<workspaceDir>/plugins/screen-share/data/screenshots/`, named for when they
were taken and what was shared:

```
screenshot-20260801-161500-screen-1.png
screenshot-20260801-162238-chrome-vellum-docs.png
```

The filename carries everything, so there is no sidecar metadata and no index to
fall out of sync — the directory listing is the store. Per the plugin contract
all durable state lives in `data/`, so uninstalling the plugin takes the
screenshots with it.

### Getting the assistant to look at one

Saving a file into the workspace does not put it in front of the model, so the
plugin ships one tool for that. Ask your assistant something like "what's on my
screen?" or "read the error in the screenshot I just took" and it will call
`screen_share_screenshot`, which returns the image as a content block a
vision-capable model can see. With no argument it returns the most recent
capture; it also reports the names of other recent ones so the assistant can ask
for a specific screenshot.

## Configuration

`config.json` at the plugin root. Edit it in place — it is a preserved entry, so
your changes survive upgrades.

| Key                  | Default | Meaning                                                           |
| -------------------- | ------- | ----------------------------------------------------------------- |
| `countdownSeconds`   | `5`     | Seconds before the shutter. `0` captures immediately; max `60`.    |
| `maxWidth`           | `1920`  | Screenshots wider than this are scaled down before being saved.   |
| `retainCount`        | `200`   | How many screenshots to keep; older ones are pruned after a save. |
| `localCaptureServer` | `false` | Enables screen capture on a local workspace. See below.           |

Every value is clamped to a sane range and falls back to its default if it is
missing or malformed, so a bad edit degrades rather than breaking capture.

### Turning on capture: `localCaptureServer`

Out of the box the **Share screen** button is disabled and the app explains why:
the workspace panel renders apps with an opaque origin, and browsers refuse to
open the screen picker for one. The app cannot fix that by itself.

Setting `localCaptureServer: true` works around it. The plugin binds a small
listener on loopback and serves the capture page from it, so the window the app
opens has a real origin and the picker works:

```json
{ "localCaptureServer": true }
```

Restart the assistant afterwards — the listener starts in the `init` hook.

**It only works when your browser and your assistant are on the same machine.**
That covers a local or desktop install; it does nothing for a remote workspace,
where the loopback address means the wrong machine. Leave it off there.

It is off by default because a plugin should not open a listening socket for
someone who did not ask for one. When it is on, the exposure is kept narrow:
bound to `127.0.0.1` on an ephemeral port, serving exactly one static page behind
a token minted per boot, with no endpoint that accepts data — captures still
travel the app's normal authenticated route, so nothing here can write to your
workspace. The token matters because any local program can reach a loopback port:
without it, another page could open the capture page and receive your captures by
being the window's opener.

The proper fix is for the host to serve app documents from a real URL instead of
`srcdoc`, at which point this flag stops being necessary and the app captures
in-frame. Until then this is the way to run it.

## Development

The host's plugin source watcher compiles `apps/screen-share/src/` into a sibling
`dist/` on change — there is no build step to run, and `dist/` is not tracked.
The bundler is esbuild with `react`/`react-dom` aliased onto `preact/compat`; the
entry point is `src/main.tsx` and `src/index.html` is the shell.

`apps/screen-share/tsconfig.json` mirrors the host's compiler flags so editors and
`tsc --noEmit` agree with the real build.
