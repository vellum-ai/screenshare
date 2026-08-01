/**
 * `screen_share_screenshot` — read a screenshot the user captured with the
 * Screen Share app.
 *
 * The app writes PNGs into the workspace but nothing puts them in front of the
 * model; this is what closes that loop. It returns the image as a content block
 * so a vision-capable model actually sees the pixels, alongside the names of
 * other recent captures so the model can ask for a specific one.
 *
 * Read-only, hence `low` risk: at the default risk tolerance it runs without an
 * approval prompt, which is what makes "look at my screenshot" feel immediate.
 */

import { readFile } from "node:fs/promises";
import { join } from "node:path";

import type { ToolContext, ToolExecutionResult } from "@vellumai/plugin-api";

import { getScreenshotsDir } from "../src/paths.js";
import {
  isSafeScreenshotFilename,
  listScreenshots,
} from "../src/screenshots.js";

/** How many other filenames to name in the text result. */
const RECENT_LISTED = 10;

/** Map a stored file's extension onto the media type for its content block. */
function mediaTypeFor(filename: string): string {
  return filename.endsWith(".jpg") ? "image/jpeg" : "image/png";
}

function formatSize(bytes: number): string {
  return bytes >= 1024 * 1024
    ? `${(bytes / 1024 / 1024).toFixed(1)}MB`
    : `${Math.max(1, Math.round(bytes / 1024))}KB`;
}

export default {
  description:
    "Look at a screenshot the user captured with the Screen Share app. The app's " +
    '"Take screenshot" button saves a still of the screen the user is sharing into ' +
    "the workspace; this reads one back as an image you can see. Call it when the " +
    "user refers to their screen, to what they are looking at, to a screenshot they " +
    "just took, or asks you to read, review, or debug something they shared " +
    "visually. Returns the most recent screenshot unless a filename is given, plus " +
    "the names of other recent captures.",
  defaultRiskLevel: "low" as const,
  input_schema: {
    type: "object",
    properties: {
      filename: {
        type: "string",
        description:
          "Which screenshot to read, e.g. screenshot-20260801-161500-screen-1.png. " +
          "Omit to get the most recent one. Names come from a previous call to this tool.",
      },
    },
    required: [],
  },
  async execute(
    input: Record<string, unknown>,
    _ctx: ToolContext,
  ): Promise<ToolExecutionResult> {
    const requested = input.filename;
    const stored = await listScreenshots();

    if (stored.length === 0) {
      return {
        content:
          "No screenshots have been captured yet. Open the Screen Share app, click " +
          '"Share screen" to pick a screen or window, then "Take screenshot" to save ' +
          `one. They are stored in ${getScreenshotsDir()}.`,
        isError: false,
      };
    }

    let target = stored[0];
    if (typeof requested === "string" && requested.trim().length > 0) {
      const name = requested.trim();
      if (!isSafeScreenshotFilename(name)) {
        return {
          content: `error: "${name}" is not a screenshot filename produced by this plugin.`,
          isError: true,
        };
      }
      const match = stored.find((entry) => entry.filename === name);
      if (!match) {
        return {
          content:
            `error: no screenshot named ${name}. Available: ` +
            stored
              .slice(0, RECENT_LISTED)
              .map((entry) => entry.filename)
              .join(", "),
          isError: true,
        };
      }
      target = match;
    }

    let bytes: Buffer;
    try {
      bytes = await readFile(join(getScreenshotsDir(), target.filename));
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      return {
        content: `error: could not read ${target.filename}: ${message}`,
        isError: true,
      };
    }

    const others = stored
      .filter((entry) => entry.filename !== target.filename)
      .slice(0, RECENT_LISTED)
      .map((entry) => entry.filename);

    const lines = [
      `${target.filename} — captured ${target.capturedAt}, ${formatSize(target.sizeBytes)}.`,
      `Saved at ${target.path}.`,
      `${stored.length} screenshot${stored.length === 1 ? "" : "s"} stored in total.`,
    ];
    if (others.length > 0) {
      lines.push(`Other recent captures: ${others.join(", ")}.`);
    }

    return {
      content: lines.join("\n"),
      isError: false,
      contentBlocks: [
        {
          type: "image",
          source: {
            type: "base64",
            media_type: mediaTypeFor(target.filename),
            data: bytes.toString("base64"),
            filename: target.filename,
          },
        },
      ],
    };
  },
};
