# Threshold TUI v0.2

The TUI is an optional terminal interface alongside the CLI, included since `threshold-lite@0.2.0-alpha.6`.
Both interfaces use the same service, Projects, Tasks and Runs. CLI commands and JSON output remain available.

## Start

TUI v0.2 ships with `threshold-lite@0.2.0-alpha.13`. For an existing installation, follow the [upgrade guide](release-alpha13.md#upgrade) first. For a new installation, run these commands separately.

```sh
npm install -g threshold-lite
threshold service start
threshold tui
```

From a source checkout, use `node src/cli.mjs tui`. Check `threshold service status` when the running service predates the installed package.

For model setup, use `threshold setup` before starting the service if Pi is not already configured.
Use an interactive VT terminal; on Windows use Node 24 LTS >=24.20.0 (validated with 24.21.0).
The TUI does not support `--json` or `TERM=dumb`; use ordinary CLI commands for scripts.

Inside a registered repository, the TUI opens its Project Board. Otherwise it opens the Project picker.
You can register a Project and create a Task inside the TUI. Opening the interface never launches a Run
automatically. Quitting it or leaving a Run view does not stop workers or the service.

With a custom service home, pass the same path to both commands:

```sh
threshold service start --home PATH
threshold tui --home PATH
```

Optional entry flags: `--project ID`, `--task ID` or `--run ID`; unique ID prefixes are accepted.
Use `--project` to scope Task/Run lookup. Choose either `--task` or `--run`, not both.
`--no-mouse` leaves selection to the terminal; `--no-color` / `NO_COLOR` and `--ascii` provide display fallbacks.

## Work in the TUI

- **Project Board** groups work by attention, working, other open work and done. A Task with a waiting Run or a pending plan can still have other active Runs. Filters can overlap. Additional held worktrees stay visible, even when their Run predates the latest one. The selected row previews the latest checkpoint and inbox count. Use **V Expand** for detailed records and the Project path.
- **Task:** read instructions, checkpoint and inbox, record a work assessment with a note, or configure a fresh Run.
  On the Checkpoint tab, choose **Checkpoint history** to browse earlier summaries and the Git snapshot saved with each one. **Older checkpoints** pages backwards. **Return to latest** restores the live view.
  Messages and checkpoints retain their source. They are narratives to check against the workspace, not test results.
- **New Run:** choose its objective, existing workspace, model, thinking, context/output ceilings, execution mode
  and explicit Skill/Extension/MCP configuration paths (one per line). **Show advanced settings** opens limits and capability paths. The worktree picker marks observed occupancy and the service checks again at launch. Under **Run → Inspect**, an idle interactive Run can attach Skill or MCP paths and detach individual entries.
  New Run forms start with empty capability selections. For an interactive Run, **Wake when addressed by a peer Run**
  allows targeted evidence to start another turn once the worker is idle. This is off by default.
  MCP uses selected JSON files only; global/project MCP discovery stays off. Run Inspect includes selection
  metadata and timestamped transport observations. See [MCP capabilities](mcp.md).
- **Run** opens on **Chat**. Adjacent successful tool calls fold into one expandable row. Failed, incomplete and interleaved calls remain visible. **Inspect** retains the Run record and configuration.
  Run lifecycle, working/waiting phase and client connection state are displayed separately.
  In a live interactive Run, type a command in Chat or use the separate **Command** editor. For example, type
  `/cap attach mcp "/work/my project/pycharm.json"` and press Enter. Capability changes require an idle Run.
  An invalid command stays in the editor for correction. **Multiline** opens a separate literal draft. A pasted command in an empty Chat is literal. Pasting alone never submits it.
  Use `/task` to edit this Task's shared instructions. Enter adds a line in the Task editor and **Save Task instructions** or Ctrl+S saves a revision.
  Use `/plan` in an idle Run to request alternatives. When the options arrive, open **Review plan options**, add an optional constraint and choose a letter. After reviewing, you can also use **Command** and enter `/plan choose B Preserve the public API`. If the Task already has a plan, `/plan` shows it and `/plan propose` asks for alternatives.
  Use `/goal` in an idle interactive Run to keep working on the current Task across turns. The Run header shows the mode, turn count and reason. Use `/goal status` for the full note, `/pause` to let the current turn finish, or `/stop` to end the worker. Sending ordinary input also pauses automatic continuation.
  In New Run, enable **Wake when addressed by a peer Run** to set an optional wake limit (default 3). The Run header shows the remaining allowance and delivery counts. Inspect shows checkpoint and message totals, last turn, observed HEADs and available Pi context estimates.
  Use `/fresh` to review the current Run's model, worktree, peer-wake policy and selected files. **Stop and start fresh Run** replaces the idle worker and opens the new Run.
- **Collaboration** shows direct children of this Run across Tasks. The latest message addressed to the parent, delivery state, latest checkpoint, recorded exit and occupancy are separate observations. Select a child to open it. Esc returns to the parent view. The timeline is a summary of the displayed page, newest first. Message and checkpoint excerpts are limited to 180 characters. A released workspace can still have an unknown prior outcome.
  The local service query `GET /runs/:id/collaboration` returns up to 32 children per page. Older services show **partial** coverage using the Board, recent Runs and the recent Task inbox. This may omit older children or evidence. A missing entry does not establish that an event never happened.
- **Git:** inspect the chosen workspace's status, tracked staged/unstaged diff or a small text file. Workspace and
  observation time stay visible; checkpoint Git describes a historical observation.
- **Service:** inspect home-wide Run counts and unresolved worktrees, or explicitly start/stop the service.
  Stopping the service affects its managed workers; quitting the TUI does not.

Input targets are explicit. **Write to Task inbox** stores a persistent message without launching or notifying
a worker. **Chat** and **Multiline** target only the named live Run. A **Task work assessment** changes the Task's
status with a note. Input acceptance does not prove processing. An unconfirmed write is not automatically retried.

## Navigation and input

| Action | Keyboard / mouse |
| --- | --- |
| Select and activate | Tab / Shift+Tab or arrows, then Enter; or click |
| Return | Esc; unsent editor/form drafts stay in this TUI process |
| Switch or search | Ctrl+P opens Projects, actions and recent Runs/Tasks in the selected Project. Search by name, worktree or ID. Choose **Open Task or Run by ID** for older records. |
| Board | / filters, Enter applies, Esc clears, R opens the indicated Run and V toggles detail |
| Chat | Enter or Ctrl+S sends, Shift+Enter, Alt+Enter or Ctrl+J adds a line |
| Interactive Run command | Type /, use arrows and Tab to complete, Enter confirms a complete command. Esc converts the command to literal text. Type // to send one leading slash. |
| Stop or replace | /stop and /fresh open a separate confirmation. Esc cancels. |
| Scroll | PageUp/PageDown, wheel/trackpad, scrollbar |
| Search scrolling content | Ctrl+Shift+F; fixed header/footer and other pages are outside this search |
| Refresh | Ctrl+R |
| Multiline and form editors | Enter adds a newline. Ctrl+S saves or sends. |
| Submit/save | Ctrl+S, the named button, or Ctrl+Enter where supported |
| Full record time | Show recorded time on a Message or checkpoint; Run times are in Inspect |
| Copy text | Drag-select; `--no-mouse` uses terminal-native selection |
| Quit | Commands → Quit view, or Ctrl+C |

The context bar shows your location. Lists emphasize names and work state; full IDs remain available on the
object's page. Wide Task views use two columns; narrow views stack. Board navigation preserves the reading
position while refreshing. The inline composer keeps a separate draft per Run while you switch. Dedicated form editors lock background navigation. Leaving the TUI discards unsent drafts.

## Limits and validation

Public activity includes completed replies and tool start/end summaries in a finite in-memory window. There
is no token-by-token streaming, full tool-result body or activity reconstruction after service restart. Truncation
and unavailable observations are shown explicitly. No general tool-approval system is added by the TUI.

On Windows, TUI v0.1 was exercised with terminal input, resize, native mouse selection and Chinese IME.
Debian alpha.7 validation included a real terminal at 120×36 and 40×20. The WSL2 checks covered the CLI
and service. See [validated environments](../README.md#validated-environments) for the versions tested.

See the [user guide](user-guide.md) for provider setup, worktrees, recovery and CLI workflows.
