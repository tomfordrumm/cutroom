import { Resolver } from "node:dns/promises";
import https from "node:https";
import { BlockList, isIP } from "node:net";

const denied = new BlockList();
for (const subnet of [
  "0.0.0.0/8", "10.0.0.0/8", "100.64.0.0/10", "127.0.0.0/8", "169.254.0.0/16",
  "172.16.0.0/12", "192.0.0.0/24", "192.0.2.0/24", "192.88.99.0/24", "192.168.0.0/16",
  "198.18.0.0/15", "198.51.100.0/24", "203.0.113.0/24", "224.0.0.0/3", "168.63.129.16/32",
  "2001::/23", "2001:db8::/32", "2002::/16", "3fff::/20",
]) {
  const [addr, bits] = subnet.split("/");
  denied.addSubnet(addr, Number(bits), isIP(addr) === 6 ? "ipv6" : "ipv4");
}
const unicast = new BlockList();
unicast.addSubnet("2000::", 3, "ipv6");

export function publicAddress(ip) {
  if (isIP(ip) === 4) return !denied.check(ip);
  return isIP(ip) === 6 && unicast.check(ip, "ipv6") && !denied.check(ip, "ipv6");
}

function safeUrl(value, base) {
  if (typeof value !== "string" || !value.trim() || value.length > 8192) throw new Error("URL");
  const url = new URL(value, base);
  if (url.protocol !== "https:" || url.port || url.username || url.password) throw new Error("HTTPS only");
  url.hash = "";
  return url;
}

function isInstagramPost(url) {
  return /^(?:www\.|m\.)?instagram\.com$/i.test(url.hostname)
    && /^\/(?:[\w.]{1,30}\/)?(?:reels?|p)\/[\w-]+\/?$/.test(url.pathname);
}

// No OS search suffix, cookies, proxy, auth or recycled sockets. Check the
// complete A/AAAA answer then pass only that answer to the TLS connection.
async function resolvePublic(host, signal) {
  const literal = host.replace(/^\[|\]$/g, "");
  if (isIP(literal)) {
    if (!publicAddress(literal)) throw new Error("Address");
    return [literal];
  }
  if (!host.includes(".") || /\.(localhost|local|internal|home|lan|arpa)\.?$/i.test(host)) throw new Error("Host");
  const resolver = new Resolver({ timeout: 3000, tries: 2 });
  const cancel = () => resolver.cancel();
  signal.addEventListener("abort", cancel, { once: true });
  try {
    const optional = error => {
      if (!["ENODATA", "ENOTFOUND"].includes(error.code)) throw error;
      return [];
    };
    const addresses = (await Promise.all([resolver.resolve4(host).catch(optional), resolver.resolve6(host).catch(optional)])).flat();
    if (!addresses.length || !addresses.every(publicAddress)) throw new Error("Address");
    return addresses;
  } finally {
    signal.removeEventListener("abort", cancel);
  }
}

async function request(url, signal) {
  signal.throwIfAborted();
  const addresses = await resolvePublic(url.hostname, signal);
  const records = addresses.map(address => ({ address, family: isIP(address) }));
  return new Promise((resolve, reject) => {
    https.get(url, {
      signal, agent: false, rejectUnauthorized: true, maxHeaderSize: 32768,
      headers: { "accept-encoding": "identity", "user-agent": "Cutroom/1.0" },
      lookup(host, options, done) {
        if (host !== url.hostname) return done(new Error("Host changed"));
        if (options.all) return done(null, records);
        done(null, records[0].address, records[0].family);
      },
    }, resolve).on("error", reject);
  });
}

// Read explicit Open Graph / Twitter video fields only. Never run a script,
// inspect player state, try private endpoints or follow a sign-in flow.
export function reelVideo(html) {
  const tags = /<!--|<script\b|<meta\s[^<>]{1,16384}>/gi;
  for (let match; (match = tags.exec(html));) {
    const tag = match[0];
    if (!/^<meta/i.test(tag)) {
      const end = tag === "<!--" ? /-->/g : /<\/script\s*>/gi;
      end.lastIndex = tags.lastIndex;
      if (!end.exec(html)) break;
      tags.lastIndex = end.lastIndex;
      continue;
    }
    const attrs = Object.create(null);
    for (const [, key, value] of tag.matchAll(/\s([\w:-]+)\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/g)) {
      attrs[key.toLowerCase()] = /^["']/.test(value) ? value.slice(1, -1) : value;
    }
    if (!/^(og:video(?::secure_url|:url)?|twitter:player:stream)$/i.test(attrs.property ?? attrs.name)) continue;
    if (/^https:\/\//i.test(attrs.content)) return attrs.content.replace(/&(?:amp|#38|#x26);/gi, "&");
  }
  return null;
}

async function readPage(response) {
  const chunks = [];
  let size = 0;
  for await (const chunk of response) {
    if ((size += chunk.length) > 2 * 1024 * 1024) throw new Error("Page too large");
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString("utf8");
}

export async function downloadReference(value, save) {
  const signal = AbortSignal.timeout(45_000);
  let url = safeUrl(value), fromPage = false;
  for (let hop = 0; hop <= 5; hop++) {
    const response = await request(url, signal);
    try {
      const { statusCode, headers } = response;
      if ([301, 302, 303, 307, 308].includes(statusCode)) {
        url = safeUrl(headers.location, url);
        continue;
      }
      if (statusCode !== 200 || (headers["content-encoding"] ?? "identity") !== "identity") throw new Error("Unavailable");
      const type = (headers["content-type"] ?? "").split(";")[0].trim().toLowerCase();
      if (type === "text/html" && !fromPage && isInstagramPost(url)) {
        url = safeUrl(reelVideo(await readPage(response)));
        fromPage = true;
        continue;
      }
      if (type && !/^(?:video\/[\w.+-]+|application\/(?:octet-stream|mp4|x-matroska))$/.test(type)) throw new Error("Not video");
      await save(response);
      return fromPage ? "Instagram Reels" : "Видео по ссылке";
    } finally {
      response.destroy();
    }
  }
  throw new Error("Too many redirects");
}
