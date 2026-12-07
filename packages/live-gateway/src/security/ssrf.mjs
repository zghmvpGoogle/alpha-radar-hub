/**
 * DNS-level SSRF Protection Guard & Safe HTTP Fetcher.
 *
 * Strictly enforces:
 * - Only `http:` and `https:` protocols
 * - No embedded URL credentials
 * - Blocks localhost, .local, .internal, metadata hostnames
 * - Resolves real A/AAAA DNS records via `node:dns/promises` and rejects ANY private,
 *   loopback, link-local, CGNAT, cloud metadata, multicast, reserved, or IPv4-mapped IPv6 address
 * - Manual redirect following (max 5 hops) with full SSRF re-validation on every hop
 * - Hard response body cap (default 2 MB) and hard timeout cap (max 10s)
 */

import dns from 'node:dns/promises';
import net from 'node:net';

export const DEFAULT_MAX_BYTES = 2 * 1024 * 1024; // 2 MB
export const DEFAULT_TIMEOUT_MS = 10_000; // 10 seconds
export const MAX_TIMEOUT_MS = 10_000;
export const DEFAULT_MAX_REDIRECTS = 5;

export class SsrfError extends Error {
  constructor(message, code = 'SSRF_BLOCKED', details = {}) {
    super(message);
    this.name = 'SsrfError';
    this.code = code;
    this.statusCode = 403;
    this.details = details;
  }
}

const BLOCKED_HOSTNAMES = new Set([
  'localhost',
  'localhost.localdomain',
  'ip6-localhost',
  'ip6-loopback',
  'metadata.google.internal',
  'metadata.goog',
  'metadata',
  'instance-data',
]);

const BLOCKED_HOSTNAME_SUFFIXES = [
  '.localhost',
  '.local',
  '.localdomain',
  '.internal',
  '.home.arpa',
];

function parseIpv4ToUint32(ip) {
  const parts = ip.split('.');
  if (parts.length !== 4) return null;
  let value = 0;
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return null;
    const n = Number(part);
    if (!Number.isInteger(n) || n < 0 || n > 255) return null;
    value = ((value << 8) | n) >>> 0;
  }
  return value;
}

function ipv4InCidr(ipUint32, baseIp, prefixLen) {
  const baseUint32 = parseIpv4ToUint32(baseIp);
  if (baseUint32 === null) return false;
  const mask = prefixLen === 0 ? 0 : (~0 << (32 - prefixLen)) >>> 0;
  return (ipUint32 & mask) === (baseUint32 & mask);
}

const BLOCKED_IPV4_CIDRS = [
  ['0.0.0.0', 8],         // Current network / unspecified
  ['10.0.0.0', 8],        // Private RFC1918
  ['100.64.0.0', 10],     // CGNAT / Shared address space RFC6598
  ['127.0.0.0', 8],       // Loopback
  ['169.254.0.0', 16],    // Link-local & Cloud Metadata (169.254.169.254)
  ['172.16.0.0', 12],     // Private RFC1918
  ['192.0.0.0', 24],      // IETF Protocol Assignments
  ['192.0.2.0', 24],      // TEST-NET-1
  ['192.88.99.0', 24],    // 6to4 Relay Anycast
  ['192.168.0.0', 16],    // Private RFC1918
  ['198.51.100.0', 24],   // TEST-NET-2
  ['203.0.113.0', 24],    // TEST-NET-3
  ['224.0.0.0', 4],       // Multicast
  ['240.0.0.0', 4],       // Reserved & Broadcast 255.255.255.255
];

// RFC 2544 benchmarking range (198.18.0.0/15) is commonly used by macOS TUN Fake-IP
// outbound proxies (Clash/Surge/Mihomo) for public domains. We block it as a direct
// literal IP URL, while permitting it only when returned by system DNS for public hostnames.
const FAKE_IP_TUN_CIDR = ['198.18.0.0', 15];

export function isBlockedIpv4(ip, { allowFakeIpTun = false } = {}) {
  const ipUint32 = parseIpv4ToUint32(ip);
  if (ipUint32 === null) return true;
  if (!allowFakeIpTun && ipv4InCidr(ipUint32, FAKE_IP_TUN_CIDR[0], FAKE_IP_TUN_CIDR[1])) {
    return true;
  }
  return BLOCKED_IPV4_CIDRS.some(([base, prefix]) => ipv4InCidr(ipUint32, base, prefix));
}

/**
 * Expand any valid IPv6 address (including compressed `::` and dotted IPv4 tail
 * such as `::ffff:127.0.0.1`) into an array of 8 16-bit unsigned integers.
 */
export function expandIpv6ToWords(rawIp) {
  let ip = String(rawIp || '').trim().toLowerCase();
  if (ip.startsWith('[') && ip.endsWith(']')) {
    ip = ip.slice(1, -1);
  }
  const zoneIdx = ip.indexOf('%');
  if (zoneIdx !== -1) {
    ip = ip.slice(0, zoneIdx);
  }

  // Convert trailing IPv4 dotted quad if present (e.g. ::ffff:127.0.0.1)
  const lastColon = ip.lastIndexOf(':');
  if (lastColon !== -1 && ip.slice(lastColon + 1).includes('.')) {
    const v4Str = ip.slice(lastColon + 1);
    const v4 = parseIpv4ToUint32(v4Str);
    if (v4 === null) return null;
    const hi = ((v4 >>> 16) & 0xffff).toString(16);
    const lo = (v4 & 0xffff).toString(16);
    ip = `${ip.slice(0, lastColon + 1)}${hi}:${lo}`;
  }

  const doubleColonParts = ip.split('::');
  if (doubleColonParts.length > 2) return null;

  const left = doubleColonParts[0] ? doubleColonParts[0].split(':').filter(Boolean) : [];
  const right =
    doubleColonParts.length === 2 && doubleColonParts[1]
      ? doubleColonParts[1].split(':').filter(Boolean)
      : [];

  let wordsStr;
  if (doubleColonParts.length === 2) {
    const missing = 8 - (left.length + right.length);
    if (missing < 1) return null;
    wordsStr = [...left, ...Array(missing).fill('0'), ...right];
  } else {
    if (left.length !== 8) return null;
    wordsStr = left;
  }

  const words = [];
  for (const w of wordsStr) {
    if (!/^[0-9a-f]{1,4}$/.test(w)) return null;
    words.push(Number.parseInt(w, 16));
  }
  return words;
}

export function isBlockedIpv6(rawIp) {
  const words = expandIpv6ToWords(rawIp);
  if (!words || words.length !== 8) return true;

  const isAllZero = words.every((w) => w === 0);
  if (isAllZero) return true; // :: unspecified

  const isLoopback = words.slice(0, 7).every((w) => w === 0) && words[7] === 1;
  if (isLoopback) return true; // ::1

  // IPv4-mapped IPv6 ::ffff:0:0/96 -> extract embedded IPv4 and check IPv4 rules
  const isV4Mapped =
    words[0] === 0 &&
    words[1] === 0 &&
    words[2] === 0 &&
    words[3] === 0 &&
    words[4] === 0 &&
    words[5] === 0xffff;
  if (isV4Mapped) {
    const v4 = `${(words[6] >>> 8) & 0xff}.${words[6] & 0xff}.${(words[7] >>> 8) & 0xff}.${words[7] & 0xff}`;
    return isBlockedIpv4(v4);
  }

  // IPv4-translated / SIIT ::ffff:0:0:0/96
  const isV4Translated =
    words[0] === 0 &&
    words[1] === 0 &&
    words[2] === 0 &&
    words[3] === 0 &&
    words[4] === 0xffff &&
    words[5] === 0;
  if (isV4Translated) {
    const v4 = `${(words[6] >>> 8) & 0xff}.${words[6] & 0xff}.${(words[7] >>> 8) & 0xff}.${words[7] & 0xff}`;
    return isBlockedIpv4(v4);
  }

  // IPv4-compatible ::0:0/96 (deprecated, still dangerous)
  const isV4Compat = words.slice(0, 6).every((w) => w === 0);
  if (isV4Compat) return true;

  // NAT64 well-known prefix 64:ff9b::/96 and 64:ff9b:1::/48
  if (words[0] === 0x0064 && words[1] === 0xff9b) {
    const v4 = `${(words[6] >>> 8) & 0xff}.${words[6] & 0xff}.${(words[7] >>> 8) & 0xff}.${words[7] & 0xff}`;
    if (words[2] === 1 || isBlockedIpv4(v4)) return true;
  }

  // Unique Local Addresses fc00::/7 (fc00..fdff)
  if ((words[0] & 0xfe00) === 0xfc00) return true;

  // Link-Local fe80::/10 (fe80..febf)
  if ((words[0] & 0xffc0) === 0xfe80) return true;

  // Site-Local fec0::/10 (deprecated)
  if ((words[0] & 0xffc0) === 0xfec0) return true;

  // Multicast ff00::/8
  if ((words[0] & 0xff00) === 0xff00) return true;

  // Discard-only 0100::/64
  if (words[0] === 0x0100 && words[1] === 0 && words[2] === 0 && words[3] === 0) return true;

  // Documentation 2001:db8::/32
  if (words[0] === 0x2001 && words[1] === 0x0db8) return true;

  // 6to4 2002::/16 carrying embedded IPv4
  if (words[0] === 0x2002) {
    const v4 = `${(words[1] >>> 8) & 0xff}.${words[1] & 0xff}.${(words[2] >>> 8) & 0xff}.${words[2] & 0xff}`;
    if (isBlockedIpv4(v4)) return true;
  }

  return false;
}

export function isBlockedIp(rawIp, options = {}) {
  const cleaned = String(rawIp || '')
    .trim()
    .replace(/^\[|\]$/g, '')
    .split('%')[0];
  const ipType = net.isIP(cleaned);
  if (ipType === 4) return isBlockedIpv4(cleaned, options);
  if (ipType === 6) return isBlockedIpv6(cleaned);
  return true;
}

export function isBlockedHostname(hostname) {
  const host = String(hostname || '').trim().toLowerCase().replace(/\.+$/, '');
  if (!host) return true;
  if (BLOCKED_HOSTNAMES.has(host)) return true;
  if (BLOCKED_HOSTNAME_SUFFIXES.some((suffix) => host.endsWith(suffix))) return true;
  // Block single-label internal hostnames (e.g. http://intranet or http://redis) unless it's a literal IP checked separately
  if (!host.includes('.') && !host.includes(':')) return true;
  return false;
}

/**
 * Synchronous syntactic + literal IP SSRF check (does not perform DNS lookup).
 * Useful as a fast first-pass barrier before cache lookups or async DNS resolution.
 */
export function assertUrlSyntaxSafe(rawUrl) {
  let parsed;
  try {
    parsed = new URL(String(rawUrl || '').trim());
  } catch {
    throw new SsrfError('Invalid URL format', 'INVALID_URL', { url: String(rawUrl || '') });
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new SsrfError(
      `Unsupported URL protocol "${parsed.protocol}". Only http: and https: are allowed.`,
      'UNSUPPORTED_PROTOCOL',
      { protocol: parsed.protocol },
    );
  }

  if (parsed.username || parsed.password) {
    throw new SsrfError('URLs with embedded credentials are not allowed.', 'CREDENTIALS_BLOCKED');
  }

  const rawHost = parsed.hostname;
  const unbracketed = rawHost.replace(/^\[|\]$/g, '');

  // Check numeric / hex / octal / shorthand IP literals (URL parser normalizes many to IPv4)
  const ipKind = net.isIP(unbracketed);
  if (ipKind !== 0) {
    if (isBlockedIp(unbracketed)) {
      throw new SsrfError(
        `Access to private or reserved IP address "${unbracketed}" is blocked.`,
        'SSRF_BLOCKED',
        { host: unbracketed },
      );
    }
    return { parsed, isLiteralIp: true, literalIp: unbracketed };
  }

  if (isBlockedHostname(unbracketed)) {
    throw new SsrfError(
      `Access to internal or blocked hostname "${unbracketed}" is denied.`,
      'SSRF_BLOCKED',
      { host: unbracketed },
    );
  }

  return { parsed, isLiteralIp: false, literalIp: null };
}

/**
 * Full async DNS-level SSRF guard.
 * Resolves all A and AAAA records and rejects if ANY resolved IP falls into a private/reserved range.
 */
export async function assertSafeUrl(rawUrl, options = {}) {
  const { parsed, isLiteralIp, literalIp } = assertUrlSyntaxSafe(rawUrl);

  if (isLiteralIp) {
    return {
      url: parsed.toString(),
      parsed,
      resolvedIps: [literalIp],
    };
  }

  const dnsLookup =
    options.dnsLookup ||
    ((hostname) => dns.lookup(hostname, { all: true, verbatim: true }));

  let records;
  try {
    records = await dnsLookup(parsed.hostname);
  } catch (err) {
    throw new SsrfError(
      `DNS resolution failed for "${parsed.hostname}": ${err.message}`,
      'DNS_RESOLUTION_FAILED',
      { host: parsed.hostname },
    );
  }

  const normalizedRecords = Array.isArray(records) ? records : [records];
  const ips = normalizedRecords
    .map((r) => (typeof r === 'string' ? r : r?.address))
    .filter(Boolean);

  if (ips.length === 0) {
    throw new SsrfError(
      `DNS returned zero IP records for "${parsed.hostname}".`,
      'DNS_EMPTY',
      { host: parsed.hostname },
    );
  }

  const allowFakeIpTun = options.allowFakeIpTun !== false;
  for (const ip of ips) {
    if (isBlockedIp(ip, { allowFakeIpTun })) {
      throw new SsrfError(
        `Hostname "${parsed.hostname}" resolved to blocked private/reserved IP "${ip}".`,
        'SSRF_BLOCKED',
        { host: parsed.hostname, ip },
      );
    }
  }

  return {
    url: parsed.toString(),
    parsed,
    resolvedIps: ips,
  };
}

/**
 * Safe HTTP fetcher with:
 * - DNS SSRF validation before EVERY hop
 * - Manual redirect following up to `maxRedirects` (default 5)
 * - Timeout capped at 10s
 * - Hard response body size cap at 2 MB
 */
export async function safeFetch(rawUrl, options = {}) {
  const maxBytes = Math.min(
    options.maxBytes ?? DEFAULT_MAX_BYTES,
    DEFAULT_MAX_BYTES,
  );
  const timeoutMs = Math.min(
    Math.max(500, options.timeoutMs ?? DEFAULT_TIMEOUT_MS),
    MAX_TIMEOUT_MS,
  );
  const maxRedirects = options.maxRedirects ?? DEFAULT_MAX_REDIRECTS;
  const fetchImpl = options.fetchImpl || globalThis.fetch;
  const method = options.method || 'GET';
  const headers = {
    'User-Agent': 'AlphaRadarLiveGateway/1.0 (+https://zghmvpgoogle.github.io/alpha-radar-hub/live-audit/)',
    Accept: 'text/html,application/xhtml+xml,application/json,text/plain;q=0.9,*/*;q=0.8',
    ...(options.headers || {}),
  };

  let currentUrl = rawUrl;
  const redirectChain = [];
  const deadline = Date.now() + timeoutMs;

  for (let hop = 0; hop <= maxRedirects; hop += 1) {
    const checked = await assertSafeUrl(currentUrl, { dnsLookup: options.dnsLookup });
    const remainingMs = Math.max(250, deadline - Date.now());
    if (Date.now() >= deadline) {
      const err = new Error(`Request timed out after ${timeoutMs}ms`);
      err.code = 'FETCH_TIMEOUT';
      throw err;
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(new Error(`Timeout after ${timeoutMs}ms`)), remainingMs);

    let res;
    try {
      res = await fetchImpl(checked.url, {
        method,
        headers,
        redirect: 'manual',
        signal: controller.signal,
      });
    } catch (err) {
      clearTimeout(timer);
      if (err?.name === 'AbortError' || controller.signal.aborted) {
        const timeoutErr = new Error(`Request timed out after ${timeoutMs}ms`);
        timeoutErr.code = 'FETCH_TIMEOUT';
        throw timeoutErr;
      }
      throw err;
    }

    // Handle 3xx redirects manually and re-check SSRF on target URL
    if (res.status >= 300 && res.status < 400) {
      clearTimeout(timer);
      const location = res.headers?.get?.('location');
      if (!location) {
        return {
          status: res.status,
          ok: false,
          finalUrl: checked.url,
          redirectChain,
          headers: res.headers,
          bodyText: '',
          bodyBytes: 0,
        };
      }
      if (hop >= maxRedirects) {
        const err = new Error(`Too many redirects (exceeded ${maxRedirects})`);
        err.code = 'TOO_MANY_REDIRECTS';
        throw err;
      }
      const nextUrl = new URL(location, checked.url).toString();
      redirectChain.push({ from: checked.url, to: nextUrl, status: res.status });
      // Drain body if any to free socket
      try {
        await res.body?.cancel?.();
      } catch {
        // ignore cancel error
      }
      currentUrl = nextUrl;
      continue;
    }

    // Enforce Content-Length pre-check before reading stream
    const contentLengthHeader = res.headers?.get?.('content-length');
    if (contentLengthHeader) {
      const declared = Number.parseInt(contentLengthHeader, 10);
      if (Number.isFinite(declared) && declared > maxBytes) {
        clearTimeout(timer);
        try {
          await res.body?.cancel?.();
        } catch {
          // ignore
        }
        const err = new Error(`Response body exceeds maximum allowed size of ${maxBytes} bytes`);
        err.code = 'BODY_TOO_LARGE';
        err.statusCode = 413;
        throw err;
      }
    }

    // Stream-read body with strict byte cap
    try {
      let buffer;
      if (res.body && typeof res.body.getReader === 'function') {
        const reader = res.body.getReader();
        const chunks = [];
        let total = 0;
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          const chunk = value instanceof Uint8Array ? value : new Uint8Array(value);
          total += chunk.byteLength;
          if (total > maxBytes) {
            try {
              await reader.cancel();
            } catch {
              // ignore
            }
            const err = new Error(`Response body exceeds maximum allowed size of ${maxBytes} bytes`);
            err.code = 'BODY_TOO_LARGE';
            err.statusCode = 413;
            throw err;
          }
          chunks.push(chunk);
        }
        buffer = Buffer.concat(chunks.map((c) => Buffer.from(c)));
      } else {
        const text = await res.text();
        const rawBuf = Buffer.from(text, 'utf8');
        if (rawBuf.byteLength > maxBytes) {
          const err = new Error(`Response body exceeds maximum allowed size of ${maxBytes} bytes`);
          err.code = 'BODY_TOO_LARGE';
          err.statusCode = 413;
          throw err;
        }
        buffer = rawBuf;
      }

      clearTimeout(timer);
      return {
        status: res.status,
        ok: res.status >= 200 && res.status < 300,
        finalUrl: checked.url,
        redirectChain,
        headers: res.headers,
        bodyText: buffer.toString('utf8'),
        bodyBytes: buffer.byteLength,
      };
    } catch (err) {
      clearTimeout(timer);
      if (err?.name === 'AbortError' || controller.signal.aborted) {
        const timeoutErr = new Error(`Request timed out after ${timeoutMs}ms`);
        timeoutErr.code = 'FETCH_TIMEOUT';
        throw timeoutErr;
      }
      throw err;
    }
  }

  const err = new Error(`Too many redirects (exceeded ${maxRedirects})`);
  err.code = 'TOO_MANY_REDIRECTS';
  throw err;
}
