import { runMain } from "@effect/platform-bun/BunRuntime";
import { Effect } from "effect";

import { importLibrary, platformLayer, singleModuleLibraries } from "./import-release.ts";

if (import.meta.main) {
  const [name, source, version] = process.argv.slice(2);
  const names = ["oreui", ...singleModuleLibraries] as const;
  const library = names.find((candidate) => candidate === name);
  if (name === "--list") {
    process.stdout.write(`${names.join("\n")}\n`);
  } else if (library === undefined || source === undefined || version === undefined) {
    process.stderr.write(
      `Usage: bun scripts/import-library.ts <${names.join("|")}> <directory> <version>\n`,
    );
    process.exitCode = 1;
  } else {
    runMain(importLibrary(library, source, version).pipe(Effect.provide(platformLayer)));
  }
}
