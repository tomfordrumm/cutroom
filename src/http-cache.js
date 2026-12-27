// What the browser need not download again, and what it downloads smaller.
//
//   JSON answers     an ETag: a poll whose answer has not changed gets 304
//                    without a body; the rest is compressed
//   interface files  names under assets/ carry a hash of their content, so the
//                    browser keeps them; text files are compressed once
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import { brotliCompress, constants, gzip } from "node:zlib";

const brotli = promisify(brotliCompress);
const zip = promisify(gzip);
/** Smaller answers fit in a packet as they are. */
const MIN_BYTES = 1400;
const COMPRESSIBLE = new Set([".js", ".css", ".html", ".svg", ".json", ".txt", ".map"]);

/** The best encoding the browser takes: "br", "gzip" or null. */
export function encodingFor(accept) {
  const offered = new Map(String(accept ?? "").toLowerCase().split(",").map((part) => {
    const [name, ...params] = part.trim().split(";");
    const q = params.map((p) => /^\s*q=([\d.]+)/.exec(p)?.[1]).find((v) => v !== undefined);
    return [name.trim(), q === undefined ? 1 : Number(q)];
  }));
  return ["br", "gzip"].find((name) => (offered.get(name) ?? 0) > 0) ?? null;
}

/** Does If-None-Match name this tag? Weak and strong forms of a tag are the same answer here. */
export function matches(header, etag) {
  if (!header) return false;
  const bare = (tag) => tag.trim().replace(/^W\//, "");
  return header.trim() === "*" || header.split(",").some((tag) => bare(tag) === bare(etag));
}

/** A JSON answer to a GET: { status, headers, body } — 304, compressed or plain. */
export async function jsonAnswer(headers, text) {
  const etag = `W/"${createHash("sha1").update(text).digest("base64url")}"`;
  const common = { etag, "cache-control": "private, no-cache", vary: "accept-encoding" };
  if (matches(headers["if-none-match"], etag)) return { status: 304, headers: common, body: null };
  const encoding = text.length < MIN_BYTES ? null : encodingFor(headers["accept-encoding"]);
  if (!encoding) return { status: 200, headers: common, body: text };
  // Answers are made anew each time: quick settings, not the smallest result.
  const body = encoding === "br" ? await brotli(text, { params: { [constants.BROTLI_PARAM_QUALITY]: 4 } }) : await zip(text, { level: 5 });
  return { status: 200, headers: { ...common, "content-encoding": encoding }, body };
}

export const fileTag = (info) => `"${info.size.toString(36)}-${Math.round(info.mtimeMs).toString(36)}"`;

const compressed = new Map();
/** An interface file compressed for this browser: { encoding, body }, or null to send it as it is. */
export async function compressedFile(file, info, accept) {
  if (!COMPRESSIBLE.has(path.extname(file).toLowerCase()) || info.size < MIN_BYTES) return null;
  const encoding = encodingFor(accept);
  if (!encoding) return null;
  const key = `${encoding} ${file}`;
  const tag = fileTag(info);
  let entry = compressed.get(key);
  if (entry?.tag !== tag) {
    const body = readFile(file).then((data) => (encoding === "br"
      ? brotli(data, { params: { [constants.BROTLI_PARAM_QUALITY]: 9, [constants.BROTLI_PARAM_SIZE_HINT]: data.length } })
      : zip(data, { level: 9 })));
    entry = { tag, body };
    compressed.set(key, entry);
    body.catch(() => compressed.delete(key));
  }
  return { encoding, body: await entry.body };
}
