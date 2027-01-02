import { expect, test } from "bun:test";

import { Effect, FileSystem, Option, Path, Schema } from "effect";
import { Digest } from "effect/crypto";
import type { PlatformError } from "effect/PlatformError";

import { effectTest } from "../tests/effect-test.ts";
import {
  ChecksumMismatchError,
  CommandError,
  downloadReleaseBuild,
  findPublishedRun,
  forkDependencies,
  GitHubCli,
  hasPublishedRelease,
  importForkDependencies,
  importJar,
  importLibrary,
  singleModuleLibraries,
  platformLayer,
  rewritePom,
  runCommand,
  validateReleaseInputs,
} from "./import-release.ts";

/** Creates a temporary directory that is removed when the test scope closes. */
const temporaryDirectory = Effect.fnUntraced(function* (prefix: string) {
  const fs = yield* FileSystem.FileSystem;
  return yield* fs.makeTempDirectoryScoped({ prefix });
});

const read = Effect.fnUntraced(function* (path: string) {
  const fs = yield* FileSystem.FileSystem;
  return yield* fs.readFileString(path);
});

const list = Effect.fnUntraced(function* (path: string) {
  const fs = yield* FileSystem.FileSystem;
  return yield* fs.readDirectory(path);
});

const write = Effect.fnUntraced(function* (path: string, data: string | Uint8Array) {
  const fs = yield* FileSystem.FileSystem;
  return yield* typeof data === "string"
    ? fs.writeFileString(path, data)
    : fs.writeFile(path, data);
});

const makeDirectory = Effect.fnUntraced(function* (path: string) {
  const fs = yield* FileSystem.FileSystem;
  return yield* fs.makeDirectory(path, { recursive: true });
});

/** Returns the lowercase hex digest of `data`. */
const hex = Effect.fnUntraced(function* (algorithm: Digest.Algorithm, data: Uint8Array) {
  const digest = yield* Digest.Digest;
  return yield* digest.digestHex(algorithm, data);
});

const encodeJson = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown));

/** Encodes a gh response. The fixtures are plain data, so encoding cannot fail. */
const toJson = (value: unknown) => encodeJson(value);

type Response = string | null;

/** Answers `gh` commands with `respond` and records every call. */
function fakeGitHub(
  respond: (
    args: readonly string[],
  ) => Response | Effect.Effect<Response, Schema.SchemaError | PlatformError>,
) {
  const calls: string[] = [];
  const provide = Effect.provideService(GitHubCli, {
    run: (args) => {
      calls.push(args.join(" "));
      const output = respond(args);
      return (Effect.isEffect(output) ? output : Effect.succeed(output)).pipe(
        Effect.mapError((cause) => CommandError.make({ args, cause })),
        Effect.filterOrFail(
          (text): text is string => text !== null,
          () => CommandError.make({ args, cause: new Error("API unavailable") }),
        ),
      );
    },
  });
  return { calls, provide };
}

const cancelled = [
  { name: "build", conclusion: "cancelled" },
  { name: "publish", conclusion: "skipped" },
];
const published = [
  { name: "build", conclusion: "success" },
  { name: "publish", conclusion: "success" },
];

effectTest(
  "a command returns its trimmed output",
  () =>
    Effect.gen(function* () {
      const output = yield* runCommand("sh", ["-c", "echo ' ready '"], ".");
      expect(output).toBe("ready");
    }),
  { layer: platformLayer },
);

effectTest(
  "a failing command reports its exit code and standard error",
  () =>
    Effect.gen(function* () {
      const error = yield* Effect.flip(runCommand("sh", ["-c", "echo broken >&2; exit 3"], "."));
      expect(error).toBeInstanceOf(CommandError);
      expect(error.args).toEqual(["-c", "echo broken >&2; exit 3"]);
      expect(error.message).toStartWith("Command failed with exit code 3: sh -c");
      expect(error.message).toEndWith("\nbroken\n");
    }),
  { layer: platformLayer },
);

effectTest(
  "a command that cannot start fails with a CommandError",
  () =>
    Effect.gen(function* () {
      const error = yield* Effect.flip(
        runCommand("stackanvil-command-that-does-not-exist", [], "."),
      );
      expect(error).toBeInstanceOf(CommandError);
    }),
  { layer: platformLayer },
);

effectTest(
  "a cancelled release does not prevent selection of a published run",
  () =>
    Effect.gen(function* () {
      const none = yield* findPublishedRun([{ databaseId: 1 }], () => Effect.succeed(cancelled));
      expect(none).toEqual(Option.none());
      const second = yield* findPublishedRun([{ databaseId: 1 }, { databaseId: 2 }], (id) =>
        Effect.succeed(id === 1 ? cancelled : published),
      );
      expect(second).toEqual(Option.some(2));
      const error = yield* Effect.flip(
        findPublishedRun([{ databaseId: 1 }], () =>
          Effect.fail(CommandError.make({ args: [], cause: new Error("API unavailable") })),
        ),
      );
      expect(error.message).toBe("API unavailable");
    }),
  { layer: platformLayer },
);

effectTest(
  "the import downloads the bundle of the first published release run",
  () =>
    Effect.gen(function* () {
      const gh = fakeGitHub((args) => {
        if (args.slice(0, 2).join(" ") === "run list")
          return toJson([
            { databaseId: 7, headBranch: "stack-v1.0.0" },
            { databaseId: 8, headBranch: "stack-v1.0.0" },
            { databaseId: 9, headBranch: "other" },
          ]);
        if (args.slice(0, 2).join(" ") === "run view")
          return toJson({ jobs: args[2] === "7" ? cancelled : published });
        if (args.slice(0, 2).join(" ") === "run download") return "";
        return null;
      });
      const downloaded = yield* downloadReleaseBuild("stack-v1.0.0", "/incoming").pipe(gh.provide);
      expect(downloaded).toBe(true);
      expect(gh.calls.at(-1)).toBe(
        "run download 8 --repo StackAnvil/patches --name release-bundle --dir /incoming/build",
      );
    }),
  { layer: platformLayer },
);

effectTest(
  "an early release falls back to its dispatched run number",
  () =>
    Effect.gen(function* () {
      const gh = fakeGitHub((args) => {
        if (args.includes("push")) return "[]";
        if (args.includes("workflow_dispatch"))
          return toJson([
            { databaseId: 40, number: 4 },
            { databaseId: 50, number: 5 },
          ]);
        if (args[1] === "view") return toJson({ jobs: args[2] === "50" ? published : [] });
        if (args[1] === "download") return "";
        return null;
      });
      const downloaded = yield* downloadReleaseBuild("stack-v0.0.5", "/incoming").pipe(gh.provide);
      expect(downloaded).toBe(true);
      expect(gh.calls.at(-1)).toStartWith("run download 50 ");
    }),
  { layer: platformLayer },
);

effectTest(
  "a failed tag push skips missing and expired reports before matching a manual build",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const directory = yield* temporaryDirectory("manual-release-");
      const path = yield* Path.Path;
      const report = '{"revision":"tag-revision","runId":"published"}';
      const during = { createdAt: "2026-12-26T21:38:24Z", updatedAt: "2026-12-26T21:55:58Z" };
      const gh = fakeGitHub((args) => {
        if (args.includes("push")) return toJson([{ databaseId: 1, headBranch: "stack-v0.10.9" }]);
        if (args.includes("workflow_dispatch"))
          return toJson([
            { ...during, databaseId: 2, updatedAt: "2026-12-26T21:39:00Z" },
            { ...during, databaseId: 5 },
            { ...during, databaseId: 6 },
            { ...during, databaseId: 3 },
            { ...during, databaseId: 4 },
          ]);
        if (args[1] === "view") return toJson({ jobs: args[2] === "1" ? cancelled : published });
        if (args[0] === "release" && args[2] === "stack-v0.10.9") return report;
        if (args[0] === "api")
          return toJson({
            artifacts:
              args[1]?.includes("/5/") === true
                ? []
                : [{ name: "release-validation", expired: args[1]?.includes("/6/") === true }],
          });
        if (args.includes("release-validation")) {
          const dir = args.at(-1) ?? "";
          return Effect.gen(function* () {
            yield* fs.makeDirectory(dir);
            yield* fs.writeFileString(
              path.join(dir, "release.json"),
              args[2] === "4" ? `${report}\n` : '{"revision":"another-tag"}',
            );
            return "";
          });
        }
        if (args.includes("release-bundle")) return "";
        return null;
      });
      const downloaded = yield* downloadReleaseBuild(
        "stack-v0.10.9",
        directory,
        "2026-12-26T21:55:05Z",
      ).pipe(gh.provide);
      expect(downloaded).toBe(true);
      expect(gh.calls.filter((call) => call.startsWith("release download "))).toHaveLength(1);
      expect(gh.calls.some((call) => call.startsWith("run view 2 "))).toBe(false);
      expect(gh.calls.filter((call) => /^run download [56] /u.test(call))).toEqual([]);
      expect(gh.calls.filter((call) => call.includes("release-bundle"))).toEqual([
        `run download 4 --repo StackAnvil/patches --name release-bundle --dir ${path.join(directory, "build")}`,
      ]);
    }),
  { layer: platformLayer },
);

for (const scenario of [
  "matching publication",
  "unrelated revision",
  "wrong validation revision",
  "different report",
  "failed checks",
  "dirty checkout",
  "missing public report",
  "draft",
  "prerelease",
  "cancelled build",
  "wrong tag",
] as const) {
  effectTest(
    `recovery after a failed publish step with ${scenario}`,
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const directory = yield* temporaryDirectory("published-later-");
        const tag = "stack-v0.10.11";
        const revision = "a".repeat(40);
        const report = yield* toJson({
          schema: 1,
          revision: scenario === "wrong validation revision" ? "b".repeat(40) : revision,
          dirty: scenario === "dirty checkout",
          runId: "tag-build",
          profile: "release",
          status: scenario === "failed checks" ? "failed" : "passed",
        });
        const gh = fakeGitHub((args) => {
          if (args.includes("push"))
            return toJson([
              {
                databaseId: 11,
                headBranch: scenario === "wrong tag" ? "stack-v0.10.10" : tag,
                headSha: revision,
              },
            ]);
          if (args.includes("workflow_dispatch")) return "[]";
          if (args[0] === "run" && args[1] === "view")
            return toJson({
              jobs: [
                {
                  name: "build",
                  conclusion: scenario === "cancelled build" ? "cancelled" : "success",
                },
                { name: "publish", conclusion: "failure" },
              ],
            });
          if (args[0] === "release" && args[1] === "view" && args[2] === tag)
            return toJson({
              targetCommitish: scenario === "unrelated revision" ? "b".repeat(40) : revision,
              isDraft: scenario === "draft",
              isPrerelease: scenario === "prerelease",
              assets: scenario === "missing public report" ? [] : [{ name: "validation.json" }],
            });
          if (args[0] === "release" && args[1] === "download" && args[2] === tag) return report;
          if (args[0] === "api")
            return toJson({ artifacts: [{ name: "release-validation", expired: false }] });
          if (args.includes("release-validation")) {
            const dir = args.at(-1) ?? "";
            return Effect.gen(function* () {
              yield* fs.makeDirectory(dir);
              yield* fs.writeFileString(
                path.join(dir, "release.json"),
                scenario === "different report" ? report.replace("tag-build", "other") : report,
              );
              return "";
            });
          }
          if (args.includes("release-bundle")) return "";
          return null;
        });
        const downloaded = yield* downloadReleaseBuild(tag, directory, "2026-12-27T07:24:43Z").pipe(
          gh.provide,
        );
        const accepted = scenario === "matching publication";
        expect(downloaded).toBe(accepted);
        expect(gh.calls.filter((call) => call.includes("release-bundle"))).toEqual(
          accepted
            ? [
                `run download 11 --repo StackAnvil/patches --name release-bundle --dir ${path.join(directory, "build")}`,
              ]
            : [],
        );
      }),
    { layer: platformLayer },
  );
}

effectTest(
  "a release without a published run is skipped without a download",
  () =>
    Effect.gen(function* () {
      const gh = fakeGitHub((args) => {
        if (args[1] === "list") return toJson([{ databaseId: 3, headBranch: "stack-v1.0.0" }]);
        if (args[1] === "view") return toJson({ jobs: cancelled });
        return null;
      });
      const downloaded = yield* downloadReleaseBuild("stack-v1.0.0").pipe(gh.provide);
      expect(downloaded).toBe(false);
      expect(gh.calls.some((call) => call.startsWith("run download"))).toBe(false);
    }),
  { layer: platformLayer },
);

effectTest(
  "an unexpected gh response stops the import",
  () =>
    Effect.gen(function* () {
      const gh = fakeGitHub(() => toJson([{ databaseId: "3" }]));
      const error = yield* Effect.flip(downloadReleaseBuild("stack-v1.0.0").pipe(gh.provide));
      expect(error.message).toBe("Unexpected JSON shape in gh run list");
    }),
  { layer: platformLayer },
);

effectTest(
  "Maven imports a versioned JAR only for its matching release",
  () =>
    Effect.gen(function* () {
      const { join } = yield* Path.Path;
      const directory = yield* temporaryDirectory("stackanvil-maven-version-");
      const file = "ViaBedrock-0.0.33-StackAnvil.0.10.0.jar";
      const bytes = Buffer.from("release JAR");
      const jar = join(directory, file);
      const pom = join(directory, "pom.xml");
      yield* write(jar, bytes);
      yield* write(
        pom,
        "<project><groupId>source</groupId><artifactId>viabedrock</artifactId><version>1</version></project>",
      );
      const artifact = { file, sha256: yield* hex(Digest.sha256, bytes) };
      const artifactId = "viabedrock-stackanvil";
      const mismatch = yield* Effect.flip(
        importJar(jar, pom, artifact, artifactId, "0.10.1", directory),
      );
      expect(mismatch.message).toContain("Expected a StackAnvil JAR for 0.10.1");
      yield* importJar(jar, pom, artifact, artifactId, "0.10.0", directory);
      const url = yield* read(
        join(
          directory,
          "io/github/stackanvil",
          artifactId,
          "0.10.0",
          `${artifactId}-0.10.0.jar.url`,
        ),
      );
      expect(url).toBe(
        `https://github.com/StackAnvil/patches/releases/download/stack-v0.10.0/${file}\n`,
      );
    }),
  { layer: platformLayer },
);

effectTest(
  "Maven publishes checksums and a release URL without storing the JAR in Git",
  () =>
    Effect.gen(function* () {
      const { join } = yield* Path.Path;
      const directory = yield* temporaryDirectory("stackanvil-maven-artifact-");
      const bytes = Buffer.from("release JAR");
      const file = "viafabricplus-bedrock-1.2.1-StackAnvil.jar";
      const jar = join(directory, file);
      const pom = join(directory, "pom.xml");
      yield* write(jar, bytes);
      yield* write(
        pom,
        "<project><groupId>source</groupId><artifactId>addon</artifactId><version>1</version></project>",
      );
      const artifact = { file, sha256: yield* hex(Digest.sha256, bytes) };
      const repository = join(directory, "repository");
      const artifactId = "viafabricplus-bedrock-stackanvil";
      yield* importJar(jar, pom, artifact, artifactId, "0.4.4", repository);
      const versionDir = join(repository, "io/github/stackanvil", artifactId, "0.4.4");
      const name = `${artifactId}-0.4.4.jar`;
      const entries = yield* list(versionDir);
      expect(entries).not.toContain(name);
      const url = yield* read(join(versionDir, `${name}.url`));
      expect(url).toBe(
        `https://github.com/StackAnvil/patches/releases/download/stack-v0.4.4/${file}\n`,
      );
      for (const [extension, algorithm] of [
        ["sha1", Digest.sha1],
        ["sha256", Digest.sha256],
      ] as const) {
        const checksum = yield* read(join(versionDir, `${name}.${extension}`));
        const expected = yield* hex(algorithm, bytes);
        expect(checksum).toBe(`${expected}\n`);
      }
      const publishedPom = yield* read(join(versionDir, `${artifactId}-0.4.4.pom`));
      expect(publishedPom).toContain("<version>0.4.4</version>");
      const duplicate = yield* Effect.flip(
        importJar(jar, pom, artifact, artifactId, "0.4.4", repository),
      );
      expect(duplicate.message).toContain("already has Maven files");
      const mismatch = yield* Effect.flip(
        importJar(jar, pom, { ...artifact, sha256: "wrong" }, artifactId, "0.4.5", repository),
      );
      expect(mismatch).toBeInstanceOf(ChecksumMismatchError);
      expect(mismatch.message).toBe(`SHA-256 mismatch: ${file}`);
    }),
  { layer: platformLayer },
);

test("Maven accepts a release when a later add-on upload fails", () => {
  expect(
    hasPublishedRelease([
      { name: "build", conclusion: "success" },
      { name: "publish", conclusion: "success" },
      { name: "publish_addon / publish (modrinth)", conclusion: "failure" },
    ]),
  ).toBe(true);
  expect(
    hasPublishedRelease([
      { name: "build", conclusion: "success" },
      { name: "publish", conclusion: "failure" },
    ]),
  ).toBe(false);
});

test("generated CubeConverter dependency uses this release's Maven coordinate", () => {
  const source = `<project><groupId>source</groupId><artifactId>source</artifactId><version>1</version><dependencies><dependency><groupId>org.oryxel.cube</groupId><artifactId>cubeconverter</artifactId><version>1.3-StackAnvil</version></dependency></dependencies></project>`;
  const pom = rewritePom(source, "viafabricplus-bedrock-stackanvil", "0.2.0");
  expect(pom).toContain(
    "<artifactId>cubeconverter-stackanvil</artifactId><version>0.2.0</version>",
  );
  expect(pom).not.toContain("<artifactId>cubeconverter</artifactId>");
});

test("ViaProxy depends on the ViaBedrock artifact from the same release", () => {
  const source = `<project><groupId>net.raphimc</groupId><artifactId>ViaProxy</artifactId><version>3.4.14-StackAnvil</version><dependencies><dependency><groupId>net.raphimc</groupId><artifactId>ViaBedrock</artifactId><version>0.0.31-StackAnvil</version></dependency></dependencies></project>`;
  const pom = rewritePom(source, "viaproxy-stackanvil", "1.0.0");
  expect(pom).toContain("<artifactId>viabedrock-stackanvil</artifactId><version>1.0.0</version>");
});

test("the Bedrock add-on keeps its upstream ViaFabricPlus dependency", () => {
  const source = `<project><groupId>com.viaversion</groupId><artifactId>viafabricplus-bedrock</artifactId><version>1.1.1-StackAnvil</version><dependencies><dependency><groupId>com.viaversion</groupId><artifactId>viafabricplus</artifactId><version>5.1.1</version></dependency></dependencies></project>`;
  const pom = rewritePom(source, "viafabricplus-bedrock-stackanvil", "1.0.0");
  expect(pom).toContain(
    "<groupId>com.viaversion</groupId><artifactId>viafabricplus</artifactId><version>5.1.1</version>",
  );
});

effectTest(
  "release import checks every public JAR against its build manifest",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const { join } = yield* Path.Path;
      const directory = yield* temporaryDirectory("stackanvil-maven-import-");
      const jars = join(directory, "jars");
      yield* fs.makeDirectory(jars);
      const projects = ["viabedrock", "viafabricplus-bedrock", "cubeconverter", "viaproxy"];
      for (const project of projects) {
        const built = join(directory, "build", project);
        yield* makeDirectory(built);
        const file = `${project}-StackAnvil.jar`;
        const bytes = Buffer.from(project);
        yield* write(join(jars, file), bytes);
        yield* write(join(built, "pom.xml"), "<project/>");
        const manifest = {
          target: project,
          artifacts: [{ file, sha256: yield* hex(Digest.sha256, bytes) }],
        };
        const json = yield* toJson(manifest);
        yield* write(join(built, "manifest.json"), json);
      }

      yield* validateReleaseInputs(directory);

      const upstreamJar = join(jars, "ViaFabricPlus-5.1.1.jar");
      yield* write(upstreamJar, "upstream artifact");
      const unexpected = yield* Effect.flip(validateReleaseInputs(directory));
      expect(unexpected.message).toBe("Unexpected release JAR: ViaFabricPlus-5.1.1.jar");
      yield* fs.remove(upstreamJar);

      const changed = join(jars, "viabedrock-StackAnvil.jar");
      const original = yield* read(changed);
      yield* write(changed, `${original} changed`);
      const mismatch = yield* Effect.flip(validateReleaseInputs(directory));
      expect(mismatch.message).toBe("SHA-256 mismatch: viabedrock-StackAnvil.jar");

      const manifest = join(directory, "build", "viabedrock", "manifest.json");
      yield* write(manifest, "{");
      const malformed = yield* Effect.flip(validateReleaseInputs(directory));
      expect(malformed.message).toBe(`Unexpected JSON shape in ${manifest}`);
    }),
  { layer: platformLayer },
);

const cubeVersion = "2.9.6-StackAnvil.0.10.11";

function cubeCoordinate(id: string, version = cubeVersion) {
  return `<groupId>org.oryxel.cube</groupId><artifactId>${id}</artifactId><version>${version}</version>`;
}

test("adapter and library dependencies follow the consumer release", () => {
  const dependencies = [
    "vv-json",
    "molang",
    "molang-modern",
    "image-io",
    "vv-pack-io",
    "vv-json-ui",
  ]
    .map((name) => `<dependency>${cubeCoordinate(name)}</dependency>`)
    .join("");
  const pom = rewritePom(
    `<project>${cubeCoordinate("example")}<dependencies>${dependencies}</dependencies></project>`,
    "viabedrock-stackanvil",
    "0.10.11",
  );
  expect(pom).not.toContain("org.oryxel.cube");
  expect(pom).toContain(
    "<artifactId>cubeconverter-stackanvil</artifactId><version>0.10.11</version>",
  );
  expect(pom).toContain(
    "<artifactId>cubeconverter-vv-json-ui-stackanvil</artifactId><version>0.10.11</version>",
  );
  expect(pom).not.toContain("-StackAnvil.");
});

effectTest(
  "CubeConverter dependencies require the released module JAR and its matching POM",
  () =>
    Effect.gen(function* () {
      const { join } = yield* Path.Path;
      const directory = yield* temporaryDirectory("stackanvil-cube-");
      const jars = join(directory, "jars");
      yield* makeDirectory(jars);
      const adapter = join(directory, "build", "cubeconverter");
      const manifestFile = join(adapter, "manifest.json");
      const dependency = join(directory, "build", "viabedrock", "pom.xml");
      const artifact = Effect.fnUntraced(function* (name: string) {
        const file = `${name}-${cubeVersion}.jar`;
        const bytes = Buffer.from(name);
        yield* write(join(jars, file), bytes);
        return { file, sha256: yield* hex(Digest.sha256, bytes) };
      });
      for (const project of ["viabedrock", "viafabricplus-bedrock", "cubeconverter", "viaproxy"]) {
        const built = join(directory, "build", project);
        yield* makeDirectory(built);
        yield* write(join(built, "pom.xml"), "<project/>");
        const primary = yield* artifact(project);
        const manifest = yield* toJson({ target: project, artifacts: [primary] });
        yield* write(join(built, "manifest.json"), manifest);
      }
      const requires = (name: string, version = cubeVersion) =>
        write(
          dependency,
          `<project><dependencies><dependency>${cubeCoordinate(name, version)}</dependency></dependencies></project>`,
        );
      yield* requires("molang");
      const missing = yield* Effect.flip(validateReleaseInputs(directory));
      expect(missing.message).toContain("molang");

      const library = yield* artifact("molang");
      const pom = `<project>${cubeCoordinate("molang")}</project>`;
      yield* makeDirectory(join(adapter, "maven"));
      const pomFile = join(adapter, "maven", `molang-${cubeVersion}.pom`);
      yield* write(pomFile, pom);
      const module = {
        name: "molang",
        ...library,
        pomSha256: yield* hex(Digest.sha256, Buffer.from(pom)),
      };
      const primary = yield* artifact("cubeconverter");
      const save = Effect.fnUntraced(function* (auxiliaryArtifacts: readonly (typeof module)[]) {
        const manifest = yield* toJson({
          target: "cubeconverter",
          artifacts: [primary],
          auxiliaryArtifacts,
        });
        yield* write(manifestFile, manifest);
      });
      yield* save([module]);
      yield* validateReleaseInputs(directory);
      yield* requires("vv-json");
      yield* validateReleaseInputs(directory);
      yield* requires("molang", "2.9.6-StackAnvil.0.10.10");
      expect((yield* Effect.flip(validateReleaseInputs(directory))).message).toContain("0.10.10");
      yield* requires("molang");
      yield* save([module, module]);
      expect((yield* Effect.flip(validateReleaseInputs(directory))).message).toContain("Duplicate");
      yield* save([{ ...module, file: "molang-2.9.6-StackAnvil.0.10.10.jar" }]);
      expect((yield* Effect.flip(validateReleaseInputs(directory))).message).toContain("0.10.10");
      yield* save([module]);
      yield* write(pomFile, "different");
      expect((yield* Effect.flip(validateReleaseInputs(directory))).message).toContain(
        "SHA-256 mismatch",
      );
      yield* write(pomFile, pom);
      yield* write(join(jars, library.file), "different");
      expect((yield* Effect.flip(validateReleaseInputs(directory))).message).toContain(
        "SHA-256 mismatch",
      );
    }),
  { layer: platformLayer },
);

const forkVersion = "0.24.6.0-stackanvil.2";

function forkDependency(artifactId: string, version: string): string {
  return `<dependency><groupId>dev.opencollab</groupId><artifactId>${artifactId}</artifactId><version>${version}</version><exclusions><exclusion><groupId>*</groupId><artifactId>*</artifactId></exclusion></exclusions></dependency>`;
}

test("only StackAnvil versions of dev.opencollab dependencies count as fork dependencies", () => {
  const pom = `<project><dependencies>${forkDependency("libdatachannel-java", forkVersion)}${forkDependency("libdatachannel-java-arch-detect", "0.24.6.0-SNAPSHOT")}<dependency><groupId>org.slf4j</groupId><artifactId>slf4j-api</artifactId><version>2.0.18</version></dependency></dependencies></project>`;
  expect(forkDependencies(pom)).toEqual([`libdatachannel-java:${forkVersion}`]);
});

effectTest(
  "a release that depends on the fork publishes its pinned POMs and JAR URLs",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const { join } = yield* Path.Path;
      const directory = yield* temporaryDirectory("stackanvil-maven-fork-");
      const artifacts = ["libdatachannel-java", "libdatachannel-java-arch-detect"];
      const files = new Map<string, Buffer>();
      for (const artifactId of artifacts) {
        const stem = `${artifactId}-${forkVersion}`;
        files.set(`${stem}.jar`, Buffer.from(`${artifactId} JAR`));
        files.set(
          `${stem}.pom`,
          Buffer.from(
            `<project><groupId>dev.opencollab</groupId><artifactId>${artifactId}</artifactId><version>${forkVersion}</version></project>`,
          ),
        );
      }
      const sha256 = (name: string) => hex(Digest.sha256, files.get(name) ?? new Uint8Array());
      const pin = {
        repository: "StackAnvil/libdatachannel-java",
        tag: `v${forkVersion}`,
        commit: "3a7e390e784fa6f8b2c3a4030dd4b8cbdb6671b6",
        version: forkVersion,
        artifacts: {} as Record<string, { jarSha256: string; pomSha256: string }>,
      };
      for (const artifactId of artifacts) {
        const stem = `${artifactId}-${forkVersion}`;
        const jarSha256 = yield* sha256(`${stem}.jar`);
        const pomSha256 = yield* sha256(`${stem}.pom`);
        pin.artifacts[artifactId] = { jarSha256, pomSha256 };
      }
      let served = files;
      const gh = fakeGitHub((args) => {
        if (args[0] === "api") {
          expect(args.at(-1)).toBe(
            "repos/StackAnvil/patches/contents/libdatachannel.json?ref=stack-v0.7.2",
          );
          return toJson(pin);
        }
        if (args.slice(0, 2).join(" ") !== "release download") return null;
        const target = args[args.indexOf("--dir") + 1] ?? "";
        const patterns = args.flatMap((arg, index) => {
          const name = args[index + 1];
          return arg === "--pattern" && name !== undefined ? [name] : [];
        });
        // gh writes the release assets into --dir before it returns.
        return fs
          .makeDirectory(target, { recursive: true })
          .pipe(
            Effect.andThen(
              Effect.forEach(
                patterns,
                (name) => fs.writeFile(join(target, name), served.get(name) ?? new Uint8Array()),
                { concurrency: 1 },
              ),
            ),
            Effect.as(""),
          );
      });
      const pom = join(directory, "pom.xml");
      yield* write(
        pom,
        `<project><dependencies>${forkDependency("libdatachannel-java-arch-detect", forkVersion)}</dependencies></project>`,
      );
      const repository = join(directory, "repository");
      const imported = () =>
        importForkDependencies(
          "stack-v0.7.2",
          [pom],
          repository,
          join(directory, "downloads"),
        ).pipe(gh.provide);

      // A tampered release asset is rejected before anything is published.
      served = new Map([
        ...files,
        [`libdatachannel-java-${forkVersion}.jar`, Buffer.from("other")],
      ]);
      const tampered = yield* Effect.flip(imported());
      expect(tampered.message).toBe(`SHA-256 mismatch: libdatachannel-java-${forkVersion}.jar`);
      served = files;

      yield* imported();
      for (const artifactId of artifacts) {
        const artifactDir = join(repository, "dev/opencollab", artifactId);
        const stem = `${artifactId}-${forkVersion}`;
        const versions = yield* list(artifactDir);
        expect(versions).toEqual([forkVersion]);
        const publishedFiles = yield* list(join(artifactDir, forkVersion));
        expect(publishedFiles.toSorted()).toEqual(
          [".jar.sha1", ".jar.sha256", ".jar.url", ".pom", ".pom.sha1", ".pom.sha256"].map(
            (suffix) => `${stem}${suffix}`,
          ),
        );
        const url = yield* read(join(artifactDir, forkVersion, `${stem}.jar.url`));
        expect(url).toBe(
          `https://github.com/StackAnvil/libdatachannel-java/releases/download/v${forkVersion}/${stem}.jar\n`,
        );
        const sha1 = yield* read(join(artifactDir, forkVersion, `${stem}.jar.sha1`));
        const expected = yield* hex(Digest.sha1, files.get(`${stem}.jar`) ?? new Uint8Array());
        expect(sha1).toBe(`${expected}\n`);
      }

      // Another release with the same pin reuses the published files without a download.
      const downloadCount = () => gh.calls.filter((call) => call.startsWith("release")).length;
      const before = downloadCount();
      yield* imported();
      expect(downloadCount()).toBe(before);

      // A pin that disagrees with the published files stops the import.
      pin.artifacts["libdatachannel-java"] = { jarSha256: "changed", pomSha256: "changed" };
      const changedPin = yield* Effect.flip(imported());
      expect(changedPin.message).toBe(`SHA-256 mismatch: libdatachannel-java-${forkVersion}`);

      // A POM that needs a fork version the release did not pin stops the import.
      pin.version = "0.24.6.0-stackanvil.3";
      pin.tag = "v0.24.6.0-stackanvil.3";
      const unpinned = yield* Effect.flip(imported());
      expect(unpinned.message).toBe(
        `stack-v0.7.2 depends on dev.opencollab:libdatachannel-java-arch-detect:${forkVersion}, which libdatachannel.json does not pin`,
      );
    }),
  { layer: platformLayer },
);

effectTest(
  "a damaged OreUI publication leaves every module unpublished",
  () =>
    Effect.gen(function* () {
      const path = yield* Path.Path;
      const fs = yield* FileSystem.FileSystem;
      const source = yield* temporaryDirectory("oreui-source-");
      const site = yield* temporaryDirectory("oreui-site-");
      const tree = "a".repeat(64);
      const version = `0.1.1-dev.${tree}`;
      const directory = path.join(source, "oreui-core", version);
      yield* fs.makeDirectory(directory, { recursive: true });
      const jar = path.join(directory, `oreui-core-${version}.jar`);
      yield* write(jar, "changed");
      yield* write(`${jar}.sha256`, "0".repeat(64));
      const error = yield* Effect.flip(importLibrary("oreui", source, version, site));
      expect(error).toBeInstanceOf(ChecksumMismatchError);
      const entries = yield* list(site);
      expect(entries).toEqual([]);
    }),
  { layer: platformLayer },
);

effectTest(
  "development imports cannot select stable coordinates or paths outside the module",
  () =>
    Effect.gen(function* () {
      const directory = yield* temporaryDirectory("invalid-version-");
      for (const version of [
        "0.2.0",
        "../other",
        `0.2.0-dev.${"a".repeat(63)}`,
        `0.2.0-dev.${"g".repeat(64)}`,
      ]) {
        const error = yield* Effect.flip(
          importLibrary("bedrock-bom", directory, version, directory),
        );
        expect(error.message).toContain("Invalid library development version");
      }
      const remaining = yield* list(directory);
      expect(remaining).toEqual([]);
    }),
  { layer: platformLayer },
);

for (const library of singleModuleLibraries) {
  effectTest(
    `${library} publishes only verified files and cannot overwrite a version`,
    () =>
      Effect.gen(function* () {
        const path = yield* Path.Path;
        const fs = yield* FileSystem.FileSystem;
        const source = yield* temporaryDirectory("library-source-");
        const site = yield* temporaryDirectory("library-site-");
        const tree = "b".repeat(64);
        const version = `0.7.0-dev.${tree}`;
        const directory = path.join(source, library, version);
        yield* fs.makeDirectory(directory, { recursive: true });
        const data = new TextEncoder().encode("test publication");
        const hash = yield* hex(Digest.sha256, data);
        for (const suffix of library === "bedrock-bom"
          ? [".pom", ".module"]
          : [".jar", "-sources.jar", ".pom", ".module"]) {
          const file = path.join(directory, `${library}-${version}${suffix}`);
          yield* write(file, data);
          yield* write(`${file}.sha256`, hash);
        }
        yield* write(path.join(directory, "extra.jar"), data);
        yield* importLibrary(library, source, version, site);
        const publicationDir = path.join(site, "net/pistonmaster/stackanvil", library, version);
        const files = yield* list(publicationDir);
        expect(files).not.toContain("extra.jar");
        const content = yield* read(path.join(publicationDir, `${library}-${version}.pom`));
        expect(files.includes(`${library}-${version}.jar`)).toBe(library !== "bedrock-bom");
        expect(content).toBe("test publication");
        const error = yield* Effect.flip(importLibrary(library, source, version, site));
        expect(error.message).toContain("Already published");
      }),
    { layer: platformLayer },
  );
}
