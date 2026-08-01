/**
 * The screenshot store: naming, decoding, listing, and pruning.
 *
 * A screenshot is a plain PNG (or JPEG) file in `data/screenshots/`, named for
 * the moment it was taken plus a slug of the shared surface:
 *
 *     screenshot-20260801-161500-screen-1.png
 *
 * The name carries everything a reader needs, so there is no sidecar metadata
 * file and no index to keep in sync — the directory listing *is* the store.
 * That also means the files stay useful to anything that just reads the
 * workspace, not only to this plugin's own code.
 *
 * Every function here takes the store directory as an argument and imports
 * nothing from `@vellumai/plugin-api`. That is deliberate: it keeps the module
 * importable outside the daemon, which is what lets the screenshots skill's
 * helper script reuse this exact code instead of reimplementing the listing
 * order. In-daemon callers pass `getScreenshotsDir()` from `./paths.js`.
 */

import { existsSync, mkdirSync, statSync } from "node:fs";
import { readdir, unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";

/** Largest payload accepted from the app, before base64 decoding. */
export const MAX_IMAGE_BYTES = 32 * 1024 * 1024;

/** Image types the store accepts. Keys are the `data:` MIME type. */
const ACCEPTED_TYPES: Record<string, string> = {
  "image/png": "png",
  "image/jpeg": "jpg",
};

/**
 * Names this module produces. Used to filter the directory listing (so stray
 * files are ignored) and to validate a caller-supplied filename before it is
 * joined onto a path.
 */
const SCREENSHOT_FILENAME_RE =
  /^screenshot-\d{8}-\d{6}(?:-[a-z0-9-]{1,48})?(?:-\d+)?\.(?:png|jpg)$/;

export interface StoredScreenshot {
  filename: string;
  /** Absolute path on disk. */
  path: string;
  sizeBytes: number;
  /**
   * When the shutter fired, as an ISO-8601 string — recovered from the
   * filename stamp, not from the file's mtime. The two are milliseconds apart
   * in normal use, but the stamp is the moment the client reported and it
   * survives the file being copied, restored, or synced, so it is the honest
   * answer to "when was this taken".
   */
  capturedAt: string;
}

export interface DecodedImage {
  bytes: Buffer;
  /** File extension implied by the data URL's MIME type. */
  extension: string;
  mediaType: string;
}

/** Two-digit zero pad. */
function pad(n: number, width = 2): string {
  return String(n).padStart(width, "0");
}

/**
 * `20260801-161500` in local time — sorts chronologically as text, and reads
 * as a wall-clock moment to whoever is browsing the directory.
 */
export function formatStamp(date: Date): string {
  return (
    `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}` +
    `-${pad(date.getHours())}${pad(date.getMinutes())}${pad(date.getSeconds())}`
  );
}

/**
 * Recover the capture moment from a filename's stamp, or null when the name
 * carries no readable one.
 *
 * {@link formatStamp} writes local time, so the stamp is read back as local
 * time. Validity is checked by re-formatting the parsed date and comparing: a
 * nonsense stamp like month 13 would otherwise roll over into a plausible-but
 * -wrong date rather than failing.
 */
export function parseStamp(filename: string): Date | null {
  const match = /^screenshot-(\d{4})(\d{2})(\d{2})-(\d{2})(\d{2})(\d{2})/.exec(
    filename,
  );
  if (!match) {
    return null;
  }
  const [, year, month, day, hour, minute, second] = match;
  const date = new Date(
    Number(year),
    Number(month) - 1,
    Number(day),
    Number(hour),
    Number(minute),
    Number(second),
  );
  const stamp = `${year}${month}${day}-${hour}${minute}${second}`;
  return formatStamp(date) === stamp ? date : null;
}

/**
 * Reduce a display label ("Screen 1", "Chrome — Vellum") to a filename-safe
 * slug. Returns an empty string when nothing usable survives, in which case
 * the label segment is omitted entirely.
 */
export function slugifyLabel(label: string | undefined): string {
  if (!label) {
    return "";
  }
  return label
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48)
    .replace(/-+$/, "");
}

/**
 * Build a filename that does not yet exist in `dir`, appending `-2`, `-3`, …
 * when several captures land in the same second.
 */
export function buildFilename(
  dir: string,
  date: Date,
  label: string | undefined,
  extension: string,
): string {
  const slug = slugifyLabel(label);
  const base = `screenshot-${formatStamp(date)}${slug ? `-${slug}` : ""}`;
  let candidate = `${base}.${extension}`;
  for (let n = 2; existsSync(join(dir, candidate)); n++) {
    candidate = `${base}-${n}.${extension}`;
  }
  return candidate;
}

/** True when a caller-supplied name is one of ours and safe to join onto a path. */
export function isSafeScreenshotFilename(name: string): boolean {
  return SCREENSHOT_FILENAME_RE.test(name);
}

/**
 * Decode a `data:image/png;base64,…` URL into bytes.
 *
 * Throws on an unsupported MIME type, malformed base64, or a payload over
 * {@link MAX_IMAGE_BYTES} — the caller turns those into 4xx responses.
 */
export function decodeDataUrl(dataUrl: unknown): DecodedImage {
  if (typeof dataUrl !== "string") {
    throw new Error("dataUrl must be a string");
  }
  if (dataUrl.length > MAX_IMAGE_BYTES) {
    throw new Error(
      `image exceeds the ${Math.round(MAX_IMAGE_BYTES / 1024 / 1024)}MB limit`,
    );
  }
  const match = /^data:([a-z]+\/[a-z0-9.+-]+);base64,(.*)$/is.exec(dataUrl);
  if (!match) {
    throw new Error("dataUrl must be a base64 data URL");
  }
  const mediaType = match[1].toLowerCase();
  const extension = ACCEPTED_TYPES[mediaType];
  if (!extension) {
    throw new Error(`unsupported image type: ${mediaType}`);
  }
  const bytes = Buffer.from(match[2], "base64");
  if (bytes.byteLength === 0) {
    throw new Error("decoded image is empty");
  }
  return { bytes, extension, mediaType };
}

/** List stored screenshots in `dir`, newest first. */
export async function listScreenshots(
  dir: string,
  limit?: number,
): Promise<StoredScreenshot[]> {
  let entries: string[];
  try {
    entries = await readdir(dir);
  } catch {
    // No directory yet — nothing has been captured.
    return [];
  }

  const found: StoredScreenshot[] = [];
  for (const filename of entries) {
    if (!isSafeScreenshotFilename(filename)) {
      continue;
    }
    const path = join(dir, filename);
    try {
      const stat = statSync(path);
      if (!stat.isFile()) {
        continue;
      }
      found.push({
        filename,
        path,
        sizeBytes: stat.size,
        // The stamp is the reported shutter time; mtime is only a fallback for
        // a name that somehow passed validation without one.
        capturedAt: (parseStamp(filename) ?? stat.mtime).toISOString(),
      });
    } catch {
      // Raced with a delete; skip it.
    }
  }

  // The timestamp prefix makes the name a chronological key, so a plain
  // descending sort on it is the newest-first order.
  found.sort((a, b) => b.filename.localeCompare(a.filename));
  return typeof limit === "number" ? found.slice(0, Math.max(0, limit)) : found;
}

/**
 * Write a decoded capture into the store and return its record. Creates `dir`
 * if the first capture arrives before anything else has.
 */
export async function saveScreenshot(options: {
  dir: string;
  image: DecodedImage;
  capturedAt: Date;
  label?: string;
}): Promise<StoredScreenshot> {
  const dir = options.dir;
  mkdirSync(dir, { recursive: true });
  const filename = buildFilename(
    dir,
    options.capturedAt,
    options.label,
    options.image.extension,
  );
  const path = join(dir, filename);
  await writeFile(path, options.image.bytes);
  return {
    filename,
    path,
    sizeBytes: options.image.bytes.byteLength,
    capturedAt: options.capturedAt.toISOString(),
  };
}

/**
 * Delete the oldest screenshots beyond `retainCount`, so a long-running
 * workspace does not accumulate captures forever. Returns the names removed.
 */
export async function pruneScreenshots(
  dir: string,
  retainCount: number,
): Promise<string[]> {
  const all = await listScreenshots(dir);
  const stale = all.slice(Math.max(0, retainCount));
  const removed: string[] = [];
  for (const entry of stale) {
    try {
      await unlink(entry.path);
      removed.push(entry.filename);
    } catch {
      // Already gone, or not ours to delete. Not worth failing the save over.
    }
  }
  return removed;
}
