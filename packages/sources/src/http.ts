export type FetchLike = (
  input: string | URL,
  init?: RequestInit,
) => Promise<Response>;

export class SourceHttpError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = "SourceHttpError";
  }
}

export type RequestOptions = {
  fetch?: FetchLike;
  timeoutMs?: number;
  /** Retries for 429/5xx and network failures (not for 4xx). */
  retries?: number;
  maxBytes?: number;
  signal?: AbortSignal;
};

const DEFAULT_TIMEOUT_MS = 12_000;
const DEFAULT_MAX_BYTES = 5 * 1024 * 1024;
const MAX_RETRY_WAIT_MS = 2_000;

const sleep = (ms: number, signal?: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    const timer = setTimeout(resolve, ms);
    signal?.addEventListener(
      "abort",
      () => {
        clearTimeout(timer);
        reject(signal.reason);
      },
      { once: true },
    );
  });

/** Reads a body up to maxBytes; larger bodies are an error, not truncated. */
export async function readBounded(response: Response, maxBytes: number) {
  const declared = Number(response.headers.get("content-length") ?? 0);
  if (declared > maxBytes) {
    throw new SourceHttpError(response.status, "Response too large");
  }
  if (!response.body) return "";
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let received = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    received += value.byteLength;
    if (received > maxBytes) {
      await reader.cancel();
      throw new SourceHttpError(response.status, "Response too large");
    }
    chunks.push(value);
  }
  return new TextDecoder().decode(Buffer.concat(chunks));
}

/**
 * fetch with a hard timeout, bounded body, and small retry budget.
 * Returns the response text; throws SourceHttpError on non-2xx.
 */
export async function requestText(
  url: string | URL,
  init: RequestInit,
  options: RequestOptions = {},
): Promise<{ status: number; text: string; headers: Headers }> {
  const doFetch = options.fetch ?? fetch;
  const retries = options.retries ?? 1;
  let attempt = 0;
  for (;;) {
    const timeout = AbortSignal.timeout(
      options.timeoutMs ?? DEFAULT_TIMEOUT_MS,
    );
    const signal = options.signal
      ? AbortSignal.any([options.signal, timeout])
      : timeout;
    try {
      const response = await doFetch(url, { ...init, signal });
      if (response.ok) {
        const text = await readBounded(
          response,
          options.maxBytes ?? DEFAULT_MAX_BYTES,
        );
        return { status: response.status, text, headers: response.headers };
      }
      const retryable = response.status === 429 || response.status >= 500;
      if (!retryable || attempt >= retries) {
        await response.body?.cancel();
        throw new SourceHttpError(
          response.status,
          `Source returned HTTP ${response.status}`,
        );
      }
      const retryAfter = Number(response.headers.get("retry-after"));
      await response.body?.cancel();
      await sleep(
        Math.min(
          MAX_RETRY_WAIT_MS,
          Number.isFinite(retryAfter) && retryAfter > 0
            ? retryAfter * 1_000
            : 250 * 2 ** attempt,
        ),
        options.signal,
      );
    } catch (error) {
      if (error instanceof SourceHttpError) throw error;
      if (options.signal?.aborted || attempt >= retries) throw error;
      await sleep(250 * 2 ** attempt, options.signal);
    }
    attempt += 1;
  }
}

export async function requestJson<T = unknown>(
  url: string | URL,
  init: RequestInit,
  options: RequestOptions = {},
): Promise<T> {
  const { text } = await requestText(
    url,
    { ...init, headers: { Accept: "application/json", ...init.headers } },
    options,
  );
  try {
    return JSON.parse(text) as T;
  } catch {
    throw new SourceHttpError(200, "Source returned invalid JSON");
  }
}
