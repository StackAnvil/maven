import * as BunCrypto from "@effect/platform-bun/BunCrypto";
import { runMain } from "@effect/platform-bun/BunRuntime";
import * as BunServices from "@effect/platform-bun/BunServices";
import {
  Cause,
  Console,
  Context,
  DateTime,
  Effect,
  FileSystem,
  Layer,
  Option,
  Path,
  type PlatformError,
  Record,
  Schema,
  Stream,
} from "effect";
import { Digest } from "effect/crypto";
import { ChildProcess, ChildProcessSpawner } from "effect/process";

/** The repository, Maven site, import workspace and import state paths. */
const layout = Effect.gen(function* () {
  const path = yield* Path.Path;
  const root = path.join(import.meta.dir, "..");
  return {
    path,
    root,
    site: path.join(root, "site"),
    incoming: path.join(root, ".incoming"),
    stateFile: path.join(root, "imported-releases.json"),
  };
});
export const projects = [
  "viabedrock",
  "viafabricplus-bedrock",
  "cubeconverter",
  "viaproxy",
] as const;
const sourceRepository = "StackAnvil/patches";
const group = "io.github.stackanvil";
const groupPath = "io/github/stackanvil";
const releaseTag = /^stack-v\d+\.\d+\.\d+$/u;
const forkRepository = "StackAnvil/libdatachannel-java";
const forkGroup = "dev.opencollab";
const forkGroupPath = "dev/opencollab";
const forkVersion = /^\d+(?:\.\d+)*-stackanvil\.\d+$/u;

function describe(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause);
}

/** A `gh` command failed or could not start. */
// oxlint-disable-next-line unicorn/throw-new-error -- Schema.TaggedError is a class factory.
export class CommandError extends Schema.TaggedError<
  CommandError,
  { readonly brand: unique symbol }
>()("CommandError", {
  args: Schema.Array(Schema.String),
  cause: Schema.Unknown,
}) {
  public override get message() {
    return describe(this.cause);
  }
}

/** A file system operation failed. */
// oxlint-disable-next-line unicorn/throw-new-error -- Schema.TaggedError is a class factory.
export class FileError extends Schema.TaggedError<FileError, { readonly brand: unique symbol }>()(
  "FileError",
  {
    operation: Schema.String,
    path: Schema.String,
    cause: Schema.Unknown,
  },
) {
  public override get message() {
    return `Could not ${this.operation} ${this.path}: ${describe(this.cause)}`;
  }
}

/** A file or `gh` response is not valid JSON or has an unexpected shape. */
// oxlint-disable-next-line unicorn/throw-new-error -- Schema.TaggedError is a class factory.
export class JsonShapeError extends Schema.TaggedError<
  JsonShapeError,
  { readonly brand: unique symbol }
>()("JsonShapeError", {
  source: Schema.String,
  cause: Schema.Unknown,
}) {
  public override get message() {
    return `Unexpected JSON shape in ${this.source}`;
  }
}

/** A downloaded JAR does not match the SHA-256 in its build manifest. */
// oxlint-disable-next-line unicorn/throw-new-error -- Schema.TaggedError is a class factory.
export class ChecksumMismatchError extends Schema.TaggedError<
  ChecksumMismatchError,
  { readonly brand: unique symbol }
>()("ChecksumMismatchError", {
  file: Schema.String,
}) {
  public override get message() {
    return `SHA-256 mismatch: ${this.file}`;
  }
}

/** The release or its inputs cannot be imported as requested. */
// oxlint-disable-next-line unicorn/throw-new-error -- Schema.TaggedError is a class factory.
export class ReleaseImportError extends Schema.TaggedError<
  ReleaseImportError,
  { readonly brand: unique symbol }
>()("ReleaseImportError", {
  message: Schema.String,
}) {}

/** Runs the GitHub CLI and returns its trimmed standard output. */
export class GitHubCli extends Context.Service<
  GitHubCli,
  { readonly run: (args: readonly string[]) => Effect.Effect<string, CommandError> }
>()("stackanvil-maven/scripts/import-release/GitHubCli") {}

/**
 * Runs a command in `cwd` and returns its trimmed standard output. A command that cannot start or
 * exits with a non-zero code fails with its standard error. Interruption kills the process.
 */
export const runCommand = (command: string, args: readonly string[], cwd: string) =>
  Effect.gen(function* () {
    const child = yield* ChildProcess.make(command, args, { cwd });
    const [stdout, stderr, exitCode] = yield* Effect.all(
      [
        child.stdout.pipe(Stream.decodeText, Stream.mkString),
        child.stderr.pipe(Stream.decodeText, Stream.mkString),
        child.exitCode,
      ],
      { concurrency: "unbounded" },
    );
    if (exitCode !== 0) {
      return yield* CommandError.make({
        args,
        cause: `Command failed with exit code ${exitCode}: ${command} ${args.join(" ")}\n${stderr}`,
      });
    }
    return stdout.trim();
  }).pipe(
    Effect.scoped,
    Effect.catchTag("PlatformError", (cause) => Effect.fail(CommandError.make({ args, cause }))),
  );

export const GitHubCliLive = Layer.effect(
  GitHubCli,
  Effect.gen(function* () {
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
    const { root } = yield* layout;
    return {
      run: (args) =>
        runCommand("gh", args, root).pipe(
          Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
        ),
    };
  }),
);

export const cubeModules = [
  "molang",
  "molang-modern",
  "image-io",
  "vv-pack-io",
  "vv-json-ui",
] as const;
const ArtifactSchema = Schema.Struct({ file: Schema.String, sha256: Schema.String });
const ManifestSchema = Schema.Struct({
  target: Schema.String,
  artifacts: Schema.Array(ArtifactSchema),
  auxiliaryArtifacts: Schema.Struct({
    name: Schema.Literals(cubeModules),
    file: Schema.String,
    sha256: Schema.String,
    pomSha256: Schema.String,
  }).pipe(Schema.Array, Schema.optionalKey),
});
const ReleaseRunSchema = Schema.Struct({
  databaseId: Schema.Int,
  headBranch: Schema.optional(Schema.String),
  headSha: Schema.optional(Schema.String),
  number: Schema.optional(Schema.Int),
  createdAt: Schema.optional(Schema.String),
  updatedAt: Schema.optional(Schema.String),
});
const ReleaseJobSchema = Schema.Struct({ name: Schema.String, conclusion: Schema.String });
const ReleaseSchema = Schema.Struct({
  tagName: Schema.String,
  publishedAt: Schema.NullOr(Schema.String),
  isDraft: Schema.Boolean,
  isPrerelease: Schema.Boolean,
});

type Artifact = typeof ArtifactSchema.Type;
type ReleaseRun = typeof ReleaseRunSchema.Type;
type ReleaseJob = typeof ReleaseJobSchema.Type;

/** Parses JSON from a file or the GitHub CLI and checks its shape. */
function parseJson<S extends Schema.Decoder<unknown>>(schema: S, text: string, source: string) {
  return Schema.decodeEffect(Schema.fromJsonString(schema))(text).pipe(
    Effect.mapError((cause) => JsonShapeError.make({ source, cause })),
  );
}

/** Runs a FileSystem operation and reports its failure as a FileError for `path`. */
function fileOperation<A>(
  operation: string,
  path: string,
  run: (fs: FileSystem.FileSystem) => Effect.Effect<A, PlatformError.PlatformError>,
): Effect.Effect<A, FileError, FileSystem.FileSystem> {
  return Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    return yield* run(fs);
  }).pipe(Effect.mapError((cause) => FileError.make({ operation, path, cause })));
}

const readBytes = (path: string) => fileOperation("read", path, (fs) => fs.readFile(path));
const readText = (path: string) => fileOperation("read", path, (fs) => fs.readFileString(path));
const write = (path: string, contents: string | Uint8Array) =>
  fileOperation("write", path, (fs) =>
    typeof contents === "string"
      ? fs.writeFileString(path, contents)
      : fs.writeFile(path, contents),
  );
const makeDirectory = (path: string) =>
  fileOperation("create", path, (fs) => fs.makeDirectory(path, { recursive: true }));
const remove = (path: string) =>
  fileOperation("remove", path, (fs) => fs.remove(path, { recursive: true, force: true }));
const listDirectory = (path: string) => fileOperation("list", path, (fs) => fs.readDirectory(path));
const exists = (path: string) => fileOperation("check", path, (fs) => fs.exists(path));

const readManifest = (path: string) =>
  readText(path).pipe(Effect.flatMap((text) => parseJson(ManifestSchema, text, path)));

type Publication = {
  artifact: Artifact;
  artifactId: string;
  pomSource: string;
  pomSha256?: string;
};

/** Older builds have one JAR per project. New CubeConverter builds include its Maven libraries. */
const readPublications = Effect.fn("readPublications")(function* (directory: string) {
  const { path } = yield* layout;
  const publications: Publication[] = [];
  for (const project of projects) {
    const build = path.join(directory, "build", project);
    const manifest = yield* readManifest(path.join(build, "manifest.json"));
    const [artifact] = manifest.artifacts;
    if (manifest.target !== project || manifest.artifacts.length !== 1 || artifact === undefined) {
      return yield* ReleaseImportError.make({
        message: `Expected one fully patched artifact for ${project}`,
      });
    }
    publications.push({
      artifact,
      artifactId: `${project}-stackanvil`,
      pomSource: path.join(build, "pom.xml"),
    });
    for (const library of manifest.auxiliaryArtifacts ?? []) {
      if (
        project !== "cubeconverter" ||
        !/^cubeconverter-[\w.+-]+\.jar$/u.test(artifact.file) ||
        library.file !== artifact.file.replace(/^cubeconverter-/u, `${library.name}-`)
      ) {
        return yield* ReleaseImportError.make({
          message: `Invalid CubeConverter library: ${library.file}`,
        });
      }
      publications.push({
        artifact: library,
        artifactId: `cubeconverter-${library.name}-stackanvil`,
        pomSource: path.join(build, "maven", library.file.replace(/\.jar$/u, ".pom")),
        pomSha256: library.pomSha256,
      });
    }
  }
  return publications;
});

const stackDependencies = new Map([
  ["org.oryxel.cube:cubeconverter", "cubeconverter-stackanvil"],
  ["org.oryxel.cube:vv-json", "cubeconverter-stackanvil"],
  ...cubeModules.map(
    (name) => [`org.oryxel.cube:${name}`, `cubeconverter-${name}-stackanvil`] as const,
  ),
  ["net.raphimc:ViaBedrock", "viabedrock-stackanvil"],
]);

/** Returns the lowercase hex digest of `bytes`. */
const checksum = Effect.fnUntraced(function* (bytes: Uint8Array, algorithm: Digest.Algorithm) {
  const digest = yield* Digest.Digest;
  return yield* digest.digestHex(algorithm, bytes);
});

const checksumFiles = [
  ["sha1", Digest.sha1],
  ["sha256", Digest.sha256],
] as const;

const writeChecksums = Effect.fn("writeChecksums")(function* (file: string, bytes?: Uint8Array) {
  const contents = bytes ?? (yield* readBytes(file));
  for (const [extension, algorithm] of checksumFiles) {
    const hex = yield* checksum(contents, algorithm);
    yield* write(`${file}.${extension}`, `${hex}\n`);
  }
});

export function rewritePom(source: string, artifactId: string, version: string): string {
  return source
    .replace(
      / {2}<!-- This module was also published[\s\S]*? {2}<!-- do_not_remove: published-with-gradle-metadata -->\n/u,
      "",
    )
    .replace(/<groupId>[^<]+<\/groupId>/u, `<groupId>${group}</groupId>`)
    .replace(/<artifactId>[^<]+<\/artifactId>/u, `<artifactId>${artifactId}</artifactId>`)
    .replace(/<version>[^<]+<\/version>/u, `<version>${version}</version>`)
    .replaceAll(/<dependency>([\s\S]*?)<\/dependency>/gu, (dependency) => {
      const oldGroup = /<groupId>([^<]+)<\/groupId>/u.exec(dependency)?.[1];
      const oldArtifact = /<artifactId>([^<]+)<\/artifactId>/u.exec(dependency)?.[1];
      const replacement = stackDependencies.get(`${oldGroup}:${oldArtifact}`);
      if (replacement === undefined) return dependency;
      return dependency
        .replace(/<groupId>[^<]+<\/groupId>/u, `<groupId>${group}</groupId>`)
        .replace(/<artifactId>[^<]+<\/artifactId>/u, `<artifactId>${replacement}</artifactId>`)
        .replace(/<version>[^<]+<\/version>/u, `<version>${version}</version>`);
    });
}

const updateMetadata = Effect.fn("updateMetadata")(function* (artifactId: string) {
  const { path, site } = yield* layout;
  const dir = path.join(site, groupPath, artifactId);
  const entries = yield* fileOperation("list", dir, (fs) => fs.readDirectoryEntries(dir));
  const versions = entries
    .filter((entry) => entry.type === "Directory")
    .map((entry) => entry.name)
    .toSorted((a, b) => a.localeCompare(b, undefined, { numeric: true }));
  const latest = versions.at(-1);
  if (latest === undefined) {
    return yield* ReleaseImportError.make({ message: `No Maven versions for ${artifactId}` });
  }
  const now = yield* DateTime.now;
  const timestamp = DateTime.formatIso(now)
    .replaceAll(/[-:TZ.]/gu, "")
    .slice(0, 14);
  const xml = `<?xml version="1.0" encoding="UTF-8"?>\n<metadata>\n  <groupId>${group}</groupId>\n  <artifactId>${artifactId}</artifactId>\n  <versioning>\n    <latest>${latest}</latest>\n    <release>${latest}</release>\n    <versions>\n${versions.map((version) => `      <version>${version}</version>`).join("\n")}\n    </versions>\n    <lastUpdated>${timestamp}</lastUpdated>\n  </versioning>\n</metadata>\n`;
  const metadata = path.join(dir, "maven-metadata.xml");
  yield* write(metadata, xml);
  yield* writeChecksums(metadata);
});

/** Writes the POM, checksums, and release download URL for one verified JAR. */
export const importJar = Effect.fn("importJar")(function* (
  source: string,
  pomSource: string,
  artifact: Artifact,
  artifactId: string,
  version: string,
  repository?: string,
) {
  if (
    !artifact.file.endsWith("-StackAnvil.jar") &&
    !artifact.file.endsWith(`-StackAnvil.${version}.jar`)
  ) {
    return yield* ReleaseImportError.make({
      message: `Expected a StackAnvil JAR for ${version}: ${artifact.file}`,
    });
  }
  const { path, site } = yield* layout;
  const jar = yield* readBytes(source);
  if ((yield* checksum(jar, Digest.sha256)) !== artifact.sha256) {
    return yield* ChecksumMismatchError.make({ file: artifact.file });
  }
  const versionDir = path.join(repository ?? site, groupPath, artifactId, version);
  if (yield* exists(versionDir)) {
    return yield* ReleaseImportError.make({
      message: `Release ${version} already has Maven files for ${artifactId}`,
    });
  }
  yield* makeDirectory(versionDir);
  const jarFile = path.join(versionDir, `${artifactId}-${version}.jar`);
  const pomFile = path.join(versionDir, `${artifactId}-${version}.pom`);
  const download = `https://github.com/${sourceRepository}/releases/download/stack-v${version}/${encodeURIComponent(artifact.file)}`;
  yield* write(`${jarFile}.url`, `${download}\n`);
  const pom = yield* readText(pomSource);
  yield* write(pomFile, rewritePom(pom, artifactId, version));
  yield* writeChecksums(jarFile, jar);
  yield* writeChecksums(pomFile);
});

const ForkChecksumsSchema = Schema.Struct({ jarSha256: Schema.String, pomSha256: Schema.String });
const ForkPinSchema = Schema.Struct({
  repository: Schema.String,
  tag: Schema.String,
  version: Schema.String,
  artifacts: Schema.Record(Schema.String, ForkChecksumsSchema),
});

type ForkPin = typeof ForkPinSchema.Type;
type ForkChecksums = typeof ForkChecksumsSchema.Type;

/** Lists the StackAnvil libdatachannel-java fork dependencies of a POM as `artifactId:version`. */
export function forkDependencies(pom: string): string[] {
  const found: string[] = [];
  for (const [dependency] of pom.matchAll(/<dependency>[\s\S]*?<\/dependency>/gu)) {
    const groupId = /<groupId>([^<]+)<\/groupId>/u.exec(dependency)?.[1];
    const artifactId = /<artifactId>([^<]+)<\/artifactId>/u.exec(dependency)?.[1];
    const version = /<version>([^<]+)<\/version>/u.exec(dependency)?.[1];
    if (groupId === forkGroup && version?.includes("-stackanvil.") === true)
      found.push(`${artifactId}:${version}`);
  }
  return found;
}

/** Reads the fork pin that StackAnvil/patches used to build a release. */
const readForkPin = Effect.fn("readForkPin")(function* (tag: string) {
  const gh = yield* GitHubCli;
  const output = yield* gh.run([
    "api",
    "-H",
    "Accept: application/vnd.github.raw+json",
    `repos/${sourceRepository}/contents/libdatachannel.json?ref=${tag}`,
  ]);
  return yield* parseJson(ForkPinSchema, output, `libdatachannel.json at ${tag}`);
});

/**
 * Writes the POM, checksums, and release download URL for one pinned fork artifact. An existing
 * version must match the pin, because the fork publishes immutable releases.
 */
const importForkArtifact = Effect.fn("importForkArtifact")(function* (
  pin: ForkPin,
  artifactId: string,
  checksums: ForkChecksums,
  repository: string,
  downloads: string,
) {
  const { path } = yield* layout;
  const stem = `${artifactId}-${pin.version}`;
  const versionDir = path.join(repository, forkGroupPath, artifactId, pin.version);
  const jarFile = path.join(versionDir, `${stem}.jar`);
  const pomFile = path.join(versionDir, `${stem}.pom`);
  const download = `https://github.com/${forkRepository}/releases/download/${pin.tag}/${stem}.jar`;
  if (yield* exists(versionDir)) {
    const pom = yield* readBytes(pomFile);
    const jarSha256 = (yield* readText(`${jarFile}.sha256`)).trim();
    const url = (yield* readText(`${jarFile}.url`)).trim();
    if (
      (yield* checksum(pom, Digest.sha256)) !== checksums.pomSha256 ||
      jarSha256 !== checksums.jarSha256 ||
      url !== download
    ) {
      return yield* ChecksumMismatchError.make({ file: stem });
    }
    return;
  }
  const directory = path.join(downloads, artifactId);
  yield* remove(directory);
  yield* makeDirectory(directory);
  const gh = yield* GitHubCli;
  yield* gh.run([
    "release",
    "download",
    pin.tag,
    "--repo",
    forkRepository,
    "--pattern",
    `${stem}.jar`,
    "--pattern",
    `${stem}.pom`,
    "--dir",
    directory,
  ]);
  const jar = yield* readBytes(path.join(directory, `${stem}.jar`));
  if ((yield* checksum(jar, Digest.sha256)) !== checksums.jarSha256) {
    return yield* ChecksumMismatchError.make({ file: `${stem}.jar` });
  }
  const pom = yield* readBytes(path.join(directory, `${stem}.pom`));
  if ((yield* checksum(pom, Digest.sha256)) !== checksums.pomSha256) {
    return yield* ChecksumMismatchError.make({ file: `${stem}.pom` });
  }
  const pomText = new TextDecoder().decode(pom);
  for (const [element, value] of [
    ["groupId", forkGroup],
    ["artifactId", artifactId],
    ["version", pin.version],
  ] as const) {
    if (!pomText.includes(`<${element}>${value}</${element}>`)) {
      return yield* ReleaseImportError.make({
        message: `${stem}.pom has an unexpected ${element}`,
      });
    }
  }
  yield* makeDirectory(versionDir);
  yield* write(`${jarFile}.url`, `${download}\n`);
  yield* write(pomFile, pom);
  yield* writeChecksums(jarFile, jar);
  yield* writeChecksums(pomFile, pom);
});

/**
 * Publishes the libdatachannel-java fork artifacts that a release's POMs depend on. The fork is
 * only available as GitHub release assets, so consumers could not resolve these POMs otherwise.
 * The artifacts keep their `dev.opencollab` coordinates because released POMs must not change.
 * This writes no `maven-metadata.xml`: a version list here could make dynamic upstream versions
 * select the fork.
 */
export const importForkDependencies = Effect.fn("importForkDependencies")(function* (
  tag: string,
  poms: readonly string[],
  repository?: string,
  downloads?: string,
) {
  const { path, site, incoming } = yield* layout;
  const referenced = new Set<string>();
  for (const pom of poms) {
    const text = yield* readText(pom);
    for (const dependency of forkDependencies(text)) referenced.add(dependency);
  }
  if (referenced.size === 0) return;
  const pin = yield* readForkPin(tag);
  if (
    pin.repository !== forkRepository ||
    !forkVersion.test(pin.version) ||
    pin.tag !== `v${pin.version}`
  ) {
    return yield* ReleaseImportError.make({
      message: `Unexpected libdatachannel-java pin at ${tag}: ${pin.repository}@${pin.tag}`,
    });
  }
  const pinned = new Set(Record.keys(pin.artifacts).map((id) => `${id}:${pin.version}`));
  const unpinned = [...referenced].find((dependency) => !pinned.has(dependency));
  if (unpinned !== undefined) {
    return yield* ReleaseImportError.make({
      message: `${tag} depends on ${forkGroup}:${unpinned}, which libdatachannel.json does not pin`,
    });
  }
  // Publish every pinned artifact so the fork's own dependencies on each other resolve too.
  for (const [artifactId, checksums] of Record.toEntries(pin.artifacts)) {
    yield* importForkArtifact(
      pin,
      artifactId,
      checksums,
      repository ?? site,
      downloads ?? path.join(incoming, "libdatachannel"),
    );
  }
});

export function hasPublishedRelease(jobs: readonly ReleaseJob[]): boolean {
  return ["build", "publish"].every((name) =>
    jobs.some((job) => job.name === name && job.conclusion === "success"),
  );
}

/** Returns the first run whose build and publication jobs both succeeded, if any. */
export const findPublishedRun = Effect.fn("findPublishedRun")(function* <E, R>(
  runs: readonly ReleaseRun[],
  loadJobs: (runId: number) => Effect.Effect<readonly ReleaseJob[], E, R>,
) {
  for (const candidate of runs) {
    const jobs = yield* loadJobs(candidate.databaseId);
    if (hasPublishedRelease(jobs)) return Option.some(candidate.databaseId);
  }
  return Option.none();
});

const listReleaseRuns = Effect.fn("listReleaseRuns")(function* (filter: readonly string[]) {
  const gh = yield* GitHubCli;
  const output = yield* gh.run([
    "run",
    "list",
    "--repo",
    sourceRepository,
    "--workflow",
    "release.yml",
    ...filter,
  ]);
  return yield* parseJson(Schema.Array(ReleaseRunSchema), output, "gh run list");
});

const releaseJobs = Effect.fn("releaseJobs")(function* (id: number) {
  const gh = yield* GitHubCli;
  const output = yield* gh.run([
    "run",
    "view",
    String(id),
    "--repo",
    sourceRepository,
    "--json",
    "jobs",
  ]);
  const result = yield* parseJson(
    Schema.Struct({ jobs: Schema.Array(ReleaseJobSchema) }),
    output,
    "gh run view",
  );
  return result.jobs;
});

const downloadValidation = Effect.fn("downloadValidation")(function* (tag: string) {
  const gh = yield* GitHubCli;
  return yield* gh.run([
    "release",
    "download",
    tag,
    "--repo",
    sourceRepository,
    "--pattern",
    "validation.json",
    "--output",
    "-",
  ]);
});

const matchesValidation = Effect.fn("matchesValidation")(function* (
  databaseId: number,
  directory: string,
  expected: string,
) {
  if (expected === "") return false;
  const gh = yield* GitHubCli;
  const { path } = yield* layout;
  const dir = path.join(directory, `validation-${databaseId}`);
  yield* gh.run([
    "run",
    "download",
    String(databaseId),
    "--repo",
    sourceRepository,
    "--name",
    "release-validation",
    "--dir",
    dir,
  ]);
  const actual = yield* readText(path.join(dir, "release.json"));
  return actual.trim() === expected;
});

const PublicationSchema = Schema.Struct({
  targetCommitish: Schema.String,
  isDraft: Schema.Boolean,
  isPrerelease: Schema.Boolean,
  assets: Schema.Array(Schema.Struct({ name: Schema.String })),
});

const passedReport = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({
      schema: Schema.Literal(1),
      revision: Schema.String,
      profile: Schema.Literal("release"),
      dirty: Schema.Literal(false),
      status: Schema.Literal("passed"),
    }),
  ),
);

// A maintainer can finish publishing the exact files after GitHub rejects the
// workflow's release step. Require both the source revision and build report.
const publishedAfterFailure = Effect.fn("publishedAfterFailure")(function* (
  candidates: readonly ReleaseRun[],
  tag: string,
  directory: string,
) {
  if (candidates.length === 0) return Option.none();
  const gh = yield* GitHubCli;
  const output = yield* gh.run([
    "release",
    "view",
    tag,
    "--repo",
    sourceRepository,
    "--json",
    "targetCommitish,isDraft,isPrerelease,assets",
  ]);
  const publication = yield* parseJson(PublicationSchema, output, "gh release view");
  if (
    publication.isDraft ||
    publication.isPrerelease ||
    !publication.assets.some((asset) => asset.name === "validation.json")
  )
    return Option.none();
  const matching = candidates.filter((run) => run.headSha === publication.targetCommitish);
  if (matching.length === 0) return Option.none();
  const expected = yield* downloadValidation(tag);
  const report = passedReport(expected);
  if (Option.isNone(report) || report.value.revision !== publication.targetCommitish)
    return Option.none();
  for (const run of matching) {
    if (yield* matchesValidation(run.databaseId, directory, expected))
      return Option.some(run.databaseId);
  }
  return Option.none();
});

// A manual rebuild can run on main and check out a different tag. GitHub does
// not expose its dispatch inputs in the run list. Compare the validation report
// attached to the release with the small report from the candidate build.
const dispatchedRun = Effect.fn("dispatchedRun")(function* (
  tag: string,
  directory: string,
  publishedAt?: string,
) {
  const runs = yield* listReleaseRuns([
    "--event",
    "workflow_dispatch",
    "--status",
    "completed",
    "--limit",
    "1000",
    "--json",
    "databaseId,number,createdAt,updatedAt",
  ]);
  const legacyNumber = /^stack-v0\.0\.(\d+)$/u.exec(tag)?.[1];
  if (legacyNumber !== undefined) {
    const legacy = yield* findPublishedRun(
      runs.filter((run) => run.number === Number(legacyNumber)),
      releaseJobs,
    );
    if (Option.isSome(legacy)) return legacy;
  }
  if (publishedAt === undefined) return Option.none();
  const validation = yield* Effect.cached(downloadValidation(tag));
  for (const { databaseId, createdAt, updatedAt } of runs) {
    if (
      createdAt === undefined ||
      updatedAt === undefined ||
      createdAt > publishedAt ||
      updatedAt < publishedAt
    )
      continue;
    const jobs = yield* releaseJobs(databaseId);
    if (!hasPublishedRelease(jobs)) continue;
    const expected = yield* validation;
    if (yield* matchesValidation(databaseId, directory, expected)) return Option.some(databaseId);
  }
  return Option.none();
});

/** Downloads the release build bundle. Returns false when no run published the release. */
export const downloadReleaseBuild = Effect.fn("downloadReleaseBuild")(function* (
  tag: string,
  directory?: string,
  publishedAt?: string,
) {
  const { path, incoming } = yield* layout;
  const gh = yield* GitHubCli;
  const runs = (yield* listReleaseRuns([
    "--branch",
    tag,
    "--event",
    "push",
    "--status",
    "completed",
    "--limit",
    "10",
    "--json",
    "databaseId,headBranch,headSha",
  ])).filter((entry) => entry.headBranch === tag);
  const destination = directory ?? incoming;
  const rejected: ReleaseRun[] = [];
  let runId = Option.none<number>();
  for (const run of runs) {
    const jobs = yield* releaseJobs(run.databaseId);
    if (hasPublishedRelease(jobs)) {
      runId = Option.some(run.databaseId);
      break;
    }
    if (
      run.headSha !== undefined &&
      jobs.some((job) => job.name === "build" && job.conclusion === "success") &&
      jobs.some((job) => job.name === "publish" && job.conclusion === "failure")
    )
      rejected.push(run);
  }
  if (Option.isNone(runId)) runId = yield* dispatchedRun(tag, destination, publishedAt);
  if (Option.isNone(runId)) runId = yield* publishedAfterFailure(rejected, tag, destination);
  if (Option.isNone(runId)) return false;
  yield* gh.run([
    "run",
    "download",
    String(runId.value),
    "--repo",
    sourceRepository,
    "--name",
    "release-bundle",
    "--dir",
    path.join(destination, "build"),
  ]);
  return true;
});

const listJars = (directory: string) =>
  listDirectory(directory).pipe(
    Effect.map((files) => files.filter((file) => file.endsWith(".jar"))),
  );

const downloadReleaseInputs = Effect.fn("downloadReleaseInputs")(function* (
  tag: string,
  publishedAt: string | null,
) {
  if (!(yield* downloadReleaseBuild(tag, undefined, publishedAt ?? undefined))) return false;
  const { path, incoming } = yield* layout;
  const gh = yield* GitHubCli;
  const jars = path.join(incoming, "jars");
  yield* makeDirectory(jars);
  const publications = yield* readPublications(incoming);
  const patterns = publications.flatMap(({ artifact }) => ["--pattern", artifact.file]);
  yield* gh.run([
    "release",
    "download",
    tag,
    "--repo",
    sourceRepository,
    ...patterns,
    "--dir",
    jars,
  ]);
  const downloaded = yield* listJars(jars);
  if (downloaded.length !== publications.length) {
    return yield* ReleaseImportError.make({
      message: `Expected ${publications.length} release JARs for ${tag}, found ${downloaded.length}`,
    });
  }
  return true;
});

/** Checks every downloaded JAR against its build manifest and rejects extra JARs. */
export const validateReleaseInputs = Effect.fn("validateReleaseInputs")(function* (
  inputs?: string,
) {
  const { path, incoming } = yield* layout;
  const directory = inputs ?? incoming;
  const expected = new Set<string>();
  const publications = yield* readPublications(directory);
  for (const { artifact, pomSource, pomSha256 } of publications) {
    if (expected.has(artifact.file)) {
      return yield* ReleaseImportError.make({ message: `Duplicate release JAR: ${artifact.file}` });
    }
    expected.add(artifact.file);
    const bytes = yield* readBytes(path.join(directory, "jars", artifact.file));
    if ((yield* checksum(bytes, Digest.sha256)) !== artifact.sha256) {
      return yield* ChecksumMismatchError.make({ file: artifact.file });
    }
    const pom = yield* readBytes(pomSource);
    if (pomSha256 !== undefined && (yield* checksum(pom, Digest.sha256)) !== pomSha256) {
      return yield* ChecksumMismatchError.make({ file: path.basename(pomSource) });
    }
    for (const [dependency] of new TextDecoder()
      .decode(pom)
      .matchAll(/<dependency>[\s\S]*?<\/dependency>/gu)) {
      if (!dependency.includes("<groupId>org.oryxel.cube</groupId>")) continue;
      const name = /<artifactId>([^<]+)<\/artifactId>/u.exec(dependency)?.[1];
      const version = /<version>([^<]+)<\/version>/u.exec(dependency)?.[1];
      const primary = name === "vv-json" || name === "cubeconverter";
      const file = `${primary ? "cubeconverter" : name}-${version}.jar`;
      if (!publications.some((item) => item.artifact.file === file)) {
        return yield* ReleaseImportError.make({
          message: `${artifact.file} requires missing CubeConverter library ${name}:${version}`,
        });
      }
    }
  }
  const jars = yield* listJars(path.join(directory, "jars"));
  const unexpected = jars.find((file) => !expected.has(file));
  if (unexpected !== undefined) {
    return yield* ReleaseImportError.make({ message: `Unexpected release JAR: ${unexpected}` });
  }
  return publications;
});

const ImportStateSchema = Schema.Array(Schema.String);
const encodeImportState = Schema.encodeEffect(
  Schema.fromJsonString(ImportStateSchema, { space: 2 }),
);
const RequestedTagSchema = Schema.UndefinedOr(Schema.String.check(Schema.isPattern(releaseTag)));

/** Stable public stack tags, oldest first. */
export const listPublishedReleases = Effect.fn("listPublishedReleases")(function* () {
  const gh = yield* GitHubCli;
  const output = yield* gh.run([
    "release",
    "list",
    "--repo",
    sourceRepository,
    "--order",
    "asc",
    "--limit",
    "1000",
    "--json",
    "tagName,isDraft,isPrerelease,publishedAt",
  ]);
  const releases = yield* parseJson(Schema.Array(ReleaseSchema), output, "gh release list");
  return releases.filter(
    (release) => !release.isDraft && !release.isPrerelease && releaseTag.test(release.tagName),
  );
});

/** Imports every new release, or only `requestedTag` when it is set. */
export const importReleases = Effect.fn("importReleases")(function* (requestedTag?: string) {
  const tagFilter = yield* Schema.decodeEffect(RequestedTagSchema)(requestedTag).pipe(
    Effect.mapError(() =>
      ReleaseImportError.make({ message: `Invalid release tag: ${requestedTag}` }),
    ),
  );
  const { path, incoming, stateFile } = yield* layout;
  let imported: string[] = [];
  if (yield* exists(stateFile)) {
    const state = yield* readText(stateFile);
    imported = [...(yield* parseJson(ImportStateSchema, state, stateFile))];
  }
  const releases = yield* listPublishedReleases();
  for (const release of releases) {
    const tag = release.tagName;
    if (tagFilter !== undefined && tagFilter !== "" && tag !== tagFilter) continue;
    if (imported.includes(tag)) continue;
    yield* remove(incoming);
    yield* makeDirectory(incoming);
    if (!(yield* downloadReleaseInputs(tag, release.publishedAt))) {
      yield* Console.error(
        `::warning title=Missing Maven release::No verified publishing run for ${tag}. The next import will retry.`,
      );
      continue;
    }
    const publications = yield* validateReleaseInputs();
    yield* importForkDependencies(
      tag,
      publications.map((item) => item.pomSource),
    );
    const version = tag.slice("stack-v".length);
    for (const { artifact, artifactId, pomSource } of publications) {
      yield* importJar(
        path.join(incoming, "jars", artifact.file),
        pomSource,
        artifact,
        artifactId,
        version,
      );
      yield* updateMetadata(artifactId);
    }
    imported.push(tag);
    const encodedState = yield* encodeImportState(imported);
    yield* write(stateFile, `${encodedState}\n`);
    yield* Console.log(`Imported ${tag}`);
  }
  if (tagFilter !== undefined && tagFilter !== "" && !imported.includes(tagFilter)) {
    return yield* ReleaseImportError.make({ message: `Release was not imported: ${tagFilter}` });
  }
  yield* remove(incoming);
});

/** The Bun file system, path and process services and the digests that the import needs. */
export const platformLayer = Layer.merge(BunServices.layer, BunCrypto.layerDigest);

/** The GitHub CLI and the platform services that the import needs. */
export const importLayer = GitHubCliLive.pipe(Layer.provideMerge(platformLayer));

if (import.meta.main) {
  // The workflow passes an empty string when no tag input is set.
  const tagArgument = process.argv[2];
  // SIGINT and SIGTERM interrupt the import, which aborts running `gh` commands.
  runMain(
    importReleases(tagArgument === "" ? undefined : tagArgument).pipe(
      // oxlint-disable-next-line effecttsgo/strict-effect-provide -- The import.meta.main block is the CLI entry point, so it provides importLayer once for the whole import.
      Effect.provide(importLayer),
      Effect.tapCause((cause) =>
        Cause.hasInterruptsOnly(cause)
          ? Effect.void
          : Effect.sync(() => process.stderr.write(`${Cause.pretty(cause)}\n`)),
      ),
    ),
    { disableErrorReporting: true },
  );
}

export const singleModuleLibraries = [
  "bedrock-audio",
  "persona",
  "bedrock-replay",
  "nethernet",
  "bedrock-particles",
  "json-ui",
  "bedrock-assets",
  "bedrock-camera",
  "bedrock-movement",
  "bedrock-forms",
  "bedrock-environment",
  "bedrock-blocks",
  "bedrock-realms",
  "bedrock-social",
  "bedrock-emotes",
  "bedrock-marketplace",
  "bedrock-inventory",
  "bedrock-maps",
  "bedrock-actors",
  "bedrock-containers",
  "bedrock-resource-packs",
  "bedrock-models",
  "bedrock-interactions",
  "bedrock-bom",
  "bedrock-animation",
  "bedrock-chunks",
  "bedrock-attributes",
  "bedrock-structures",
  "bedrock-dialogue",
  "bedrock-shapes",
  "bedrock-text",
  "bedrock-skins",
  "bedrock-commands",
  "bedrock-lighting",
  "bedrock-fonts",
  "bedrock-hud",
  "bedrock-crafting",
  "bedrock-party",
] as const;

/** Import only expected publications. Keep stable Maven metadata unchanged. */
export const importLibrary = Effect.fn("importLibrary")(function* (
  library: "oreui" | (typeof singleModuleLibraries)[number],
  source: string,
  tree: string,
  repository?: string,
) {
  if (!/^[0-9a-f]{40}$/u.test(tree))
    return yield* ReleaseImportError.make({ message: "Invalid library tree ID" });
  const { path, site } = yield* layout;
  const base =
    library === "oreui"
      ? "0.1.1"
      : [
            "bedrock-forms",
            "bedrock-inventory",
            "bedrock-movement",
            "bedrock-particles",
            "json-ui",
          ].includes(library)
        ? "0.4.0"
        : [
              "bedrock-assets",
              "bedrock-audio",
              "bedrock-blocks",
              "bedrock-crafting",
              "bedrock-environment",
              "bedrock-hud",
              "bedrock-replay",
              "bedrock-skins",
              "persona",
            ].includes(library)
          ? "0.3.0"
          : [
                "bedrock-animation",
                "bedrock-camera",
                "bedrock-chunks",
                "bedrock-commands",
                "bedrock-emotes",
                "bedrock-text",
              ].includes(library)
            ? "0.2.0"
            : "0.1.0";
  const version = `${base}-dev.${tree}`;
  const modules =
    library === "oreui" ? ["oreui-core", "oreui-minecraft", "oreui-native"] : [library];
  const files = new Map<string, Uint8Array>();
  for (const module of modules) {
    const destination = path.join(
      repository ?? site,
      "net/pistonmaster/stackanvil",
      module,
      version,
    );
    if (yield* exists(destination))
      return yield* ReleaseImportError.make({ message: `Already published ${module} ${version}` });
    for (const suffix of library === "bedrock-bom"
      ? [".pom", ".module"]
      : [".jar", "-sources.jar", ".pom", ".module"]) {
      const file = `${module}-${version}${suffix}`;
      const input = path.join(source, module, version, file);
      const bytes = yield* readBytes(input);
      if ((yield* checksum(bytes, Digest.sha256)) !== (yield* readText(`${input}.sha256`)).trim())
        return yield* ChecksumMismatchError.make({ file });
      files.set(path.join(destination, file), bytes);
    }
  }
  for (const [file, bytes] of files) {
    yield* makeDirectory(path.dirname(file));
    yield* write(file, bytes);
    yield* writeChecksums(file, bytes);
  }
});
