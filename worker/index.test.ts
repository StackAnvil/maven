import { expect, test } from "bun:test";

import { Effect } from "effect";

import { Fetcher, handleRequest, makeFetcher } from "./index.ts";

const jarUrl =
  "https://stackanvil-maven.pistonmaster.net/io/github/stackanvil/viafabricplus-bedrock-stackanvil/0.4.4/viafabricplus-bedrock-stackanvil-0.4.4.jar";
async function handle(
  request: Request,
  fetch: (input: string | Request) => Promise<Response>,
): Promise<Response> {
  return Effect.runPromise(
    handleRequest(request).pipe(Effect.provideService(Fetcher, makeFetcher(fetch))),
  );
}

const download =
  "https://github.com/StackAnvil/patches/releases/download/stack-v0.4.4/viafabricplus-bedrock-1.2.1-StackAnvil.jar";

test("GET and HEAD redirect to the verified release asset", async () => {
  for (const method of ["GET", "HEAD"]) {
    const response = await handle(new Request(jarUrl, { method }), (input) => {
      expect(input).toBe(
        "https://raw.githubusercontent.com/StackAnvil/maven/main/site/io/github/stackanvil/viafabricplus-bedrock-stackanvil/0.4.4/viafabricplus-bedrock-stackanvil-0.4.4.jar.url",
      );
      return Promise.resolve(new Response(`${download}\n`));
    });
    expect(response.status).toBe(302);
    expect(response.headers.get("Location")).toBe(download);
    expect(await response.text()).toBe("");
  }
});

test("legacy JARs fall back to GitHub Pages", async () => {
  const request = new Request(jarUrl.replaceAll("0.4.4", "0.3.4"));
  const response = await handle(request, (input) =>
    Promise.resolve(
      input === request ? new Response("legacy JAR") : new Response(null, { status: 404 }),
    ),
  );
  expect(await response.text()).toBe("legacy JAR");
});

test("metadata errors and unexpected download URLs do not redirect", async () => {
  for (const location of [
    "https://example.com/artifact.jar",
    `${download}?other=true`,
    `${download}/extra`,
  ]) {
    expect(
      (await handle(new Request(jarUrl), () => Promise.resolve(new Response(location)))).status,
    ).toBe(502);
  }
  expect(
    (await handle(new Request(jarUrl), () => Promise.resolve(new Response(null, { status: 500 }))))
      .status,
  ).toBe(503);
  expect(
    (await handle(new Request(jarUrl), () => Promise.reject(new Error("network unavailable"))))
      .status,
  ).toBe(503);
  expect(
    (
      await handle(new Request(jarUrl, { method: "POST" }), () =>
        Promise.reject(new Error("unexpected fetch")),
      )
    ).status,
  ).toBe(405);
});

test("origin failures still fail the request", async () => {
  const request = new Request(jarUrl.replace(/\.jar$/u, ".pom"));
  let failure = "resolved";
  try {
    await handle(request, () => Promise.reject(new Error("origin unavailable")));
  } catch (error: unknown) {
    failure = error instanceof Error ? error.name : "unknown";
  }
  expect(failure).toBe("FetchError");
});

test("POMs and checksums pass through to the origin", async () => {
  for (const url of [jarUrl.replace(/\.jar$/u, ".pom"), `${jarUrl}.sha256`]) {
    const request = new Request(url);
    expect(
      await (
        await handle(request, (input) => {
          expect(input).toBe(request);
          return Promise.resolve(new Response("origin metadata"));
        })
      ).text(),
    ).toBe("origin metadata");
  }
});

const forkJarUrl =
  "https://stackanvil-maven.pistonmaster.net/dev/opencollab/libdatachannel-java/0.24.6.0-stackanvil.2/libdatachannel-java-0.24.6.0-stackanvil.2.jar";
const forkDownload =
  "https://github.com/StackAnvil/libdatachannel-java/releases/download/v0.24.6.0-stackanvil.2/libdatachannel-java-0.24.6.0-stackanvil.2.jar";

test("fork JARs redirect only to the matching libdatachannel-java release asset", async () => {
  const response = await handle(new Request(forkJarUrl), (input) => {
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
    expect(
      (await handle(new Request(forkJarUrl), () => Promise.resolve(new Response(location)))).status,
    ).toBe(502);
  }
});

test("only StackAnvil fork versions are served under dev.opencollab", async () => {
  const forkPom = forkJarUrl.replace(/\.jar$/u, ".pom");
  expect(
    await (
      await handle(new Request(forkPom), () => Promise.resolve(new Response("fork POM")))
    ).text(),
  ).toBe("fork POM");
  for (const url of [
    forkJarUrl.replaceAll("-stackanvil.2", ""),
    forkPom.replaceAll("-stackanvil.2", "-SNAPSHOT"),
    "https://stackanvil-maven.pistonmaster.net/dev/opencollab/libdatachannel-java/maven-metadata.xml",
  ]) {
    const response = await handle(new Request(url), () =>
      Promise.reject(new Error("unexpected fetch")),
    );
    expect(response.status).toBe(404);
  }
});
