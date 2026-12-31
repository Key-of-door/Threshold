# Threshold

Threshold is a local multi-agent runtime where independent Pi coding agents work on persistent Tasks in a Git project and can wake one another with addressed messages.

![A reviewer finds a retry bug. Its message wakes the implementer, who reproduces the failure, patches the code and passes the tests. A separate Run then loads a Skill and calls a newly attached MCP tool.](docs/media/threshold-in-action.gif)

*Time-compressed replay of two recorded sessions.*

- **Persistent Tasks.** A fresh Run can read the latest acceptance criteria, selected plan, inbox and checkpoints after the previous worker exits.
- **Independent worktrees.** A reviewer can test the original code while an implementer edits its own copy.
- **Peer wakeups.** An idle Run can wake on an addressed finding or a worker’s exit. It decides how to act.
- **Live capabilities.** Attach or detach a Skill or MCP configuration while a Run waits for input and keep the same Pi session.

## Quick start

Open a terminal at the root of a Git repository. You’ll need npm, Node 24.18+ and a model provider. On Windows, use Node 24 LTS 24.20+ and Git for Windows Bash.

```sh
npm install -g threshold-lite
threshold setup
threshold service start
threshold project create --repo .
threshold task create
threshold run --attach
```

Run the commands one at a time. Skip setup if Pi already has your model credentials. For a first Task, try “Find the test command and save it in a checkpoint.” Select that Task and your model when prompted. Leave optional capabilities blank.

After `service start`, you can also open `threshold tui` and do the remaining steps there. In the attached CLI, `/detach` leaves the worker running. Use `threshold run stop RUN_ID` to end it.

Use `/task` to revise the criteria, `/plan` to choose an approach, `/goal` and `/pause` to control continuation, or `/fresh` to review a replacement session. In an interactive Run, type `/` in Chat to see commands.

**New in [alpha.13](docs/release-alpha13.md)** · Open [TUI v0.2](docs/tui.md) and choose **Collaboration** to see which workers sent findings, saved checkpoints or exited. Switch Runs with Ctrl+P without losing a draft. Agents can check why a peer cannot wake and detect an older service that ignores Board filters.

## How it fits together

![One Git Project contains two Tasks, each with its own inbox and checkpoints. In the retry-handling Task, reviewer Run B sends an addressed message to implementer Run A in a separate worktree. Run C works on documentation in the second Task.](docs/media/threshold-architecture.png)

Pi runs each agent. Threshold stores shared Task records in SQLite. Git holds the code. An operator can send input to a Run and select its capabilities. A peer message carries the sender’s identity and grants no approval.

## Validated environments

| Environment | Version tested | What ran |
| --- | --- | --- |
| Windows x64, Node 24.21.0 | alpha.13 · Pi 1.7.0 | Native TUI, source tests and real Pi workflows against a fresh package install |
| Debian 13.6 x64, Node 24.19.0 | alpha.7 · Pi 0.99.1 | Published npm install, real Pi workers, CLI and TUI |
| Ubuntu 24.04 x64 on WSL2, Node 24.18.0 | alpha.7 · Pi 0.99.1 | Clean source install and 84 tests |

**Alpha status.** The runtime is ready for local experimentation with a trusted OS user. APIs and UX may change. Executable Extensions are selected at startup. Skills and MCP configurations can also change during an interactive Run.

[Documentation](docs/README.md) · [Contributing](docs/README.md#contributing) · [Apache-2.0 license](LICENSE)
