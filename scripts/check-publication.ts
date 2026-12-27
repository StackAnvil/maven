import { runMain } from "@effect/platform-bun/BunRuntime";
import { Console, DateTime, Effect, Layer, Schedule } from "effect";
import { FetchHttpClient, HttpClient } from "effect/http";

import {
  cubeModules,
  importLayer,
  listPublishedReleases,
  projects,
  ReleaseImportError,
} from "./import-release.ts";

const origin = "https://stackanvil-maven.pistonmaster.net";
const repository = `${origin}/io/github/stackanvil`;
const hour = 60 * 60 * 1000;

const request = Effect.fn("request")(
  function* (url: string, method: "HEAD" | "GET") {
    const send = method === "HEAD" ? HttpClient.head : HttpClient.get;
    const response = yield* send(url);
    if (response.status < 200 || response.status >= 300) {
      return yield* ReleaseImportError.make({ message: `HTTP ${response.status}: ${url}` });
    }
    if (method === "HEAD") return "";
    return yield* response.text;
  },
  Effect.timeout("30 seconds"),
  Effect.retry({ times: 2, schedule: Schedule.spaced("5 seconds") }),
);

// The immutable 0.10.x POMs use the original coordinates and a POM-only vv-json relocation.
const checkLibraries = Effect.fn("checkLibraries")(function* (pom: string, version: string) {
  for (const [dependency] of pom.matchAll(/<dependency>[\s\S]*?<\/dependency>/gu)) {
    const group = /<groupId>([^<]+)<\/groupId>/u.exec(dependency)?.[1];
    const artifact = /<artifactId>([^<]+)<\/artifactId>/u.exec(dependency)?.[1];
    const pin = /<version>([^<]+)<\/version>/u.exec(dependency)?.[1];
    const legacy =
      group === "org.oryxel.cube" &&
      (artifact === "vv-json" || cubeModules.some((name) => name === artifact));
    const current =
      group === "io.github.stackanvil" &&
      cubeModules.some((name) => `cubeconverter-${name}-stackanvil` === artifact);
    if (!legacy && !current) continue;
    if (
      pin === undefined ||
      (legacy
        ? !/^[\d.]+-StackAnvil\.\d+\.\d+\.\d+$/u.test(pin) ||
          !pin.endsWith(`-StackAnvil.${version}`)
        : pin !== version)
    ) {
      return yield* ReleaseImportError.make({
        message: `Unexpected ${artifact} version ${pin} for ${version}`,
      });
    }
    const base = legacy ? `${origin}/org/oryxel/cube` : repository;
    const stem = `${base}/${artifact}/${pin}/${artifact}-${pin}`;
    yield* request(`${stem}.pom`, "HEAD");
    if (artifact !== "vv-json") yield* request(`${stem}.jar`, "HEAD");
  }
  return yield* Effect.void;
});

type Release = { readonly tagName: string; readonly publishedAt: string | null };

/** Check the public indexes for gaps even when an older release was skipped before a newer one. */
export const checkPublication = Effect.fn("checkPublication")(function* (
  releases: readonly Release[],
  now: number,
) {
  const due: { version: string; age: number }[] = [];
  for (const { tagName, publishedAt } of releases) {
    // The cancelled 0.3.56 build has no matching verified bundle.
    if (tagName === "stack-v0.3.56") continue;
    const time = yield* Effect.fromOption(DateTime.make(publishedAt ?? ""), () =>
      ReleaseImportError.make({ message: `Missing publication time for ${tagName}` }),
    );
    const age = now - DateTime.toEpochMillis(time);
    if (age >= hour) due.push({ version: tagName.slice("stack-v".length), age });
  }
  if (due.length === 0) return 0;
  for (const project of projects) {
    const name = `${project}-stackanvil`;
    const base = `${repository}/${name}`;
    const metadata = yield* request(`${base}/maven-metadata.xml`, "GET");
    for (const release of due) {
      const { version, age } = release;
      if (project === "viaproxy" && /^0\.1\.[0-4]$/u.test(version)) continue;
      if (!metadata.includes(`<version>${version}</version>`)) {
        return yield* ReleaseImportError.make({
          message: `Public metadata omits ${name}:${version}`,
        });
      }
      // Check new downloads for a day and keep checking the latest one. Never fetch the JAR body.
      if (age < 24 * hour || release === due.at(-1)) {
        const stem = `${base}/${version}/${name}-${version}`;
        if (project === "viabedrock") {
          const pom = yield* request(`${stem}.pom`, "GET");
          yield* checkLibraries(pom, version);
        } else {
          yield* request(`${stem}.pom`, "HEAD");
        }
        yield* request(`${stem}.jar`, "HEAD");
      }
    }
  }
  return due.length;
});

if (import.meta.main) {
  const check = Effect.gen(function* () {
    const releases = yield* listPublishedReleases();
    const now = yield* DateTime.now;
    const count = yield* checkPublication(releases, DateTime.toEpochMillis(now));
    yield* Console.log(
      `Checked ${count} published StackAnvil versions in the public Maven indexes.`,
    );
  });
  runMain(check.pipe(Effect.provide(Layer.merge(importLayer, FetchHttpClient.layer))));
}
