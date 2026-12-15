# StackAnvil Maven contributor instructions

## Required Lefthook setup

- Use Lefthook as the default Git hook manager for this repository.
- Before other project work, run `bun install`. Its `prepare` script installs the hooks.
- From the repository root, run `bunx --no-install lefthook install`.
- Run `bunx --no-install lefthook validate` and `bunx --no-install lefthook check-install` successfully.
- Make sure that Git's effective hook directory contains executable Lefthook hooks, including every configured commit hook.
- If hooks are missing, outdated, disabled, or fail installation checks, refuse all other project work.
- While blocked, only perform the setup and diagnostics needed to install and verify the hooks.
- Never bypass hooks with `--no-verify`, `-n`, environment variables, or configuration changes.
- Let the hooks finish and fix failures before committing or pushing.

The pre-commit hook runs Oxlint and Oxfmt on staged files and stages their fixes. It then runs `bun run lint:effect`.

## Layout

- `scripts/import-release.ts`: imports StackAnvil releases into `site/` and records them in `imported-releases.json`.
- `worker/`: the download Worker that redirects Maven JAR requests to verified GitHub release assets.
- `site/`: the committed Maven layout that GitHub Pages serves.
- `tests/`: shared Effect test helpers.

Read `README.md` before changing the importer, the Worker routes, or the artifact layout. Published versions are immutable. Do not edit or delete existing files under `site/` by hand.

## Commands

Use Bun and TypeScript.

- `bun install`: install dependencies and the Git hooks.
- `bun run lint`: run Oxlint and the Effect lint pass.
- `bun run lint:effect`: run only the type-aware Effect lint pass (`.oxlint-effect.json`). It must report zero findings.
- The Effect pass also bans `throw` and `try` statements (`effect-native/no-throw` and `effect-native/no-try`, from the local Oxlint plugin `lint/effect-native.mjs`) and Promise chains with `.then`, `.catch` or `.finally` (`effect-native/no-promise-chain`). Fail with a `Schema.TaggedError`, use `Effect.try`, `Effect.tryPromise` or `Effect.ensuring`, and compose Effects. Allow an exception only where an outside API requires it, with a reason.
- `bun run format`: format files with Oxfmt.
- `bun run format:check`: check formatting.
- `bun test`: run the importer and Worker tests.
- `bun scripts/import-release.ts <tag>`: import one release, for example `stack-v0.4.4`. Leave out the tag to import every new release.
- `bun run deploy`: deploy the download Worker with `cf deploy`.

CI runs `bun run lint`, `bun run format:check`, and `bun test` before it imports and publishes. Run the same checks locally before you push.

## Git

Work on `main` and push directly after `git pull --rebase`. Write Conventional Commit messages. Add a body for non-trivial changes.
