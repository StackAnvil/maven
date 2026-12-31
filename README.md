# StackAnvil Maven repository

This repository stores the fully patched artifacts from [StackAnvil releases](https://github.com/StackAnvil/patches/releases). GitHub Pages serves the Maven layout at `https://stackanvil-maven.pistonmaster.net/`.

## Use ViaBedrock in Gradle

Add the following to a Java project's `build.gradle.kts`. Use the same
StackAnvil version for all patched dependencies.

```kotlin
val stackVersion = "0.10.11"

repositories {
    mavenCentral()
    maven("https://stackanvil-maven.pistonmaster.net/") {
        content {
            includeGroup("io.github.stackanvil")
            includeGroup("org.oryxel.cube")
        }
    }
    maven("https://repo.viaversion.com/") {
        content {
            includeGroup("com.viaversion")
            includeGroup("com.viaversion.mcstructs")
        }
    }
    maven("https://libraries.minecraft.net/") {
        content { includeGroup("com.mojang") }
    }
}

dependencies {
    implementation("io.github.stackanvil:viabedrock-stackanvil:$stackVersion")
    implementation("io.github.stackanvil:cubeconverter-stackanvil:$stackVersion")
}
```

Declare the adapter directly if you use releases 0.10.0 through 0.10.6.
Their ViaBedrock POMs exclude transitive dependencies, so Gradle can
resolve the dependency graph without adding the adapter to your classpath.
Newer ViaBedrock versions include it automatically.

The other current artifact IDs are `viafabricplus-bedrock-stackanvil` and `viaproxy-stackanvil`. The Maven version is the StackAnvil release version without the `stack-v` tag prefix. Published versions remain immutable. For a current version, check [StackAnvil releases](https://github.com/StackAnvil/patches/releases).

## CubeConverter dependencies

For published versions from 0.10.0 through 0.10.11, the original
`org.oryxel.cube:vv-json` POM points to the adapter for that StackAnvil
release. Versions 0.10.8 through 0.10.11 also need five small support
libraries. Their classes and resources match the libraries inside each
released Fabric add-on. Keep the `org.oryxel.cube` group available if you
filter this repository by group.

Older POMs sometimes ask for `1.3-StackAnvil`. That name refers to different
builds across releases. Use the adapter for your chosen StackAnvil version.
For example, to use 0.9.8, set `stackVersion` above to `"0.9.8"` and add this rule.

```kotlin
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

The import workflow downloads the four patched JARs, any supporting libraries in the CubeConverter manifest and the matching release bundle. It checks every JAR and each supporting POM against its SHA-256 digest. If a POM needs a library that is missing or comes from a different build, the import fails.

The importer rewrites StackAnvil dependencies to use the same release version. It maps `vv-json` to `cubeconverter-stackanvil` and the supporting libraries to `cubeconverter-<name>-stackanvil`. It leaves the ViaFabricPlus dependency on its [upstream Maven coordinate](https://repo.viaversion.com/com/viaversion/viafabricplus/). The importer does not publish upstream-only or north-star PR builds.

New releases store POMs, checksums, and JAR download URLs in Git. The download Worker redirects Maven JAR requests to the verified GitHub release assets. This avoids GitHub's 100 MiB file limit. Existing JARs remain available through GitHub Pages. Maven coordinates and repository URLs stay the same.

ViaProxy and the Bedrock add-on depend on the [StackAnvil libdatachannel-java fork](https://github.com/StackAnvil/libdatachannel-java/releases). The fork is only published as GitHub release assets, so this repository also serves it under its original coordinates, for example `dev.opencollab:libdatachannel-java:0.24.6.0-stackanvil.2`. The importer reads the fork pin in `libdatachannel.json` at the release tag of StackAnvil/patches, checks the JAR and POM against the pinned SHA-256 checksums, and stores the unchanged POM, checksums, and JAR download URL under `site/dev/opencollab/`. The Worker serves only `dev.opencollab` versions with a `-stackanvil.` suffix, so it never answers for upstream opencollab releases. These artifacts have no `maven-metadata.xml`, so dynamic upstream versions such as `0.24.+` cannot select the fork.

If a tag build fails, the importer checks for a successful manual rebuild. It matches the release's validation report to the build report before downloading the bundle. Early releases also support their original workflow run numbers.

If the build succeeds but GitHub rejects the publish step, a maintainer can publish the files from that build. The importer requires a public release for the same tag and commit, a passing validation report from a clean checkout, and a matching report from the tag build. It still checks every JAR against the build manifests.

Scheduled imports retry unverified releases. Download errors and checksum mismatches stop the import. The hourly workflow checks the four public Maven indexes after publishing, even if the import had no changes. It allows one hour for a new release to appear. It also checks the latest release and those from the last day. This includes the POMs and JARs for the supporting libraries in each ViaBedrock POM. A missing version fails the check even if a newer one is available.

Run `bun scripts/check-publication.ts` to repeat the public checks. The index check skips ViaProxy for 0.1.0 through 0.1.4, before those releases included it. It also skips [0.3.56](https://github.com/StackAnvil/patches/actions/runs/40081405583). Its build was cancelled and no verified bundle matches the public release. The importer continues to check for a matching build.

To import one release, dispatch the publishing workflow with its `tag` input, or run `bun scripts/import-release.ts stack-v0.4.4`. Pushes deploy the committed Maven files. Scheduled and manual runs import new releases before deployment.

To deploy the download Worker, run `bun install --frozen-lockfile`, then `bun run deploy`. The Worker handles the entire proxied hostname `stackanvil-maven.pistonmaster.net`. Cloudflare manages the public certificate. Keep the GitHub Pages custom domain empty so the Worker can fetch static files over HTTPS from `https://stackanvil.github.io/maven/` without a redirect loop. The Worker reads each JAR's `.url` file from this repository and accepts only StackAnvil release downloads from StackAnvil/patches and StackAnvil/libdatachannel-java. It passes legacy JAR requests to GitHub Pages.

Earlier `viafabricplus-stackanvil` and `viafabricplus-api-stackanvil` versions remain available for existing consumers. New releases use a pinned upstream ViaFabricPlus build and do not publish those two coordinates.

GitHub retains the build artifact for 90 days. The scheduled importer must process a release before that period ends.

StackAnvil is independent of the upstream projects. Keep upstream copyright and license notices when using these artifacts.

## Standalone libraries

[Search the library catalog and browse the Java API](https://stackanvil-maven.pistonmaster.net/libraries/). The Pages workflow expands the Javadoc archive for the latest stable BOM.

The hourly library job imports successful main builds from [StackAnvil/patches](https://github.com/StackAnvil/patches/tree/main/libs).
Development versions use a fingerprint of production files and public dependencies. They leave the stable version indexes unchanged.

Import [bedrock-bom](https://github.com/StackAnvil/patches/tree/main/libs/bedrock-bom) at version `1.0.0` to use these modules without individual versions. See the [version catalog](https://github.com/StackAnvil/patches/blob/main/libs/bedrock-bom/versions.properties) for exact coordinates.
Use Maven Central and this repository. For `bedrock-camera` and `json-ui`, add [JitPack](https://jitpack.io/) for the CubeConverter dependencies. NetherNet also needs the [OpenCollab snapshot repository](https://repo.opencollab.dev/maven-snapshots/).

BOM `1.0.0` removes `bedrock-attributes` and returns several APIs to ViaBedrock, ViaFabricPlus Bedrock and CubeConverter. Keep BOM `0.3.0` if you still need those standalone APIs.

| Artifact                                                                                                | Purpose                                                         |
| ------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------- |
| [bedrock-audio](https://github.com/StackAnvil/patches/tree/main/libs/bedrock-audio)                     | Decode FSB5 and SAOP audio                                      |
| [persona](https://github.com/StackAnvil/patches/tree/main/libs/persona)                                 | Assemble Character Creator models and animated textures         |
| [bedrock-replay](https://github.com/StackAnvil/patches/tree/main/libs/bedrock-replay)                   | Record, inspect and replay packet journals                      |
| [nethernet](https://github.com/StackAnvil/patches/tree/main/libs/nethernet)                             | Discover LAN worlds and negotiate HTTP connections              |
| [bedrock-particles](https://github.com/StackAnvil/patches/tree/main/libs/bedrock-particles)             | Schedule emitters and interpolate particle frames               |
| [json-ui](https://github.com/StackAnvil/patches/tree/main/libs/json-ui)                                 | Lay out resolved UI scenes and handle input                     |
| [bedrock-assets](https://github.com/StackAnvil/patches/tree/main/libs/bedrock-assets)                   | Verify and read bundled resource archives                       |
| [bedrock-camera](https://github.com/StackAnvil/patches/tree/main/libs/bedrock-camera)                   | Blend camera poses and sample paths and effects                 |
| [bedrock-movement](https://github.com/StackAnvil/patches/tree/main/libs/bedrock-movement)               | Compute movement, friction and collision responses              |
| [bedrock-forms](https://github.com/StackAnvil/patches/tree/main/libs/bedrock-forms)                     | Validate and serialize server form responses                    |
| [bedrock-environment](https://github.com/StackAnvil/patches/tree/main/libs/bedrock-environment)         | Resolve fog layers and calculate lightmap colors                |
| [bedrock-blocks](https://github.com/StackAnvil/patches/tree/main/libs/bedrock-blocks)                   | Compute block bounds, offsets and face lighting                 |
| [bedrock-realms](https://github.com/StackAnvil/patches/tree/main/libs/bedrock-realms)                   | Manage Realms, backups, packs and stories                       |
| [bedrock-social](https://github.com/StackAnvil/patches/tree/main/libs/bedrock-social)                   | Parse party destinations and supply account callbacks           |
| [bedrock-emotes](https://github.com/StackAnvil/patches/tree/main/libs/bedrock-emotes)                   | Load emote packs and manage playback and chat                   |
| [bedrock-marketplace](https://github.com/StackAnvil/patches/tree/main/libs/bedrock-marketplace)         | Look up products and validate owned skin packs                  |
| [bedrock-animation](https://github.com/StackAnvil/patches/tree/main/libs/bedrock-animation)             | Blend animation poses and advance playback                      |
| [bedrock-chunks](https://github.com/StackAnvil/patches/tree/main/libs/bedrock-chunks)                   | Schedule subchunks and retain early arrivals                    |
| [bedrock-structures](https://github.com/StackAnvil/patches/tree/main/libs/bedrock-structures)           | Track template queries and preview bounds                       |
| [bedrock-dialogue](https://github.com/StackAnvil/patches/tree/main/libs/bedrock-dialogue)               | Validate NPC actions and manage dialogue sessions               |
| [bedrock-bridge](https://github.com/StackAnvil/patches/tree/main/libs/bedrock-bridge)                   | Encode and decode native form messages                          |
| [bedrock-cooking](https://github.com/StackAnvil/patches/tree/main/libs/bedrock-cooking)                 | Navigate furnace recipes and retain search edits                |
| [bedrock-creative](https://github.com/StackAnvil/patches/tree/main/libs/bedrock-creative)               | Register creative groups and build category and search views    |
| [bedrock-pack-conversion](https://github.com/StackAnvil/patches/tree/main/libs/bedrock-pack-conversion) | Identify conversion inputs and schedule bounded conversion work |
| [bedrock-blob-cache](https://github.com/StackAnvil/patches/tree/main/libs/bedrock-blob-cache)           | Cache blobs under a byte limit                                  |
| [bedrock-items](https://github.com/StackAnvil/patches/tree/main/libs/bedrock-items)                     | Check item stacking and storage rules                           |
| [bedrock-molang](https://github.com/StackAnvil/patches/tree/main/libs/bedrock-molang)                   | Read packet variables and resolve MoLang queries                |
| [bedrock-servers](https://github.com/StackAnvil/patches/tree/main/libs/bedrock-servers)                 | Parse featured servers, player counts and join responses        |
| [bedrock-biomes](https://github.com/StackAnvil/patches/tree/main/libs/bedrock-biomes)                   | Assign custom biome IDs and resolve fog bindings                |
| [bedrock-palettes](https://github.com/StackAnvil/patches/tree/main/libs/bedrock-palettes)               | Resolve runtime IDs and packed palette indices                  |
| [bedrock-actors](https://github.com/StackAnvil/patches/tree/main/libs/bedrock-actors)                   | Evaluate actor state and motion queries                         |
| [bedrock-containers](https://github.com/StackAnvil/patches/tree/main/libs/bedrock-containers)           | Plan bundle and workstation interactions                        |
| [bedrock-resource-packs](https://github.com/StackAnvil/patches/tree/main/libs/bedrock-resource-packs)   | Track pack readiness, archive caching and download limits       |
| [bedrock-models](https://github.com/StackAnvil/patches/tree/main/libs/bedrock-models)                   | Transform model locators and bone geometry                      |
| [bedrock-interactions](https://github.com/StackAnvil/patches/tree/main/libs/bedrock-interactions)       | Resolve picking and item use                                    |
| [bedrock-bom](https://github.com/StackAnvil/patches/tree/main/libs/bedrock-bom)                         | Align StackAnvil library versions with a Maven BOM              |
| [bedrock-maps](https://github.com/StackAnvil/patches/tree/main/libs/bedrock-maps)                       | Shade map terrain and locate decoration icons                   |
| [bedrock-shapes](https://github.com/StackAnvil/patches/tree/main/libs/bedrock-shapes)                   | Build line geometry for script debug shapes                     |
| [bedrock-text](https://github.com/StackAnvil/patches/tree/main/libs/bedrock-text)                       | Resolve raw text and format language strings                    |
| [bedrock-skins](https://github.com/StackAnvil/patches/tree/main/libs/bedrock-skins)                     | Convert skin pixels and sample animated textures                |
| [bedrock-commands](https://github.com/StackAnvil/patches/tree/main/libs/bedrock-commands)               | Parse selectors, ranges and command identifiers                 |
| [bedrock-inventory](https://github.com/StackAnvil/patches/tree/main/libs/bedrock-inventory)             | Plan transfers, trades and recipe lists                         |
| [bedrock-lighting](https://github.com/StackAnvil/patches/tree/main/libs/bedrock-lighting)               | Compute sky and block light across chunk boundaries             |
| [bedrock-fonts](https://github.com/StackAnvil/patches/tree/main/libs/bedrock-fonts)                     | Measure font coverage and rasterize glyph pages                 |
| [bedrock-hud](https://github.com/StackAnvil/patches/tree/main/libs/bedrock-hud)                         | Track HUD state and project locator markers                     |
| [bedrock-crafting](https://github.com/StackAnvil/patches/tree/main/libs/bedrock-crafting)               | Search recipes and count ingredient rounds                      |
| [bedrock-party](https://github.com/StackAnvil/patches/tree/main/libs/bedrock-party)                     | Manage party membership, invitations and chat                   |

### OreUI

[OreUI](https://github.com/StackAnvil/patches/tree/main/libs/oreui) has its own version numbers.
Allow the group `net.pistonmaster.stackanvil` in your repository filter.
Version `0.1.0` provides `oreui-core`, `oreui-minecraft` for Minecraft 26.4.1
and `oreui-native` for the six supported desktop platforms.
These small JARs come from the library's Gradle Maven publication and are
served directly by Pages. The native JAR contains the verified shaping
engines from StackAnvil 0.10.14.
