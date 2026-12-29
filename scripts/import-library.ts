import { runMain } from "@effect/platform-bun/BunRuntime";
import { Effect } from "effect";

import { importLibrary, platformLayer } from "./import-release.ts";

if (import.meta.main) {
  const [library, source, tree] = process.argv.slice(2);
  if (
    (library !== "oreui" && library !== "bedrock-audio" && library !== "persona") ||
    source === undefined ||
    tree === undefined
  ) {
    process.stderr.write(
      "Usage: bun scripts/import-library.ts <oreui|bedrock-audio|persona> <directory> <tree>\n",
    );
    process.exitCode = 1;
  } else {
    runMain(importLibrary(library, source, tree).pipe(Effect.provide(platformLayer)));
  }
}
