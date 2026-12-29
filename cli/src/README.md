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
3. `lock.mjs` — The one cross-process lock per library: taking, waiting, breaking a stale one.
4. `frontmatter.mjs` — Zero-dependency tolerant `SKILL.md` YAML frontmatter parser.

### Storage & Sync
5. `library.mjs` — Library/trash paths, trash metadata sidecars, library skill scanning, `meta.json` read/write, tag validation, global-category helpers.
6. `record.mjs` — Workspace `.orca-skills.json` (v1/v2) read/write and normalization.
7. `registry.mjs` — Library `workspaces.json` registry read/prune/register, SHA-256 helpers, `getTargetByDir`.
8. `mirror.mjs` — Safe recursive removal, mirror creation (always independent copies), ownership marker read/write, atomic swap.
9. `modified.mjs` — Mirrors the user edited: the `--modified trash|keep` choice, moving a copy to the trash or handing it to the project.
10. `links.mjs` — Symlink & mirror link inspection, ownership checks, managed entry removal.
11. `global-sync.mjs` — Global skill synchronization across user-level directories and workspace cleanup, `serializeLinkInfo`.
12. `git-exclude.mjs` — `.git/info/exclude` managed block updates (worktree-aware).

### Commands (`cli/src/commands/`)
13. `commands/local.mjs` — Local skill discovery, ignore, adopt/import, and `clear-global`.
14. `commands/list.mjs` — `list` command and `chooseExitCode`.
15. `commands/enable.mjs` — `enable` and `disable` commands.
16. `commands/import.mjs` — `import` command, `isPathInside`, safe source scanning with limits and symlink guard.
17. `commands/install.mjs` — Two-step GitHub `install` (`install <url>` / `install --from <token>`), `parseGithubUrl`, `resyncReplacedSkill`.
18. `commands/doctor.mjs` — `doctor` / `doctor --fix` health checks and repairs.
19. `commands/global.mjs` — `global`, `global set`, `global skill`, `global sync`, and `global resolve` commands.
20. `commands/tags.mjs` — `tags` command.
21. `commands/remove.mjs` — `remove` / `remove --dry-run` command (moves skill to trash and cleans links/records).
22. `commands/trash.mjs` — `trash` (`list` / `restore` / `delete` / `empty`) commands.
23. `commands/resync.mjs` — `resync` command (rebuilds mirror copies after external library sync).

### Entrypoint
24. `args.mjs` — CLI argument parsing (`parseArgs`).
25. `output.mjs` — Usage text, human formatter, `--json` / `--frame` encoding (`encodeFramedOutput`), `runCliCaptured`, output emission.
26. `main.mjs` — `runCli` dispatcher and `isMain` direct-execution entrypoint.
