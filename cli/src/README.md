# `cli/src/` — `orca-skill` CLI Source Modules

Edit files under `cli/src/`, then run:

```sh
node scripts/bundle-cli.mjs          # regenerate cli/orca-skill.mjs and plugin/cli/orca-skill.mjs
node scripts/bundle-cli.mjs --check  # verify both generated bundles are up to date
```

## Why the release artifact is still a single file

`cli/orca-skill.mjs` (and its byte-identical copy `plugin/cli/orca-skill.mjs`) is generated from `cli/src/` with zero third-party dependencies because:

- `scripts/install-server.sh` and `scripts/install-local.ps1` copy only a single file to `~/.orca-skill-library/bin/`.
- On local Windows workspaces, the Orca plugin imports `plugin/cli/orca-skill.mjs` in-process as a standalone ES module (`plugin/src/localCli.ts` → `loadCliModule`).
- `scripts/sync-*.mjs` and `cli/test/*.test.mjs` import the public API directly from `cli/orca-skill.mjs`.
- The generated file can still be invoked directly as an executable CLI script (`isMain` check at the bottom).

## Module layout and bundle order

`scripts/bundle-cli.mjs` collects and deduplicates `node:` built-in imports, strips relative imports and internal-only `export` keywords (preserving the exact public API in `PUBLIC_EXPORTS`), and concatenates modules in the explicit order below (`SOURCE_FILES` in `scripts/bundle-cli.mjs`):

### Foundation
1. `constants.mjs` — CLI version, filenames, limits, `AGENTS`, `TARGETS`, `GLOBAL_TARGETS`, `EXIT_CODES`, `installedAgents`, `globalTargetsFor`, reserved-name checks.
2. `fs-utils.mjs` — ASCII sorting, home/workspace/library path resolution, Windows retry wrappers, canonical path cache, atomic writes, agent normalization.
3. `frontmatter.mjs` — Zero-dependency tolerant `SKILL.md` YAML frontmatter parser.

### Storage & Sync
4. `library.mjs` — Library/trash paths, trash metadata sidecars, library skill scanning, `meta.json` read/write, tag validation, global-category helpers.
5. `record.mjs` — Workspace `.orca-skills.json` (v1/v2) read/write and normalization.
6. `registry.mjs` — Library `workspaces.json` registry read/prune/register, SHA-256 helpers, `getTargetByDir`.
7. `mirror.mjs` — Safe recursive removal, hardlink/copy mirror creation, ownership marker read/write, atomic swap.
8. `links.mjs` — Symlink & mirror link inspection, ownership checks, managed entry removal.
9. `global-sync.mjs` — Global skill synchronization across user-level directories and workspace cleanup, `serializeLinkInfo`.
10. `git-exclude.mjs` — `.git/info/exclude` managed block updates (worktree-aware).

### Commands (`cli/src/commands/`)
11. `commands/local.mjs` — Local skill discovery, ignore, adopt/import, and `clear-global`.
12. `commands/list.mjs` — `list` command and `chooseExitCode`.
13. `commands/enable.mjs` — `enable` and `disable` commands.
14. `commands/import.mjs` — `import` command, `isPathInside`, safe source scanning with limits and symlink guard.
15. `commands/install.mjs` — Two-step GitHub `install` (`install <url>` / `install --from <token>`), `parseGithubUrl`, `resyncReplacedSkill`.
16. `commands/doctor.mjs` — `doctor` / `doctor --fix` health checks and repairs.
17. `commands/global.mjs` — `global`, `global set`, and `global sync` commands.
18. `commands/tags.mjs` — `tags` command.
19. `commands/remove.mjs` — `remove` / `remove --dry-run` command (moves skill to trash and cleans links/records).
20. `commands/trash.mjs` — `trash` (`list` / `restore` / `delete` / `empty`) commands.
21. `commands/resync.mjs` — `resync` command (rebuilds mirror copies after external library sync).

### Entrypoint
22. `args.mjs` — CLI argument parsing (`parseArgs`).
23. `output.mjs` — Usage text, human formatter, `--json` / `--frame` encoding (`encodeFramedOutput`), `runCliCaptured`, output emission.
24. `main.mjs` — `runCli` dispatcher and `isMain` direct-execution entrypoint.
