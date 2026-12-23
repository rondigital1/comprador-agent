import { lookup as dnsLookup } from "node:dns/promises";
import { isIP } from "node:net";

/**
 * A small, careful HTTP GET for store pages and price APIs.
 *
 * The caller (an assistant) chooses the product URL, and an assistant can be
 * talked into anything by text it read. So the fetcher treats the URL as
 * hostile: https only, standard port, no credentials, no private or local
 * addresses (checked again on every redirect), a time limit and a size limit.
 * It sends no cookies and never signs in. It names itself as an agent in the
 * User-Agent, because several stores' terms require agents to say so.
 */

export const USER_AGENT =
  "Mozilla/5.0 (compatible; CompradorAgent/0.1; personal pre-purchase check; read-only)";

export type FetchedDocument = {
  /** The URL after redirects. */
  url: string;
  status: number;
  contentType: string;
  body: string;
  fetchedAt: string;
};

export type FetchOptions = {
  accept: "html" | "json";
  timeoutMs?: number;
  maxBytes?: number;
  maxRedirects?: number;
  /** Extra request headers, such as an API key header. Never cookies. */
  headers?: Record<string, string>;
};

export type FetchDeps = {
  fetchImpl?: typeof fetch;
  /** Resolves a host to all its addresses. Injected in tests. */
  lookup?: (host: string) => Promise<string[]>;
  now?: () => Date;
};

export class FetchRefusedError extends Error {
  constructor(
    message: string,
    readonly reason:
      | "bad_url"
      | "blocked_address"
      | "too_many_redirects"
      | "http_error"
      | "wrong_content_type"
      | "too_large"
      | "timeout"
      | "network",
  ) {
    super(message);
    this.name = "FetchRefusedError";
  }
}

const DEFAULT_TIMEOUT_MS = 10_000;
const DEFAULT_MAX_BYTES = 3 * 1024 * 1024;
const DEFAULT_MAX_REDIRECTS = 5;

const defaultLookup = async (host: string) =>
  (await dnsLookup(host, { all: true, verbatim: true })).map(
    (entry) => entry.address,
  );

/** Validates the shape of a URL we are willing to request. Returns the parsed URL. */
export function checkUrlShape(raw: string): URL {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new FetchRefusedError("That isn't a valid URL.", "bad_url");
  }
  if (url.protocol !== "https:") {
    throw new FetchRefusedError("Only https:// links are checked.", "bad_url");
  }
  if (url.username || url.password) {
    throw new FetchRefusedError(
      "Links with a user name or password aren't allowed.",
      "bad_url",
    );
  }
  if (url.port && url.port !== "443") {
    throw new FetchRefusedError(
      "Links on a non-standard port aren't allowed.",
      "bad_url",
    );
  }
  const host = url.hostname.replace(/^\[|\]$/g, "");
  if (
    /\.(local|localhost|internal|lan|home|corp|intranet)$/i.test(host) ||
    host === "localhost"
  ) {
    throw new FetchRefusedError(
      "That host isn't a public domain.",
      "blocked_address",
    );
  }
  if (!host.includes(".") && !isIP(host)) {
    throw new FetchRefusedError("That host isn't a public domain.", "bad_url");
  }
  url.hash = "";
  return url;
}

/** True for loopback, private, link-local, CGNAT, multicast, reserved and mapped addresses. */
export function isNonPublicAddress(address: string): boolean {
  const version = isIP(address);
  if (version === 4) {
    const [a, b] = address.split(".").map(Number) as [
      number,
      number,
      number,
      number,
    ];
    return (
      a === 0 ||
      a === 10 ||
      a === 127 ||
      (a === 100 && b >= 64 && b <= 127) ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) ||
      (a === 192 && b === 0) ||
      (a === 198 && (b === 18 || b === 19)) ||
      a >= 224
    );
  }
  if (version === 6) {
    const lower = address.toLowerCase();
    if (lower === "::" || lower === "::1") {
      return true;
    }
    const mapped = lower.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
    if (mapped) {
      return isNonPublicAddress(mapped[1]!);
    }
    if (lower.startsWith("::ffff:") || lower.startsWith("64:ff9b:")) {
      return true;
    }
    const first = parseInt(lower.split(":")[0] || "0", 16);
    return (
      (first & 0xfe00) === 0xfc00 || // unique local fc00::/7
      (first & 0xffc0) === 0xfe80 || // link-local fe80::/10
      (first & 0xff00) === 0xff00 || // multicast
      (first === 0x2001 && lower.startsWith("2001:db8")) // documentation
    );
  }
  return true;
}

async function assertPublicHost(
  url: URL,
  lookup: (host: string) => Promise<string[]>,
) {
  const host = url.hostname.replace(/^\[|\]$/g, "");
  let addresses: string[];
  if (isIP(host)) {
    addresses = [host];
  } else {
    try {
      addresses = await lookup(host);
    } catch {
      throw new FetchRefusedError(`Couldn't find ${host}.`, "network");
    }
  }
  if (addresses.length === 0 || addresses.some(isNonPublicAddress)) {
    throw new FetchRefusedError(
      `${host} points to a private or local address, so it wasn't fetched.`,
      "blocked_address",
    );
  }
}

async function readLimited(
  response: Response,
  maxBytes: number,
): Promise<string> {
  const declared = Number(response.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > maxBytes) {
    throw new FetchRefusedError("The page is too large to check.", "too_large");
  }
  if (!response.body) {
    return "";
  }
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) {
      break;
    }
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel();
      throw new FetchRefusedError(
        "The page is too large to check.",
        "too_large",
      );
    }
    chunks.push(value);
  }
  return new TextDecoder("utf-8", { fatal: false }).decode(
    Buffer.concat(chunks),
  );
}

/**
 * GETs a URL under the rules above. Throws FetchRefusedError with a short,
 * caller-safe message on any refusal or failure.
 *
 * Known gap: the host is resolved once for the check and again by fetch, so a
 * DNS answer that changes between the two (rebinding) isn't caught. Pinning
 * the address needs a custom agent; acceptable for a single-user local tool.
 */
export async function safeFetch(
  rawUrl: string,
  options: FetchOptions,
  deps: FetchDeps = {},
): Promise<FetchedDocument> {
  const fetchImpl = deps.fetchImpl ?? fetch;
  const lookup = deps.lookup ?? defaultLookup;
  const now = deps.now ?? (() => new Date());
  const maxRedirects = options.maxRedirects ?? DEFAULT_MAX_REDIRECTS;
  const maxBytes = options.maxBytes ?? DEFAULT_MAX_BYTES;
  const signal = AbortSignal.timeout(options.timeoutMs ?? DEFAULT_TIMEOUT_MS);

  let url = checkUrlShape(rawUrl);
  for (let hop = 0; ; hop += 1) {
    await assertPublicHost(url, lookup);
    let response: Response;
    try {
      response = await fetchImpl(url, {
        method: "GET",
        redirect: "manual",
        signal,
        headers: {
          ...options.headers,
          "user-agent": USER_AGENT,
          accept:
            options.accept === "html"
              ? "text/html,application/xhtml+xml;q=0.9,*/*;q=0.1"
              : "application/json,application/rdap+json;q=0.9",
          "accept-language": "en-US,en;q=0.8",
        },
      });
    } catch (error) {
      if (
        error instanceof Error &&
        (error.name === "TimeoutError" || error.name === "AbortError")
      ) {
        throw new FetchRefusedError(
          "The store took too long to answer.",
          "timeout",
        );
      }
      throw new FetchRefusedError("Couldn't reach the site.", "network");
    }

    if (response.status >= 300 && response.status < 400) {
      const location = response.headers.get("location");
      if (!location) {
        throw new FetchRefusedError(
          `The site answered ${response.status} with no redirect.`,
          "http_error",
        );
      }
      if (hop >= maxRedirects) {
        throw new FetchRefusedError(
          "Too many redirects.",
          "too_many_redirects",
        );
      }
      url = checkUrlShape(new URL(location, url).toString());
      continue;
    }

    if (!response.ok) {
      throw new FetchRefusedError(
        response.status === 403 || response.status === 429
          ? `The site refused the request (${response.status}); it may block automated readers.`
          : `The site answered ${response.status}.`,
        "http_error",
      );
    }

    const contentType = (
      response.headers.get("content-type") ?? ""
    ).toLowerCase();
    const wanted =
      options.accept === "html"
        ? /text\/html|application\/xhtml\+xml/.test(contentType)
        : /json/.test(contentType);
    if (!wanted) {
      throw new FetchRefusedError(
        `Expected ${options.accept === "html" ? "a web page" : "JSON"} but got ${contentType || "no content type"}.`,
        "wrong_content_type",
      );
    }

    let body: string;
    try {
      body = await readLimited(response, maxBytes);
    } catch (error) {
      if (error instanceof FetchRefusedError) throw error;
      if (
        error instanceof Error &&
        (error.name === "TimeoutError" || error.name === "AbortError")
      ) {
        throw new FetchRefusedError(
          "The store took too long to answer.",
          "timeout",
        );
      }
      throw new FetchRefusedError(
        "The connection dropped while reading the page.",
        "network",
      );
    }
    return {
      url: url.toString(),
      status: response.status,
      contentType,
      body,
      fetchedAt: now().toISOString(),
    };
  }
}
