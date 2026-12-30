<div align="center">

<img src="plugin/assets/store/icon.png" width="96" alt="Skill Loadout icon">

# Skill Loadout

**One skill library for Claude Code, Codex, Antigravity and CodeBuddy, switched on and off for each Orca Bot or project.**

English · [简体中文](README.zh-CN.md)

![version](https://img.shields.io/badge/version-1.3.5-a78bfa)
![license](https://img.shields.io/badge/license-MIT-blue)
![orca](https://img.shields.io/badge/Orca-%E2%89%A5%201.4.274-6d28d9)
![node](https://img.shields.io/badge/Node.js-20%2B-339933)
![platforms](https://img.shields.io/badge/workspaces-Linux%20%7C%20Windows-555)

> **Early release:** four agents only (Claude Code, Codex, Antigravity, CodeBuddy), macOS not tested yet. See [Status and known limitations](#status-and-known-limitations).

<img src="plugin/assets/store/cover.png" alt="Skill Loadout panel: one skill library, four agents" width="860">

</div>

## Demo

<!-- GitHub shows a player only for an uploaded attachment whose address stands alone on its line. The same file is in docs/media. -->

https://github.com/user-attachments/assets/bec620f6-5517-41d9-8e0b-36bb5ba64d3a

A 30-second tour: one library for four agents, per-workspace switches, finding and installing skills, global categories, and what happens to copies you edited.
[中文版视频](README.zh-CN.md#演示视频) · No player? [Open the file](docs/media/promo.en.mp4)

## Why

Every coding agent looks for skills in its own folder: `.claude/skills` for Claude Code, `.agents/skills` for
Codex, `.agent/skills` for Antigravity, `.codebuddy/skills` for CodeBuddy. Keeping four copies in sync by hand is
tedious, and putting everything in the global folders means every project gets every skill.

Skill Loadout keeps **one shared library** and lets you **pick, per workspace, which skills each agent sees**,
from a panel in the Orca sidebar. Switching a skill on or off in one workspace never changes the switches of another workspace or your
own machine's global setup. (The switches are separate; the files are not always. See
[Who sees an edit to a skill file](#who-sees-an-edit-to-a-skill-file).)

## Bot chats and project chats

Skill Loadout works in both: the chats you have with an Orca Bot and the ones you have in a project.

- **Each Bot and each project has its own switches.** Changing one does not change another. (The switches are
  separate; the files are not always. See [Who sees an edit to a skill file](#who-sees-an-edit-to-a-skill-file).)
- **The panel follows where you are.** Open it in a Bot and you switch that Bot's skills; switch to a project and
  you switch that project's.
- **Agents a Bot sends to work use the skills of the workspace they work in**, not the Bot's own. A new worktree
  is a workspace of its own, so switch skills on there too (global categories apply everywhere).
- **New conversations always pick up a switch; open ones usually need to be reopened.**
- **Inside a Bot, Claude Code, Codex and Antigravity share one skill folder.** A skill that is on for one of them
  is visible to all three, so clicking any one of them switches all three together. CodeBuddy has its own switch.
- **Skills a Bot writes itself do not prompt you to import them.** A skill stored in the Bot's own `skills/` folder
  raises no banner, however often the Bot changes it. You can still import it from **＋ → Import local skills**;
  Skill Loadout then manages it, and a later edit by the Bot makes it an edited copy.

<img src="plugin/assets/store/screenshot-bot.png" alt="The panel opened in a Bot and in a project, with different skills on in each" width="860">

## Features

- **Import local skills.** Click **View** to review skills found in agent folders. Choose which to import and which version to keep. Agents keep their existing access through managed links or mirrors. Originals go to the trash. Skills that ship with Orca are listed but not imported, because Orca updates them itself.
- **＋ → Import local skills** also shows ignored skills. A changed copy appears again automatically. Use the unlink icon beside the globe to remove imported global access.

<table>
<tr>
<td width="50%" valign="top">

### Toggle skills per workspace

- One click turns a skill on for every agent installed on that machine
- Uninstalled agents are hidden. The **⋯** menu shows them all.
- The box above the categories filters your library by name and description
- Or tap a single agent logo to enable it only there
- Only the focused workspace changes
- Remote Linux servers and local Windows workspaces
- Dark and light themes; English or Chinese, following Orca

</td>
<td width="50%"><img src="plugin/assets/store/screenshot-toggle.png" alt="Toggle skills per workspace"></td>
</tr>
<tr>
<td width="50%" valign="top">

### Search skills.sh or install from a GitHub link

- Click **＋** to search the **skills.sh** catalog as you type (sorted by installs), or paste any public GitHub repo / folder link
- Click **＋** on a search result to scan its GitHub repo and install that single skill, or pick from every `SKILL.md` in a pasted link
- Skills already in the library are flagged (same source vs. same name); replaced copies go to the recycle bin
- Skills over the size limit are skipped

> **Third-party / Privacy:** When you type a non-URL search query in the **＋** box, the plugin worker sends the query text directly to `https://skills.sh/api/search` to list matching skills. Pasting a GitHub link does not query skills.sh.

</td>
<td width="50%"><img src="plugin/assets/store/screenshot-install.png" alt="Install skills from a GitHub link"></td>
</tr>
<tr>
<td width="50%" valign="top">

### Categories and global skills

- Tag skills with categories and filter by them
- Make a whole category **global**: every project, every agent
- Turn **one skill** of a global category off (the power button on its card): the rest stays global, you can still switch it on for a single Bot or project, and **Restore global** brings it back
- Name conflicts and broken links show up right on the card
- The **health check** in the **⋯** menu finds problems and fixes what it can

</td>
<td width="50%"><img src="plugin/assets/store/screenshot-global.png" alt="Categories and global skills"></td>
</tr>
</table>

Also included: a **recycle bin** (deleted or replaced skills can be restored with their categories), and
**two-way sync** of the library between a server and a Windows machine over SSH.

> The panel follows Orca's language: Chinese when Orca is in Chinese, English otherwise.

## How it works

<img src="docs/images/how-it-works.en.png" alt="How Skill Loadout works" width="100%">

- The library lives in `~/.orca-skill-library/skills/` (Windows: `%USERPROFILE%\.orca-skill-library\skills\`),
  one folder per skill with a `SKILL.md` inside.
- The `orca-skill` CLI (Node.js 20+, zero dependencies) creates the per-agent links in the workspace and records
  what is on in the workspace's `.orca-skills.json`.
- The Orca plugin is the UI. For a **remote server workspace** it runs `orca-skill` on the server through your
  local `orca` command; for a **local Windows workspace** it runs the copy of the CLI bundled with the plugin.

| Folder in the workspace | Agent | Kind |
|---|---|---|
| `.claude/skills` | Claude Code | symlink to the library |
| `.agents/skills` | Codex, Antigravity | mirror (independent copy) |
| `.agent/skills` | Antigravity only | mirror (independent copy) |
| `.codebuddy/skills` | CodeBuddy | symlink |

On a local Windows workspace every folder uses mirror mode, so no admin rights or Developer Mode are needed.
Some workspaces (for example Orca's Bots) make `.claude/skills` and `.agents/skills` links to one and the same folder.
Antigravity does not recognise a skill that is itself a symlink, so in such a shared folder every skill is a mirror
copy instead of a symlink, and Skill Loadout manages that folder once. Skills turned on by 1.3.0 there show up as
needing repair; the panel replaces them with copies the next time it opens (or turn them on again, `resync` or `doctor --fix`). Links you made by hand
and skill folders that came with the workspace are left alone.
When a skill in the library is updated, refreshing the panel automatically syncs its mirror copies across all registered workspaces and global directories; copies you edited manually are never overwritten.
Skill Loadout never overwrites or deletes a folder it did not create.

### Who sees an edit to a skill file

Workspaces are **not fully isolated** from each other. It depends on the folder you edit in:

- **Symlinked folders** (`.claude/skills` and `.codebuddy/skills` on Linux, unless they share a folder with a mirrored one) are the library itself. Editing a file there
  edits the library, so **every workspace that uses the skill changes**. The same goes for an agent that edits its own skill files.
- **Mirrored folders** (`.agents/skills`, `.agent/skills`, and every folder on Windows) are independent copies. An edit
  stays in that one place and reaches neither the library nor other workspaces. That copy no longer follows the library, and the panel says so.

When you turn off or delete a skill whose copy you edited, nothing is decided for you. You choose: **move it to the
recycle bin and turn it off** (it can be restored), or **keep it as the project's own** (the folder stays, Skill Loadout
stops managing it, and agents still read it).

To simply undo your edit while the skill stays on, click **Restore library version** on the card: the edited copy goes
to the recycle bin, the library version takes its place, and the agent switches do not change.

Restoring an edited copy from the recycle bin does **not put it back where it was**: it replaces the library version
with it, so every Bot and project that uses the skill changes.

Mirrors made by v1.2.1 and older are hard links, which are the same file as the library's. They are replaced with
independent copies on the next refresh.

## Status and known limitations

Skill Loadout 1.3 is in daily use, but it is still an early release. Please read this before installing:

- **Four agents only.** It manages skills for Claude Code, Codex, Antigravity and CodeBuddy. Other agents Orca can run (Cursor, Gemini CLI, GitHub Copilot, OpenCode, Grok, Kiro, Qoder and others) are **not adapted yet**: their skill folders are not written.
- **macOS has not been tested**, neither as a remote server nor as a local workspace.
- **Not tested by hand in 1.3:** projects on a remote server, connected from any computer, and typing with a Chinese input method on Windows (automated browser checks of the input boxes pass).
- **Tested setups:** local Linux workspaces and local Windows workspaces. Remote Linux servers were tested with earlier versions, not again with 1.3. A Windows machine used as a *remote server* is not supported.
- **skills.sh search uses an undocumented API**, the one the `skills` CLI uses. If skills.sh changes it, search stops working; pasting a GitHub link keeps working.
- **Installs come from public GitHub repositories only.** Other git hosts are not supported in the install box; local folders can be imported or copied into the library.
- When a repository's root folder is itself a skill, it is listed next to the skills below it. Installing the root skill copies its whole folder (including the files of the skills below, without `.git`); to use one of those on its own, tick it as well.
- A repository scan lists at most 200 skills. For a very large repository, paste the link of the skill's own folder.
- **A copy you edited stops following the library** until you decide what to do with it. The panel shows which one it is.
- **Two kinds of Bot folder are not recognised**, so skills the Bot writes itself still prompt for import: a Windows Bot whose agent is Antigravity (`.agents/skills` holds copies instead of a link), and a Bot whose `.claude/skills` was already a real folder, where Orca links each skill separately.
- On Windows a file that is open in another program cannot be moved. Turning that skill off then stops with a message that names the file; close the program and try again.
- **No update-from-source yet.** Skills installed from GitHub are not re-checked for newer versions; install again to update. (Edits you make to the library itself do reach every workspace.)
- The panel does not watch the disk. It refreshes when opened, when the workspace changes, after each action and on ⟳.
- After a switch, **new conversations always pick up the change; open ones usually need to be reopened**. CodeBuddy is the exception: name a newly enabled skill in the conversation, or start a new one.

Bug reports and agent requests are welcome in [Issues](https://github.com/klaycuwy/skill-loadout/issues).

## Quick start

### 1. Install the plugin

In Orca open **Settings → Plugins**, search for **Skill Loadout** and install it, or run:

```sh
orca plugin install klaycuwy.skill-loadout
```

Approve the permissions it asks for, then open **Skill Loadout** from the right sidebar.

### 2a. Local Windows workspace

Nothing else to install: the plugin ships its own CLI. You only need **Node.js 20+** on the machine.

### 2b. Linux workspace (this computer or a remote server)

The plugin runs `~/.orca-skill-library/bin/orca-skill` through a terminal and does not install it for you. Install the CLI
once **on the machine that holds the workspace** (Node.js 20+ required): log in to the server for a remote workspace, or
run this on your own Linux computer for a local one.

Tested on Linux. macOS has not been tested yet.

```sh
git clone https://github.com/klaycuwy/skill-loadout.git ~/skill-loadout
bash ~/skill-loadout/scripts/install-server.sh
```

Orca updates the plugin, but not this CLI. After a plugin update, run this on the same machine:

```sh
cd ~/skill-loadout && git pull && bash scripts/install-server.sh
```

### 3. Add skills

Use the **＋** button in the panel to search skills.sh or install from a GitHub link, or copy skill folders into the library:

```sh
cp -r /path/to/my-skill ~/.orca-skill-library/skills/
```

Then switch skills on in the panel. **New conversations always pick up the change; open ones usually need to be
reopened.**

Full guide, settings and troubleshooting: [docs/INSTALL.md](docs/INSTALL.md) (Chinese).

## CLI at a glance

The panel does everything below; the CLI is there for scripts and terminals.

```sh
orca-skill --workspace <path> list                           # library + on/off state
orca-skill --workspace <path> enable my-skill                # all four agents
orca-skill --workspace <path> enable my-skill --agents claude,codex
orca-skill --workspace <path> disable my-skill
orca-skill --workspace <path> disable my-skill --modified trash  # you edited its copy: trash it, or "keep" it for the project
orca-skill install https://github.com/<owner>/<repo>          # scan a repo for skills
orca-skill tags my-skill "01 Dev"                            # set categories
orca-skill global set "01 Dev" on                            # make a category global
orca-skill global skill my-skill off                         # all but this one ("on" to restore)
orca-skill doctor --fix                                      # check and repair links
orca-skill remove my-skill                                   # move to the recycle bin
orca-skill trash restore <id>                                # bring it back
```

The installer puts the CLI at `~/.orca-skill-library/bin/orca-skill` and does not change `PATH`.
Every command takes `--json`. See [docs/cli-protocol.md](docs/cli-protocol.md) for the full protocol.

## Sync between a server and Windows

```powershell
# server → this Windows machine
powershell -ExecutionPolicy Bypass -File scripts\sync-from-server.ps1 -Server user@your-server
# this Windows machine → server
powershell -ExecutionPolicy Bypass -File scripts\sync-to-server.ps1 -Server user@your-server
```

The source overwrites the target; replaced skills go to the target's recycle bin. Useful flags: `-DryRun`,
`-AddOnly`, `-SyncGlobal`, `-Prune`.

## Repository layout

```
cli/          orca-skill CLI (sources in cli/src/, bundled into single-file cli/orca-skill.mjs, zero deps) and its tests
plugin/       Orca plugin: panel UI, worker, bundled copy of the CLI
scripts/      server/Windows installers, sync scripts, image generators
docs/         install guide, design notes, CLI protocol
```

## Development

```sh
node --test 'cli/test/*.test.mjs'      # CLI tests
node cli/test/support/run-as-windows.mjs  # CLI tests on Linux with Windows rules (no symlinks, no POSIX modes, NTFS ids)
orca plugin test plugin --json         # plugin tests (needs the orca CLI)
node scripts/bundle-cli.mjs            # rebuild cli/orca-skill.mjs and plugin/cli/orca-skill.mjs after editing cli/src/
node scripts/readme-images.mjs         # rebuild the diagrams in docs/images
node scripts/promo-video.mjs           # rebuild the promo videos in docs/media (needs ffmpeg)
```

More: [design and architecture](docs/PLAN.md) · [plugin internals](plugin/README.md)

## License

[MIT](LICENSE). Agent logos belong to their owners and are used only to label the per-agent buttons.
