# Threshold 0.2.0-alpha.13

## TUI v0.2

Run `threshold tui` against a running service. The [terminal guide](tui.md) covers keyboard shortcuts, mouse controls and CLI alternatives.

- **Project Board** groups Tasks by activity and attention. Filter with `/`, open the indicated Run with R and toggle details with V. Ctrl+P switches between Projects, Tasks, Runs and actions. Unsent drafts stay with their Run during this TUI session.
- **Chat** folds consecutive successful tool calls. Enter sends and Shift+Enter or Ctrl+J inserts a newline. Type `/` for commands, `//` for a literal slash, or Esc to turn a command into text. `/stop` and `/fresh` require confirmation.
- **Collaboration** shows up to 32 direct children per page across Tasks. The timeline separates the latest message to the parent, delivery state, latest checkpoint, exit and workspace reservation. Older services show partial results. A missing entry in that view cannot establish that a child never replied.

## What an agent can verify

- `read_task` exposes the current Run's peer wake policy, remaining allowance and blocked reason. `read_run_signals` reports the running service version. A missing tool route now produces `AGENT_ROUTE_UNAVAILABLE`, so a worker can distinguish an unavailable observation from a disabled wake policy.
- `send_message` confirms storage with `messageStored`. Directed sends include `recipientStatus` and a `recipientWake` snapshot when available. Eligibility can change after sending. A delivery marked `accepted` confirms Pi accepted the prompt. It does not prove a model turn started or the recipient reviewed the finding.
- `workspaceHeldByRun` describes that Run's reservation. A worker can report results before saving its last checkpoint and exiting. Check for other occupants before reusing a worktree.
- The CLI and agent extension withhold incompatible compact Board responses with `COMPACT_BOARD_UNAVAILABLE`. This avoids passing unrelated Tasks to a model when an older service ignores a filter. Keep the last valid cursor and check the service version before retrying.

See [delivery and workspace observations](user-guide.md#distinguish-a-finding-from-a-worker-exit). Wake limits, message delivery and worker lifecycle rules are unchanged.

## Upgrade

Check `threshold status --all` and finish active work first. Stopping the service affects managed workers. Back up the closed service home before installing. Reuse the same home and Pi agent directory, including any custom service flags.

```sh
threshold service stop
# Back up the closed service home here.
npm install -g threshold-lite@0.2.0-alpha.13
threshold --version
threshold service start
threshold service status
threshold status --all
```

Compare the installed and running versions. A service started before the upgrade may still have older code in memory. Legacy services can report an unknown version. Alpha.13 keeps schema 14 from alpha.12. See the [alpha.12 migration notes](release-alpha12.md#upgrade) for older installations. To roll back, restore the pre-upgrade backup and use the previous release.

## Validation

Windows x64, Node 24.21.0 and Pi 1.7.0. Tests cover TUI navigation, drafts and collaboration, incompatible service responses, peer delivery and workspace reservations. Integration tests use real Pi workers with a deterministic local provider. Native mouse and Chinese input were also exercised during TUI dogfooding.
