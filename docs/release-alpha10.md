# 0.2.0-alpha.10 — Peer wakeups, live capabilities and Run counts

A background reviewer can now send its findings to a specific interactive Run in the same Project. Start the receiver with `threshold run --attach --wake-on-peer` and address it by Run ID. When idle, the receiver can check the evidence in its own worktree and decide how to proceed. Automatic wakeups default off. The receiver can wake three times between operator inputs, and further messages stay in its inbox. [Peer messages and delivery states](user-guide.md#wake-an-idle-run-with-a-peers-evidence)

You can add or remove a Skill or MCP configuration while an interactive Run waits for input. Use `/cap attach skill ABSOLUTE_PATH` or `/cap attach mcp ABSOLUTE_PATH` in the attached CLI, or open the TUI Run inspector. Use `/cap detach` with the same kind and path to withdraw it. The Pi session continues. Earlier Skill text stays in the conversation, and removing an MCP configuration closes its connections and withdraws its tools. [Live capability controls](user-guide.md#change-skills-and-mcp-during-an-interactive-run)

The service now counts unsettled Runs and lifetime starts without imposing a home-wide limit on either. View both with `threshold status --all` or on the Project Board. Each unsettled Run still holds its worktree, including an idle interactive worker or an unknown exit awaiting recovery. Existing launchers may omit `--max-parallel-runs` and `--max-runs`. Both flags are accepted and ignored.

## Upgrade

Check for unsettled Runs on the Project Board. Once active work has finished, stop the service and install the new version. Keep your usual service home and Pi configuration.

```sh
threshold service stop
npm install -g threshold-lite@0.2.0-alpha.10
threshold --version
threshold service start
```

The first start upgrades the local database to schema 11 for peer delivery and capability history. If you need the option to return to alpha.9, keep a copy of the stopped service home before starting alpha.10. A launcher-managed installation should use its usual stop and start commands.

## Validation

On Windows x64 with Node 24.21.0 and Pi 1.7.0, all 102 source tests passed. A fresh installation of the release tarball exercised addressed peer delivery and in-session Skill and MCP changes using real Pi workers and a local model fixture. Scheduling tests against the installed service covered simultaneous Runs in separate worktrees and historical counts above 100 across restart.

In a live-provider check, a background reviewer reported a failing retry case. The addressed implementer woke with zero intervening client inputs, reproduced the failure and saved a fix that passed both tests. In a separate session, a worker called a newly attached MCP echo tool with a value supplied by a newly attached Skill. The server log confirmed the call and subsequent disconnect.
