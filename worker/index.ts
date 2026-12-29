import { Console, Context, Effect, Option, Result, Schema } from "effect";

const metadataRoot = "https://raw.githubusercontent.com/StackAnvil/maven/main/site";
const releaseRoot = "https://github.com/StackAnvil/patches/releases/download/";
const forkReleaseRoot = "https://github.com/StackAnvil/libdatachannel-java/releases/download/";
/**
 * Fork artifacts keep their `dev.opencollab` coordinates. Only versions with a `-stackanvil.`
 * suffix are served, so this repository never answers for upstream opencollab releases.
 */
const forkPath = /^\/dev\/opencollab\/[^/]+\/([^/]*-stackanvil\.[^/]+)\/([^/]+)$/u;

/** A fetch to the metadata host or the origin failed before it returned a response. */
// oxlint-disable-next-line unicorn/throw-new-error -- Schema.TaggedError is a class factory.
export class FetchError extends Schema.TaggedError<FetchError, { readonly brand: unique symbol }>()(
  "FetchError",
  {
    url: Schema.String,
    cause: Schema.Unknown,
  },
) {}

/** Sends HTTP requests. Tests replace it with a fake origin. */
export class Fetcher extends Context.Service<
  Fetcher,
  { readonly fetch: (input: string | Request) => Effect.Effect<Response, FetchError> }
>()("stackanvil-maven/worker/Fetcher") {}

export function makeFetcher(
  fetch: (input: string | Request, signal: AbortSignal) => Promise<Response>,
): Fetcher["Service"] {
  return {
    fetch: (input) =>
      Effect.tryPromise({
        try: (signal) => fetch(input, signal),
        catch: (cause) =>
          FetchError.make({ url: typeof input === "string" ? input : input.url, cause }),
      }),
  };
}

/** The metadata host answered with an error status. */
// oxlint-disable-next-line unicorn/throw-new-error -- Schema.TaggedError is a class factory.
export class MetadataStatusError extends Schema.TaggedError<
  MetadataStatusError,
  { readonly brand: unique symbol }
>()("MetadataStatusError", {
  url: Schema.String,
  status: Schema.Finite,
}) {}

/** Reads a JAR's `.url` file. Returns `None` when the JAR has no such file. */
const readDownloadLocation = Effect.fn("readDownloadLocation")(function* (url: string) {
  const fetcher = yield* Fetcher;
  const metadata = yield* fetcher.fetch(url);
  if (!metadata.ok) {
    const body = metadata.body;
    if (body !== null) {
      yield* Effect.tryPromise({
        try: () => body.cancel(),
        catch: (cause) => FetchError.make({ url, cause }),
      }).pipe(Effect.catch(() => Effect.logWarning("Could not release artifact metadata body")));
    }
    if (metadata.status === 404) return Option.none();
    return yield* MetadataStatusError.make({ url, status: metadata.status });
  }
  const text = yield* Effect.tryPromise({
    try: () => metadata.text(),
    catch: (cause) => FetchError.make({ url, cause }),
  });
  return Option.some(text.trim());
});

/** Returns whether a JAR's `.url` file points at the release asset this repository expects. */
function isExpectedDownload(pathname: string, download: string): boolean {
  const fork = forkPath.exec(pathname);
  if (fork !== null) return download === `${forkReleaseRoot}v${fork[1]}/${fork[2]}`;
  return (
    download.startsWith(releaseRoot) &&
    /^stack-v\d+\.\d+\.\d+\/[^/?#]+\.jar$/u.test(download.slice(releaseRoot.length))
  );
}

/** Use the Pages project hostname so the origin certificate is independent of the public one. */
function pagesRequest(request: Request, pathname: string): Request {
  const headers = new Headers();
  for (const name of ["Range", "If-Range", "If-None-Match", "If-Modified-Since"]) {
    const value = request.headers.get(name);
    if (value !== null) headers.set(name, value);
  }
  return new Request(
    `https://stackanvil.github.io/maven${pathname === "/" ? "/index.html" : pathname}`,
    {
      method: request.method,
      headers,
      redirect: "manual",
    },
  );
}

/** Redirects release JAR requests to the verified GitHub release asset. */
export const handleRequest = Effect.fn("handleRequest")(function* (request: Request) {
  const fetcher = yield* Fetcher;
  const url = new URL(request.url);
  if (request.method !== "GET" && request.method !== "HEAD")
    return new Response("Method not allowed", { status: 405 });
  if (url.protocol === "http:") {
    url.protocol = "https:";
    return Response.redirect(url.href, 308);
  }
  const isFork = url.pathname.startsWith("/dev/opencollab/");
  if (isFork && !forkPath.test(url.pathname)) return new Response("Not found", { status: 404 });
  if (
    !(isFork || url.pathname.startsWith("/io/github/stackanvil/")) ||
    !url.pathname.endsWith(".jar")
  )
    return yield* fetcher.fetch(pagesRequest(request, url.pathname));

  const location = yield* Effect.result(readDownloadLocation(`${metadataRoot}${url.pathname}.url`));
  if (Result.isFailure(location)) {
    const failure = location.failure;
    yield* Console.warn("Artifact metadata failed", {
      category: "status" in failure ? "MetadataStatusError" : "FetchError",
      status: 503,
      ...("status" in failure ? { upstreamStatus: failure.status } : {}),
    });
    return new Response("Artifact metadata is unavailable", { status: 503 });
  }
  if (Option.isNone(location.success))
    return yield* fetcher.fetch(pagesRequest(request, url.pathname));
  const download = location.success.value;
  if (!isExpectedDownload(url.pathname, download)) {
    yield* Console.warn("Artifact metadata failed", { category: "InvalidTarget", status: 502 });
    return new Response("Invalid artifact download URL", { status: 502 });
  }
  return new Response(null, {
    status: 302,
    headers: { Location: download, "Cache-Control": "public, max-age=3600" },
  });
});

const liveFetcher = makeFetcher((input, signal) =>
  // oxlint-disable-next-line effecttsgo/global-fetch -- Cloudflare origin passthrough forwards the original Web Request and Response.
  typeof input === "string" ? fetch(input, { signal }) : fetch(input),
);

const worker = {
  fetch: (request: Request) =>
    // oxlint-disable-next-line eslint/no-restricted-properties -- Cloudflare Worker fetch entry point runs the root request Effect and must return a Promise.
    Effect.runPromise(handleRequest(request).pipe(Effect.provideService(Fetcher, liveFetcher)), {
      signal: request.signal,
    }),
};

export default worker;
