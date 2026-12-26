# Threshold TUI v0.1

The TUI is an optional terminal interface alongside the CLI, included since `threshold-lite@0.2.0-alpha.6`.
Both interfaces use the same service, Projects, Tasks and Runs. CLI commands and JSON output remain available.

## Start

Install or update Threshold, then run these commands separately:

```sh
npm install -g threshold-lite@alpha
threshold service start
threshold tui
```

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

- **Project Board:** browse Tasks, recent activity summaries and unresolved Runs; create Tasks or archive/restore Projects.
- **Task:** read instructions, checkpoint and inbox, record a work assessment with a note, or configure a fresh Run.
  On the Checkpoint tab, choose **Checkpoint history** to browse earlier summaries and the Git snapshot saved with each one. **Older checkpoints** pages backwards. **Return to latest** restores the live view.
  Messages and checkpoints retain their source. They are narratives to check against the workspace, not test results.
- **New Run:** choose its objective, existing workspace, model, thinking, context/output ceilings, execution mode
  and explicit Skill/Extension/MCP configuration paths (one per line). Configuration belongs to this Run. Under **Run → Inspect / configuration**, an idle interactive Run can attach Skill or MCP paths and detach individual entries.
  New Run forms start with empty capability selections. For an interactive Run, **Wake when addressed by a peer Run**
  allows targeted evidence to start another turn once the worker is idle. This is off by default.
  MCP uses selected JSON files only; global/project MCP discovery stays off. Run Inspect includes selection
  metadata and timestamped transport observations. See [MCP capabilities](mcp.md).
- **Run:** inspect startup configuration and public activity, send input, or explicitly stop that Run.
  Run lifecycle, working/waiting phase and client connection state are displayed separately.
  In a live interactive Run, choose **Command** beside **Send input to this Run**. For example, type
  `/cap attach mcp "/work/my project/pycharm.json"` and press Enter. Capability changes require an idle Run.
  An invalid command stays in the editor for correction. **Send input to this Run** sends the text as entered, including leading slashes.
  Use `/task` to edit this Task's shared instructions. Enter adds a line in the Task editor and **Save Task instructions** or Ctrl+S saves a revision.
  Use `/plan` in an idle Run to request alternatives. When the options arrive, open **Review plan options**, add an optional constraint and choose a letter. After reviewing, you can also use **Command** and enter `/plan choose B Preserve the public API`. If the Task already has a plan, `/plan` shows it and `/plan propose` asks for alternatives.
  Use `/goal` in an idle interactive Run to keep working on the current Task across turns. The Run header shows the mode, turn count and reason. Use `/goal status` for the full note, `/pause` to let the current turn finish, or `/stop` to end the worker. Sending ordinary input also pauses automatic continuation.
  In New Run, enable **Wake when addressed by a peer Run** to set an optional wake limit (default 3). The Run header shows the remaining allowance and delivery counts. Inspect shows checkpoint and message totals, last turn, observed HEADs and available Pi context estimates.
  Use `/fresh` to review the current Run's model, worktree, peer-wake policy and selected files. **Stop and start fresh Run** replaces the idle worker and opens the new Run.
- **Git:** inspect the chosen workspace's status, tracked staged/unstaged diff or a small text file. Workspace and
  observation time stay visible; checkpoint Git describes a historical observation.
- **Service:** inspect home-wide Run counts and unresolved worktrees, or explicitly start/stop the service.
  Stopping the service affects its managed workers; quitting the TUI does not.

Input targets are explicit. **Write to Task inbox** stores a persistent message without launching or notifying
a worker. **Send input to this Run** targets that live worker. A **Task work assessment** changes the Task's
status with a note. Input acceptance does not prove processing. An unconfirmed write is not automatically retried.

## Navigation and input

| Action | Keyboard / mouse |
| --- | --- |
| Select and activate | Tab / Shift+Tab or arrows, then Enter; or click |
| Return | Esc; unsent editor/form drafts stay in this TUI process |
| Global Commands menu | `/` or Ctrl+P outside editors |
| Run command | **Command** next to the Run input button, then Enter or **Execute** |
| Scroll | PageUp/PageDown, wheel/trackpad, scrollbar |
| Search scrolling content | Ctrl+Shift+F; fixed header/footer and other pages are outside this search |
| Refresh | Ctrl+R |
| Multiline input | Enter adds a newline; pasted text does not submit |
| Submit/save | Ctrl+S, the named button, or Ctrl+Enter where supported |
| Full record time | Show recorded time on a Message or checkpoint; Run times are in Inspect |
| Copy text | Drag-select; `--no-mouse` uses terminal-native selection |
| Quit | Commands → Quit view, or Ctrl+C |

The context bar shows your location. Lists emphasize names and work state; full IDs remain available on the
object's page. Wide Task views use two columns; narrow views stack. Board navigation preserves the reading
position while refreshing. During editing, background navigation is locked. Leaving the TUI discards unsent drafts.

## Limits and validation

Public activity includes completed replies and tool start/end summaries in a finite in-memory window. There
is no token-by-token streaming, full tool-result body or activity reconstruction after service restart. Truncation
and unavailable observations are shown explicitly. No general tool-approval system is added by the TUI.

On Windows, TUI v0.1 was exercised with terminal input, resize, native mouse selection and Chinese IME.
Debian alpha.7 validation included a real terminal at 120×36 and 40×20. The WSL2 checks covered the CLI
and service. See [validated environments](../README.md#validated-environments) for the versions tested.

See the [user guide](user-guide.md) for provider setup, worktrees, recovery and CLI workflows.
