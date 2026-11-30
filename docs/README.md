# Threshold documentation

Start with the [project README](../README.md). This page only says where things are.
文档索引：用户文档在本目录，设计稿在 `design/`，开发过程与历史观察在 `history/`。

## Using Threshold

- [User guide](user-guide.md): configuration, messages, worktrees, capabilities, errors and current limits
- [TUI](tui.md): Threshold TUI v0.1
- [MCP capabilities per Run](mcp.md)
- [From the 0.1 prototype to 0.2 alpha](cli-migration.md)
- [Windows Pi exit validation](runtime-validation.md)

## Release notes

- [0.2.0-alpha.10](release-alpha10.md) adds opt-in peer wakeups and live Skill/MCP changes, and removes home-wide Run quotas.
- [0.2.0-alpha.9](release-alpha9.md) upgrades Pi to 1.7.0 and fixes MCP tool counts for string response IDs.
- [0.2.0-alpha.8](release-alpha8.md): Run-local MCP capabilities and Pi 1.1.0
- [0.2.0-alpha.7](release-alpha7.md): Pi 0.99.1 maintenance update
- [0.2.0-alpha.6](release-alpha6.md): Threshold TUI v0.1

## Direction and design

- [Current state and direction](current-state-and-direction.md) (dated working reference, not a roadmap)
- [Working architecture reference](working-architecture.md)
- [`design/`](design/): TUI, CLI visual and MCP design notes
- [TUI development and dogfood validation](tui-dogfood.md)

## History

[`history/`](history/) keeps dated development and observation records: first self-hosting, scheduler
experiments, first-user sessions, interactive Runs and the 0.1 prototype CLI reference. They describe what
happened at the time and may not match the current implementation; check the code and the README first.

## Repository checks

From a source checkout, run `npm run check:hygiene` (Node and Git required; no dependency install).
This runs the checker's regression tests, then scans Git-tracked files for personal local paths and
broken relative inline Markdown links. Stage new files and deletions first so the scan uses the
intended file list. Link checks cover file/directory targets, not heading anchors or external URLs.
