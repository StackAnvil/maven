import { expect } from "bun:test";

import { Cause, Effect } from "effect";
import { TestConsole } from "effect/testing";

import { effectTest, toPromise } from "../tests/effect-test.ts";
import { FetchError, Fetcher, handleRequest, makeFetcher } from "./index.ts";

const jarUrl =
  "https://stackanvil-maven.pistonmaster.net/io/github/stackanvil/viafabricplus-bedrock-stackanvil/0.4.4/viafabricplus-bedrock-stackanvil-0.4.4.jar";

function handle(request: Request, fetch: (input: string | Request) => Promise<Response>) {
  return handleRequest(request).pipe(Effect.provideService(Fetcher, makeFetcher(fetch)));
}

function text(response: Response) {
  return Effect.tryPromise({
    try: () => response.text(),
    catch: (cause) => new Cause.UnknownError(cause, "Failed to read text in test"),
  });
}

const download =
  "https://github.com/StackAnvil/patches/releases/download/stack-v0.4.4/viafabricplus-bedrock-1.2.1-StackAnvil.jar";

effectTest("GET and HEAD redirect to the verified release asset", () =>
  Effect.gen(function* () {
    for (const method of ["GET", "HEAD"]) {
      const response = yield* handle(new Request(jarUrl, { method }), (input) => {
        expect(input).toBe(
          "https://raw.githubusercontent.com/StackAnvil/maven/main/site/io/github/stackanvil/viafabricplus-bedrock-stackanvil/0.4.4/viafabricplus-bedrock-stackanvil-0.4.4.jar.url",
        );
        return Promise.resolve(new Response(`${download}\n`));
      });
      expect(response.status).toBe(302);
      expect(response.headers.get("Location")).toBe(download);
      const body = yield* text(response);
      expect(body).toBe("");
    }
  }),
);

effectTest("legacy JARs fall back to GitHub Pages", () =>
  Effect.gen(function* () {
    const request = new Request(jarUrl.replaceAll("0.4.4", "0.3.4"));
    const response = yield* handle(request, (input) =>
      Promise.resolve(
        input === request ? new Response("legacy JAR") : new Response(null, { status: 404 }),
      ),
    );
    const body = yield* text(response);
    expect(body).toBe("legacy JAR");
  }),
);

effectTest("metadata errors and unexpected download URLs do not redirect", () =>
  Effect.gen(function* () {
    for (const location of [
      "https://example.com/artifact.jar",
      `${download}?other=true`,
      `${download}/extra`,
    ]) {
      const response = yield* handle(new Request(jarUrl), () =>
        Promise.resolve(new Response(location)),
      );
      expect(response.status).toBe(502);
    }
    const unavailable = yield* handle(new Request(jarUrl), () =>
      Promise.resolve(new Response(null, { status: 500 })),
    );
    expect(unavailable.status).toBe(503);
    const offline = yield* handle(new Request(jarUrl), () =>
      toPromise(Effect.fail(new DOMException("network unavailable", "NetworkError"))),
    );
    expect(offline.status).toBe(503);
    const post = yield* handle(new Request(jarUrl, { method: "POST" }), () =>
      toPromise(Effect.fail(new DOMException("unexpected fetch", "NetworkError"))),
    );
    expect(post.status).toBe(405);
  }),
);

effectTest("origin failures still fail the request", () =>
  Effect.gen(function* () {
    const request = new Request(jarUrl.replace(/\.jar$/u, ".pom"));
    const failure = yield* Effect.flip(
      handle(request, () =>
        toPromise(Effect.fail(new DOMException("origin unavailable", "NetworkError"))),
      ),
    );
    expect(failure).toBeInstanceOf(FetchError);
  }),
);

effectTest("POMs and checksums pass through to the origin", () =>
  Effect.gen(function* () {
    for (const url of [jarUrl.replace(/\.jar$/u, ".pom"), `${jarUrl}.sha256`]) {
      const request = new Request(url);
      const response = yield* handle(request, (input) => {
        expect(input).toBe(request);
        return Promise.resolve(new Response("origin metadata"));
      });
      const body = yield* text(response);
      expect(body).toBe("origin metadata");
    }
  }),
);

const forkJarUrl =
  "https://stackanvil-maven.pistonmaster.net/dev/opencollab/libdatachannel-java/0.24.6.0-stackanvil.2/libdatachannel-java-0.24.6.0-stackanvil.2.jar";
const forkDownload =
  "https://github.com/StackAnvil/libdatachannel-java/releases/download/v0.24.6.0-stackanvil.2/libdatachannel-java-0.24.6.0-stackanvil.2.jar";

effectTest("fork JARs redirect only to the matching libdatachannel-java release asset", () =>
  Effect.gen(function* () {
    const response = yield* handle(new Request(forkJarUrl), (input) => {
      expect(input).toBe(
        "https://raw.githubusercontent.com/StackAnvil/maven/main/site/dev/opencollab/libdatachannel-java/0.24.6.0-stackanvil.2/libdatachannel-java-0.24.6.0-stackanvil.2.jar.url",
      );
      return Promise.resolve(new Response(`${forkDownload}\n`));
    });
    expect(response.status).toBe(302);
    expect(response.headers.get("Location")).toBe(forkDownload);

    for (const location of [
      forkDownload.replace("stackanvil.2/", "stackanvil.1/"),
      forkDownload.replace("libdatachannel-java-0", "libdatachannel-java-arch-detect-0"),
      download,
    ]) {
      const rejected = yield* handle(new Request(forkJarUrl), () =>
        Promise.resolve(new Response(location)),
      );
      expect(rejected.status).toBe(502);
    }
  }),
);

effectTest("only StackAnvil fork versions are served under dev.opencollab", () =>
  Effect.gen(function* () {
    const forkPom = forkJarUrl.replace(/\.jar$/u, ".pom");
    const pom = yield* handle(new Request(forkPom), () =>
      Promise.resolve(new Response("fork POM")),
    );
    const body = yield* text(pom);
    expect(body).toBe("fork POM");
    for (const url of [
      forkJarUrl.replaceAll("-stackanvil.2", ""),
      forkPom.replaceAll("-stackanvil.2", "-SNAPSHOT"),
      "https://stackanvil-maven.pistonmaster.net/dev/opencollab/libdatachannel-java/maven-metadata.xml",
    ]) {
      const response = yield* handle(new Request(url), () =>
        toPromise(Effect.fail(new DOMException("unexpected fetch", "NetworkError"))),
      );
      expect(response.status).toBe(404);
    }
  }),
);

effectTest("releases unread metadata before fallback or failure", () =>
  Effect.gen(function* () {
    for (const status of [404, 503]) {
      let released = false;
      const response = yield* handle(new Request(jarUrl), (input) => {
        if (typeof input !== "string") {
          expect(released).toBe(true);
          return Promise.resolve(new Response("origin"));
        }
        const body = new ReadableStream<Uint8Array>({
          cancel() {
            released = true;
          },
        });
        return Promise.resolve(new Response(body, { status }));
      });
      expect(released).toBe(true);
      expect(response.status).toBe(status === 404 ? 200 : 503);
      if (status === 404) {
        const result = yield* text(response);
        expect(result).toBe("origin");
      }
    }
  }),
);

effectTest(
  "reports only safe metadata failure categories and skips legacy fallbacks",
  () =>
    Effect.gen(function* () {
      const request = new Request(`${jarUrl}?token=private-marker`);
      for (const status of [404, 500, 200]) {
        yield* handle(request, (input) =>
          Promise.resolve(
            typeof input === "string"
              ? new Response("https://example.test/private-marker", { status })
              : new Response("origin"),
          ),
        );
      }
      const warnings = yield* TestConsole.warnLines;
      expect(warnings).toEqual([
        "Artifact metadata failed",
        { category: "MetadataStatusError", status: 503, upstreamStatus: 500 },
        "Artifact metadata failed",
        { category: "InvalidTarget", status: 502 },
      ]);
    }),
  { testServices: true },
);
