# StackAnvil Maven repository

This repository stores the fully patched artifacts from [StackAnvil releases](https://github.com/StackAnvil/patches/releases). GitHub Pages serves the Maven layout at `https://stackanvil-maven.pistonmaster.net/`.

Add the repository to Gradle:

```kotlin
repositories {
    maven("https://stackanvil-maven.pistonmaster.net/")
}

dependencies {
    implementation("io.github.stackanvil:viabedrock-stackanvil:<release-version>")
}
```

The other current artifact IDs are `viafabricplus-bedrock-stackanvil`, `cubeconverter-stackanvil`, and `viaproxy-stackanvil`. The Maven version is the StackAnvil release version without the `stack-v` tag prefix. Published versions remain immutable. For a current version, check [StackAnvil releases](https://github.com/StackAnvil/patches/releases).

## CubeConverter dependencies

For published versions from 0.10.0 through 0.10.11, the original
`org.oryxel.cube:vv-json` POM points to the adapter for that StackAnvil
release. Versions 0.10.8 through 0.10.11 also need five small support
libraries. Their classes and resources match the libraries inside each
released Fabric add-on. Keep the `org.oryxel.cube` group available if you
filter this repository by group.

Older POMs sometimes ask for `1.3-StackAnvil`. That name refers to different
builds across releases. Use the adapter for your chosen StackAnvil version.
For example, in a Gradle project that uses 0.9.8, add the following rule.

```kotlin
val stackVersion = "0.9.8"
configurations.configureEach {
    resolutionStrategy.dependencySubstitution {
        substitute(module("org.oryxel.cube:vv-json:1.3-StackAnvil"))
            .using(module("io.github.stackanvil:cubeconverter-stackanvil:$stackVersion"))
    }
}
```

For the earliest releases, replace `vv-json` in the rule with `cubeconverter`
if that is the dependency in the POM. In Maven, exclude the old dependency
and declare `io.github.stackanvil:cubeconverter-stackanvil` at the same
release version as the other StackAnvil libraries.

## Import and publish releases

The import workflow downloads the four patched JARs and the matching release build artifact. It checks each JAR against its SHA-256 manifest and rewrites dependencies between StackAnvil projects. It leaves the ViaFabricPlus dependency on its [upstream Maven coordinate](https://repo.viaversion.com/com/viaversion/viafabricplus/). The importer does not publish upstream-only or north-star PR builds.

New releases store POMs, checksums, and JAR download URLs in Git. The download Worker redirects Maven JAR requests to the verified GitHub release assets. This avoids GitHub's 100 MiB file limit. Existing JARs remain available through GitHub Pages. Maven coordinates and repository URLs stay the same.

ViaProxy and the Bedrock add-on depend on the [StackAnvil libdatachannel-java fork](https://github.com/StackAnvil/libdatachannel-java/releases). The fork is only published as GitHub release assets, so this repository also serves it under its original coordinates, for example `dev.opencollab:libdatachannel-java:0.24.6.0-stackanvil.2`. The importer reads the fork pin in `libdatachannel.json` at the release tag of StackAnvil/patches, checks the JAR and POM against the pinned SHA-256 checksums, and stores the unchanged POM, checksums, and JAR download URL under `site/dev/opencollab/`. The Worker serves only `dev.opencollab` versions with a `-stackanvil.` suffix, so it never answers for upstream opencollab releases. These artifacts have no `maven-metadata.xml`, so dynamic upstream versions such as `0.24.+` cannot select the fork.

If a tag build fails, the importer checks for a successful manual rebuild. It matches the release's validation report to the build report before downloading the bundle. Early releases also support their original workflow run numbers.

If the build succeeds but GitHub rejects the publish step, a maintainer can publish the files from that build. The importer requires a public release for the same tag and commit, a passing validation report from a clean checkout, and a matching report from the tag build. It still checks all four JARs against the build manifests.

Scheduled imports warn about releases without a verified build and publication. The next import checks these releases again. Download errors and checksum mismatches still stop the import.

To import one release, dispatch the publishing workflow with its `tag` input, or run `bun scripts/import-release.ts stack-v0.4.4`. Pushes deploy the committed Maven files. Scheduled and manual runs import new releases before deployment.

To deploy the download Worker, run `bun install --frozen-lockfile`, then `bun run deploy`. Its routes cover `/io/github/stackanvil/*` and `/dev/opencollab/*` and require a proxied DNS record for `stackanvil-maven.pistonmaster.net`. The Worker reads each JAR's `.url` file from this repository and accepts only StackAnvil release downloads from StackAnvil/patches and StackAnvil/libdatachannel-java. It passes legacy JAR requests to GitHub Pages.

Earlier `viafabricplus-stackanvil` and `viafabricplus-api-stackanvil` versions remain available for existing consumers. New releases use a pinned upstream ViaFabricPlus build and do not publish those two coordinates.

GitHub retains the build artifact for 90 days. The scheduled importer must process a release before that period ends.

StackAnvil is independent of the upstream projects. Keep upstream copyright and license notices when using these artifacts.
