import type { FetchLike } from "../http";

export type Recorded = { url: string; init: RequestInit | undefined };

/** A fetch stub that answers from a route table and records every call. */
export function stubFetch(
  routes: Array<{
    match: (url: string, init?: RequestInit) => boolean;
    respond: (url: string, init?: RequestInit) => Response | Promise<Response>;
  }>,
) {
  const calls: Recorded[] = [];
  const fetchImpl: FetchLike = async (input, init) => {
    const url = input.toString();
    calls.push({ url, init });
    const route = routes.find((candidate) => candidate.match(url, init));
    if (!route) return new Response("not stubbed", { status: 599 });
    return route.respond(url, init);
  };
  return { fetchImpl, calls };
}

export const json = (
  body: unknown,
  status = 200,
  headers: Record<string, string> = {},
) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json", ...headers },
  });

export const html = (
  body: string,
  status = 200,
  headers: Record<string, string> = {},
) =>
  new Response(body, {
    status,
    headers: { "Content-Type": "text/html; charset=utf-8", ...headers },
  });
