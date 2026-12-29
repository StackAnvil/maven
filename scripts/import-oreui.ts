import { runMain } from "@effect/platform-bun/BunRuntime";
import { Effect } from "effect";

import { importOreUi, platformLayer } from "./import-release.ts";

if (import.meta.main) {
  const [source, tree] = process.argv.slice(2);
  if (source === undefined || tree === undefined) {
    process.stderr.write("Usage: bun scripts/import-oreui.ts <directory> <tree>\n");
    process.exitCode = 1;
  } else {
    runMain(importOreUi(source, tree).pipe(Effect.provide(platformLayer)));
  }
}
