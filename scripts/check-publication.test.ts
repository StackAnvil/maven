import { expect } from "bun:test";

import { Effect, Fiber } from "effect";
import { FetchHttpClient } from "effect/http";
import { TestClock } from "effect/testing";

import { effectTest } from "../tests/effect-test.ts";
import { checkPublication } from "./check-publication.ts";

const old = { tagName: "stack-v0.10.8", publishedAt: "1970-01-01T00:00:00Z" };
const rebuilt = { tagName: "stack-v0.10.9", publishedAt: "1970-01-03T02:00:00Z" };
const latest = { tagName: "stack-v0.10.10", publishedAt: "1970-01-03T03:00:00Z" };
const hour = 3_600_000;

function origin(versions: string[], missing?: string, pom?: string) {
  const calls: string[] = [];
  const fetch = Object.assign(
    (input: string | URL | Request, init?: RequestInit) => {
      const url = input instanceof Request ? input.url : String(input);
      const path = new URL(url).pathname;
      calls.push(`${init?.method ?? "GET"} ${path}`);
      const xml = versions.map((version) => `<version>${version}</version>`).join("");
      const status = missing !== undefined && path.endsWith(missing) ? 404 : 200;
      return Promise.resolve(new Response(path.endsWith(".xml") ? xml : (pom ?? null), { status }));
    },
    { preconnect: globalThis.fetch.preconnect },
  );
  return { calls, serve: Effect.provideService(FetchHttpClient.Fetch, fetch) };
}

effectTest(
  "the importer gets an hour and a newer release cannot hide a missing version",
  () =>
    Effect.gen(function* () {
      const { serve, calls } = origin(["0.10.8", "0.10.10"]);
      yield* checkPublication([latest], 52 * hour - 1).pipe(serve);
      expect(calls).toEqual([]);
      const overdue = yield* checkPublication([old, rebuilt, latest], 52 * hour).pipe(
        serve,
        Effect.flip,
      );
      expect(overdue.message).toContain("viabedrock-stackanvil:0.10.9");
    }),
  { layer: FetchHttpClient.layer },
);

effectTest(
  "verify the four public indexes and request recent files without downloading JAR bodies",
  () =>
    Effect.gen(function* () {
      const { serve, calls } = origin(["0.10.8", "0.10.9", "0.10.10"]);
      yield* checkPublication([old, rebuilt, latest], 52 * hour).pipe(serve);
      expect(calls.filter((call) => call.startsWith("GET ") && call.endsWith(".xml"))).toHaveLength(
        4,
      );
      expect(calls.filter((call) => call.endsWith(".pom"))).toHaveLength(8);
      expect(
        calls.filter((call) => call.startsWith("HEAD ") && call.endsWith(".jar")),
      ).toHaveLength(8);
      expect(calls.some((call) => call.includes("0.10.8"))).toBe(false);
      expect(calls).toContain(
        "HEAD /io/github/stackanvil/viaproxy-stackanvil/0.10.9/viaproxy-stackanvil-0.10.9.jar",
      );
    }),
  { layer: FetchHttpClient.layer },
);

effectTest(
  "the latest release still fails after retries if a public POM is missing days later",
  () =>
    Effect.gen(function* () {
      const path = "cubeconverter-stackanvil-0.10.10.pom";
      const { serve, calls } = origin(["0.10.8", "0.10.10"], path);
      const check = yield* checkPublication([old, latest], 120 * hour).pipe(
        serve,
        Effect.flip,
        Effect.forkChild,
      );
      yield* TestClock.adjust("12 seconds");
      const error = yield* Fiber.join(check);
      expect(error.message).toContain("404");
      expect(error.message).toContain(path);
      expect(calls.filter((call) => call.endsWith(path))).toHaveLength(3);
    }),
  { layer: FetchHttpClient.layer, testServices: true },
);

effectTest(
  "check the actual supporting artifacts of both relocated and older ViaBedrock POMs",
  () =>
    Effect.gen(function* () {
      const pom = `<project><dependencies>
        <dependency><groupId>org.oryxel.cube</groupId><artifactId>image-io</artifactId><version>2.9.6-StackAnvil.0.10.10</version></dependency>
        <dependency><groupId>io.github.stackanvil</groupId><artifactId>cubeconverter-molang-stackanvil</artifactId><version>0.10.10</version></dependency>
        <dependency><groupId>org.oryxel.cube</groupId><artifactId>vv-json</artifactId><version>2.9.6-StackAnvil.0.10.10</version></dependency>
        <dependency><groupId>org.other</groupId><artifactId>vv-pack-io</artifactId><version>1.0</version></dependency>
      </dependencies></project>`;
      const { serve, calls } = origin(["0.10.10"], undefined, pom);
      yield* checkPublication([latest], 52 * hour).pipe(serve);
      expect(calls).toContain(
        "HEAD /org/oryxel/cube/image-io/2.9.6-StackAnvil.0.10.10/image-io-2.9.6-StackAnvil.0.10.10.jar",
      );
      expect(calls).toContain(
        "HEAD /io/github/stackanvil/cubeconverter-molang-stackanvil/0.10.10/cubeconverter-molang-stackanvil-0.10.10.pom",
      );
      expect(calls).toContain(
        "HEAD /org/oryxel/cube/vv-json/2.9.6-StackAnvil.0.10.10/vv-json-2.9.6-StackAnvil.0.10.10.pom",
      );
      expect(calls.some((call) => call.endsWith(".jar") && call.includes("/vv-json/"))).toBe(false);
      expect(calls.some((call) => call.includes("vv-pack-io"))).toBe(false);
    }),
  { layer: FetchHttpClient.layer },
);
