# Threshold user guide

Use `threshold --help` for the command list and `threshold run --help` for a specific command.

The [Threshold TUI](tui.md) is an optional interface alongside the CLI. After `threshold service start`, run
`threshold tui` to enter it. Both interfaces use the same service/home and Project history; you can keep
using CLI commands. See the [TUI guide](tui.md) for input targets, keyboard/mouse behavior and current limits.

On Windows, use **Node 24 LTS, version 24.20.0 or newer**; 24.21.0 was validated with
immediate model-fixture replies and the full test suite. Older Windows Node 24.18/24.19
can abort during Pi teardown after a completed tool call. This is not Task failure or a
reason to retry a write blindly. Check persisted state and the Run exit record.
See [runtime validation](runtime-validation.md). Upgrade/restart the service itself:
managed Pi workers use the Node executable that launched that service.

## WSL2

Ubuntu 24.04 x64 on WSL2 was tested with Node 24.18.0, Threshold 0.2.0-alpha.3 and Pi 0.85.1.
Install Linux Node 24.18+ and Git first, then run the following **inside your WSL terminal**:

```sh
node --version
git --version
npm install -g --prefix "$HOME/.local" threshold-lite@alpha
export PATH="$HOME/.local/bin:$PATH"
threshold --version
threshold setup
threshold service start
```

Finish each interactive command before entering the next. Keep the PATH addition in your
shell profile if it is not already there. Use `command -v node` and `command -v threshold`
to check that you are using Linux executables, not a Windows installation under `/mnt/c`.

Choose an existing Linux folder when creating a Project, for example `/home/me/my-project`.
For WSL development, Microsoft [recommends keeping project files in the Linux filesystem](https://learn.microsoft.com/en-us/windows/wsl/filesystems#file-storage-and-performance-across-file-systems).
This validation used Linux storage, including a path with spaces and Chinese characters;
shared Windows-mounted workspaces were not tested.

WSL has its own Pi config (`~/.pi/agent`) and Threshold data (`~/.local/state/threshold`, or
`$XDG_STATE_HOME/threshold`). Windows credentials/configuration are not automatically configured
there. Use `threshold setup` inside WSL; do not reuse a Windows `shellPath` ending in `bash.exe`.
Keep each service home within one OS environment rather than sharing a live SQLite home between
Windows and Linux. `service start` returns to the same terminal; `service stop` stops managed workers.
Shutting down WSL ends its processes; persisted project state survives, but an interactive
conversation does not. The normal unknown-Run recovery rules still apply after an unclean exit.

The WSL smoke used a local model fixture with real Pi, Bash and collaboration tool execution.
The later alpha.7 suite passed on WSL2 with Node 24.18.0. Native Debian was checked separately.
See [validated environments](../README.md#validated-environments). Windows localhost proxies may also need separate WSL setup;
an installation succeeding does not prove that your provider endpoint is reachable.

## Provider setup

### Guided setup

Available in **0.2.0-alpha.2**. Install or update with `npm install -g threshold-lite@alpha`
and check `threshold --version`. In a source checkout, `node src/cli.mjs` runs that checkout;
it does not update a separately installed global `threshold` command.

Use these commands **one at a time**, finishing each prompt before the next command:

1. `threshold setup` — select the provider/model and enter the API key.
2. `threshold service start` — start the background service and return to this terminal.
3. `threshold project create` — choose an existing folder by absolute path.
4. `threshold task create` — select a Project and enter the Task title/instructions.
5. `threshold run --attach` — select a Task/model and start a conversation.

Keep the `threshold` prefix on commands. Inside a prompt, enter the requested value rather
than the next command: for example `deepseek` at **Provider name**. A hidden key prompt shows
no characters as you type. Enter accepts a displayed default; Ctrl+C cancels the prompt.

`setup` asks for provider name, model ID, and a hidden API key. **Run the command first,
then paste the key at the hidden input prompt**; it is never a command-line argument.
Existing Pi models work as before. For an unknown model, setup asks for its API base URL
and format; DeepSeek uses the included compatible model settings. On Windows it also
offers the installed Git Bash path if no shell is configured. It makes no model call.

The wizard writes ordinary Pi `models.json`, `settings.json`, and `auth.json` under
`~/.pi/agent` (or explicit `--agent-dir`). The key is **local plaintext**, protected by the
local user's file access, not an OS credential vault or a sandbox. It stays out of Project,
Task and Run records. Other providers/settings are retained. Entering a replacement key
replaces that provider's stored credential and removes its old `models.json` key override.
Leaving the key blank keeps the existing credential method. Existing OAuth/command-based
setups remain supported through Pi; the wizard itself configures API keys only.

New workers read the saved settings, even when the service is already running. Updating
a shell environment variable still requires restarting the service in that environment.
An already running worker keeps its configuration. `setup` uses the current service's
agent directory when known; an explicit `--agent-dir` always wins. When starting a service
with a custom agent directory, supply that option again.

`service start` starts one background Node process and waits for readiness; it returns to
the same terminal. It does not install a Windows service, login item or system autostart.
Repeating it for a running service reports the existing instance without changing its
configuration. `service status` distinguishes running, stopped, stale markers and
unconfirmed availability using this home's runtime markers. Missing markers do not establish
that an old process has exited. `serve` is still the foreground diagnostic entry point.
No stale-lock or unknown-worker recovery is automatic.

Create a project folder yourself, then enter its absolute path when `project create`
asks. If it is not a Git repository, initialization requires `y` or `yes`; Enter means no. Existing
files are kept. An explicitly selected subfolder of another Git repository is rejected
with the parent root shown, rather than silently registering that parent. For scripts:

```sh
threshold project create --repo "E:/my-project" --init-git
```

`task create` asks for missing title/instructions and, when necessary, the Project.
`run --attach` lists Tasks and models so you can choose numbers rather than copy UUIDs.
The configured default model is offered, not forced. The guided path also asks for an
optional objective, Skill path, Extension path and MCP configuration file path. Blank capability inputs mean none;
independently launched Runs have their own selections. Use repeated flags for multiple capabilities.
Native model choices come from Pi's local catalog/configuration, not a live provider query.
Extension-defined models can still be selected explicitly with `--provider`/`--model`.

Pipes and `--json` never prompt. Their existing required Task/provider/model flags and
Run startup policy remain unchanged: `run` is background; `run --attach` is interactive.
Existing data response shapes are retained. `/models` is a new read-only configuration
listing without credentials; the local `server.json` locator now also records `agentDir`.
The alpha.2 onboarding changes needed no database migration. Alpha.3 adds the v7
Project archive migration described below.

For ordinary configured models, missing local credentials/model IDs are reported before
inserting a Run. Credential presence is not online authentication or connectivity proof.
When a custom Extension is selected, Pi resolves its potentially custom provider/auth
during startup. Known runtime failures give bounded diagnostics; raw provider errors and
request payloads are never copied into project history.

### Manual / existing Pi setup

Threshold uses Pi's configuration for model routing and login. If Pi already works with
your provider, use the same agent directory. The service defaults to `~/.pi/agent`; `--agent-dir PATH`
selects another directory. Service restarts must select it again. No author-specific configuration is required.

A minimal DeepSeek example is included in `examples/pi/models.json`. From a source checkout, copy that
file to a new Pi configuration directory. From an installed package, the example is under the package
directory reported by `npm root -g` (or `npm root -g --prefix YOUR_PREFIX`), in `threshold-lite/examples/pi/`.
The example references `DEEPSEEK_API_KEY`; it contains no credential. Supply that environment variable
using your normal secret setup in the terminal that launches `threshold service start` or `threshold serve`.
Do not paste the value into Task instructions, Run objectives or command examples shared with others.

On Windows put this in that Pi directory's `settings.json` (adjust the executable if installed elsewhere):

```json
{"shellPath":"C:/Program Files/Git/bin/bash.exe"}
```

Then start `threshold service start --agent-dir YOUR_PI_CONFIG` and use `--provider deepseek --model deepseek-flash`
on a Run. Model calls are billable according to your provider. The example's context/output settings
are conservative local settings, not claims about maximum provider capabilities.
Other providers use Pi's native setup; see [Pi configuration](https://github.com/earendil-works/pi/tree/v1.7.0/packages/coding-agent).
The bundled catalog now includes `deepseek-flash`; setup uses that entry without requiring a custom
`models.json`. Existing custom declarations and stored credentials remain supported.
Upstream built-in extensions are not automatically enabled. Selecting an MCP configuration explicitly loads
Threshold's Run-local MCP adapter and Pi's codemode/tool-search support; global/project MCP discovery remains off.

## Data and project selection

### Terminal appearance

Human output puts work titles first, status and exceptions next, and paths/IDs/hashes in secondary text.
Top-level help and service startup show the small Threshold face on capable terminals. Routine queries,
errors and JSON do not. `--no-color` or the presence of `NO_COLOR` disables styling; `--ascii` selects simple
decorative symbols without changing your project text. Redirected output and `TERM=dumb` are plain.
Color follows the terminal palette (with the approved accent on true-color terminals), without a font dependency.

Narrow terminals stack headings/metadata instead of relying on fixed columns. Long content wraps naturally
in your terminal: Message bodies and Task/checkpoint text are not shortened. Board output remains a preview;
use Task detail and the Message pagination commands for the full content. Terminal escape controls in stored
text are stripped or shown visibly in human output; `--json` retains the original data and formatting contract.

Board objective and checkpoint excerpts each use one display-width-bounded text line with an ellipsis
when clipped. Run state/ID stays on its own line. Wide characters and grapheme clusters are measured
with `string-width`; ambiguous character widths and emoji appearance can still vary by terminal/font.
Full Task checkpoints, messages, Run inspection and stored text are unchanged. Board and status remain
static snapshots; `run attach` is the separate live view. Activity marks do not claim progress.

An ended Run is displayed neutrally. Recorded errors, nonzero exits and unknown state remain explicit;
none of these updates the Task assessment. Run counts apply across all Projects in that home.
Capability labels come from selected paths, and do not imply a built-in role or verified extension execution.
Unavailable runtime observations after restart are not displayed as zero activity.

Commands printed as next steps carry an explicit `--home` selection when supplied. Only an attached
terminal polls live activity; ordinary queries return immediately.

## Per-Run model settings

```sh
threshold run --task ID --provider PROVIDER --model MODEL --thinking high --context-window 64000 --max-output-tokens 2048
```

All three flags are optional and apply only to the new Run, including an interactive Run.
Each independent launch chooses its own settings. An explicit `/fresh` replacement reuses the reviewed settings.
The service API accepts the same selection as `modelSettings: { thinking, contextWindow, maxOutputTokens }`.
Agent-started Runs also default to an empty selection; they do not inherit these values from their caller.

- `--thinking`: `off`, `minimal`, `low`, `medium`, `high`, `xhigh`, or `max`, subject to the model's supported levels. Unsupported explicit levels fail instead of silently being clamped.
- `--context-window`: a positive integer token count used by Pi for context management/compaction. It cannot exceed the window declared in the selected Pi model catalog/configuration. It does not expand the provider's actual capacity or promise that all of the window is available for input.
- `--max-output-tokens`: a positive integer ceiling for one response, not a total Run budget or a requested answer length. It cannot exceed the declared model output ceiling or selected context window. Pi may lower the actual request limit to fit remaining context; reasoning may share this allowance. OpenAI Responses requires at least 16.

The current pinned adapter verifies output-limit forwarding for `openai-completions`, `openai-responses` (unless disabled by model compatibility settings), and `anthropic-messages`.
Other transports reject an explicit output cap until that path is verified. In particular, ChatGPT subscription login (`openai-codex`) currently does **not** forward an output cap:

```sh
threshold run --task ID --provider openai-codex --model gpt-5.5 --thinking high --attach
```

Without flags, existing behavior remains: Threshold asks Pi for `low` thinking (Pi may map this to `off` for a non-reasoning model), and Pi supplies its configured context/output defaults.
Conflicting thinking/output fields in Pi `samplingParams` must be removed before selecting the corresponding flag; they must not silently override the Run's request.
If a model catalog entry understates a capacity supported by your provider, correct that model's Pi `models.json` entry first; these flags never bypass that declaration.
Capacity errors show model, requested value, local ceiling and the service's configuration file path.
This is a local validation failure, not an HTTP rejection from the provider.

`threshold setup` displays existing capacity declarations without changing them. For a model absent from
Pi's local catalog it asks you to confirm context/output capacities against provider documentation.
The official DeepSeek Flash example declares 1,000,000 context / 384,000 output tokens according to the
[DeepSeek specification](https://api-docs.deepseek.com/quick_start/pricing/). Those values are not silently
assigned to arbitrary models or third-party endpoints. Existing 128K/4096 declarations are retained until
you explicitly correct them. These capacities also supply Pi defaults when Run flags are omitted;
use `--max-output-tokens` for a lower per-response limit when desired.

`threshold status --run ID` and `--json` expose `modelSettings.requested` and `modelSettings.effective`.
Effective values are observed from Pi **at startup before the first model turn**, not measurements of every later request or a guarantee of provider enforcement.
For provider-managed/unverified output limits, `maxOutputTokens` is `null` and `outputLimit` explains why.
Pending/failed startup and historical Runs have no effective observation; old Runs are not assigned invented defaults.
Extensions may later change models or settings; the startup record is not a continuous monitor.

Known model/configuration errors reject creation before allocating a Run. Extension-defined models are resolved inside Pi;
if their settings cannot be applied and verified, the created Run ends with an explicit error before its first model turn.

## Background execution deadline

A new background Run defaults to **1800 seconds (30 minutes)** for its initial autonomous turn:

```sh
threshold run --task ID --provider PROVIDER --model MODEL --turn-timeout 3600
threshold run --task ID --provider PROVIDER --model MODEL --turn-timeout 0
```

The clock starts with the initial prompt, after runtime/model/capability startup. It includes model requests,
retries and tool loops until Pi reports settled; it is not a per-response timeout or a token budget.
`0` means no turn deadline. Integers up to 2147483 seconds are accepted. Provider, RPC, tool and OS limits still apply.
The flag only applies to new background Runs, not `--attach` or `run attach`.
The service API and peer launch route accept `turnTimeoutSeconds`; omission uses the same default and
never inherits a caller's override. Board resources expose `defaultTurnTimeoutSeconds`.

Run creation/detail, Board and attach show the selected policy. Run JSON persists
`execution: { mode, turnTimeoutSeconds, wakeOnPeer?, stopReason? }`. Interactive Runs use a null timeout;
historical Runs have `execution: null` rather than guessed limits. Schema v9 adds this nullable Run metadata.
`stopReason` records timeout, client stop or service stop; an `_idle` suffix means the service observed
an interactive Run waiting with no pending/queued input at the stop request.

On timeout Threshold stops Pi, preserves the deadline reason through abort cleanup, and releases its
Run occupancy after the exit observation. It does not synthesize a checkpoint, undo file changes or
start a finalization turn. Inspect Project/Git before continuing in a new Run.

## Interactive Runs

```sh
threshold run --task ID --provider PROVIDER --model MODEL --attach
threshold run attach ID
threshold run stop ID
```

`--attach` at startup chooses an interactive worker: it works, replies, and waits for further input.
Ordinary `run` chooses background execution and exits after Pi reports `agent_settled`, including its
automatic retries/queued continuations. Later attach/detach never changes that startup policy.

In an attached terminal, Enter submits a line. While Pi is working, it queues steering at its supported
tool boundary, without interrupting the current tool; while idle, it starts another round in the same
native session. Input acceptance does not establish processing. Failed delivery is reported as unconfirmed;
inspect subsequent activity before resending. The service accepts at most one pending submission per Run
and limits the observed pending queue to 16. Ended Runs reject input rather than starting a replacement.

`/detach`, Ctrl+C or closing the terminal leaves the worker alone. `run stop` explicitly interrupts one
worker; `service stop` stops all managed workers. Idle interactive workers continue to occupy their worktrees. Board shows their live interaction phase where available. Waiting is still durable Run
status `running`, and says nothing about Task completion. Interactive conversations have no fixed lifetime;
provider, context and operating-system limits still apply. No idle auto-stop is introduced.

The view shows completed public replies, compact tool starts/results and client input. It does not stream
private reasoning or expose the raw Pi conversation. Public activity is limited to 256 events / 256 KiB
per held Run; long replies are previewed up to 12,000 characters. Eviction is explicitly reported. The service
retains at most 64 jobs after completed-job eviction, in addition to any active jobs. Live activity is runtime-only and unavailable after service restart. New Runs persist their startup
execution policy for inspection. Each new worker starts its own conversation.
Use a checkpoint or Message for something that should survive. A fresh Run receives neither this buffer nor
its predecessor's conversation. Talking about deployment does not issue a Human Decision.

The first live view prints replies when complete rather than token by token. No animated progress is invented.
Non-TTY `run attach` (including pipes) and `run attach --json` return **one snapshot**, consume no stdin, and
do not follow. `run --attach --json` starts an interactive worker and returns its first live snapshot; that
worker remains alive until stopped. Existing status/Board JSON formats are unchanged. `TERM=dumb` avoids
terminal redraws; monochrome and ASCII options remain supported. Lost observation connections are explicit
and do not imply worker cancellation. HTTP live reads and input are local client endpoints, not a remote
authentication or sandbox boundary; use only in the existing trusted-local-user environment.

### Locating data and projects

`threshold serve` prints its home. CLI commands default to the same OS user data directory, independent
of cwd. The defaults are `%LOCALAPPDATA%/Threshold` on Windows, `~/Library/Application Support/Threshold` on macOS,
and `$XDG_STATE_HOME/threshold` or `~/.local/state/threshold` on Linux. Use `--home PATH` on both service
and client commands to select a different home, including a prototype installation's existing data directory.
Pi settings and credentials live separately from Threshold's SQLite project data.

`project create` registers the current Git root, or `--repo PATH`; `--name TEXT` is optional. Repeating
it for a registered root returns the existing Project without renaming it. `task create`, `board` and
plain `status` recognize a registered repository from subdirectories. Related Git worktrees can match
the Project when there is a unique match; ambiguity requires `--project ID`.

Task/Run IDs accept unique hexadecimal prefixes across that entity type in the service home.
Use `--project ID` to restrict lookup. More than one match is an error with candidates, not a best guess.
No command silently selects the most recent Task for you. Full IDs still work.
`status --all` lists the global Project/Task index. `status --task ID` gives the actual checkpoint;
`status --run ID` gives execution information. Board previews are intentionally shorter.

### Put away a Project and return later

Available in **0.2.0-alpha.3**. Use matching CLI and service versions; upgrading the package does not
replace an already running service. Back up the closed service home before starting the upgraded service.

```sh
threshold project archive PROJECT_ID
threshold status --all --include-archived
threshold project restore PROJECT_ID
```

Both commands accept a unique short ID, or `--project ID`. Archiving hides the Project and its Tasks
from the default global index and selection menus. It keeps the repository, files, Task assessments,
Runs, checkpoints, messages and decisions. Archived Runs still count toward the home's historical start total.
This is reversible organization, not deletion or a read-only lock on history.

Archive refuses a Project with a starting/running Run or an unresolved `unknown` Run. Stop active work
normally; for an old unknown Run, inspect it and use the existing workspace recovery procedure only
after confirming the old worker is gone. Archive does not perform that recovery for you.

An archived Project cannot create new Tasks or Runs. Restore it to continue work with the same IDs.
Repeating archive/restore is harmless. Registering the same folder again returns the existing archived
Project; it does not create a duplicate or silently restore it.

`status --all` lists active Projects. `status --include-archived` (with or without `--all`) lists all
Projects and their Tasks. Explicit `--project`, `--task`, `--run` queries and Message reads still reach
archived history. Running `status`/`board` inside an archived repository also shows its history with a
restore hint, rather than claiming the repository is unregistered.

The service applies SQLite migration **v7** on startup: one nullable `projects.archived_at` field;
existing Projects start active. Project JSON gains `archived_at` (null or a server timestamp).
Local clients can POST `{}` to `/projects/ID/archive` or `/projects/ID/restore`, and GET
`/status?includeArchived=true`. These are ordinary trusted-local client operations, not Human Decisions.
Before upgrading a real home, stop its service and back up the closed data directory. Older services
will refuse a v7 database; downgrading requires that pre-upgrade backup, not deleting history.

### Git repositories without commits

Since **0.2.0-alpha.3**, a newly initialized repository is valid observed project state. Task detail shows **No commits yet** together
with the actual branch and file changes. JSON uses `currentGit.head: null`; checkpoints can record that
same observation. No initial commit is manufactured. Unreadable repositories and other Git failures
remain explicit observation errors. A checkpoint's Git snapshot remains historical, not a fresh read.

## Messages and task assessment

```sh
threshold message send --task ID --body "Please independently check path handling."
threshold message send --task ID --body-file review.md
threshold message read --task ID --after 0 --limit 10
threshold task update --task ID --status done --note "Reviewed the delivery and ran its tests."
threshold task update --task ID --status in_progress --note "A remaining issue needs work."
```

Message reads do not consume messages or mark them globally read; use the returned next cursor for more.
Messages belong to the destination Task inbox. A plain Task note is available on the next read.
Checkpoint describes the work's stopping point; Message carries a particular request/finding/reply.
Task status is an attributed work assessment, not proof of correctness or Human approval.

### Peer findings across Tasks

A Run can address another Task in the same Project using the existing `send_message` tool:

```js
send_message({
  taskId: "FULL_TARGET_TASK_ID_FROM_PROJECT_BOARD",
  body: "I think the delivery needs changes: the path-handling test fails. See tests/path.test.mjs. Please recheck."
})
```

Omit `taskId` to keep the message in the Run's own Task inbox. Use `read_project_board`
to find the target's full ID. The destination inbox stores the message once; it is not copied
to the sender's inbox or broadcast to all Tasks. The service records the actual sending Run,
and the message remains available after that Run ends or the service restarts.

The target's next Run can discover the inbox through `read_task`, then page through it with
`read_messages`. Other same-Project Runs can read it through `read_project_board({taskId, after})`.
Every collaborator in the Project can inspect the inbox. The sender may also address one existing Run.

A peer finding is ordinary message text, not a separate assessment type, approval or status
transition. Evidence references are not automatically verified. Corrections append new messages;
contradictory claims remain in history. The target Task's status stays unchanged until a Run bound
to that Task, or the local CLI client, explicitly updates it. Cross-Task claims do not grant
cross-Task status-write authority, and this mechanism does not guarantee status convergence.

The CLI's existing `message send --task ID` addresses the selected Task as a local client.
Run-originated writes use the authenticated Run identity; callers cannot choose another sender.
If a write response is lost, inspect the destination inbox before retrying: another send appends
another message.

### Wake an idle Run with a peer's evidence

Start the receiver with `threshold run --attach --wake-on-peer`, or select **Wake when addressed by a peer Run** on the TUI New Run form. The launch API accepts `interactive: true, wakeOnPeer: true`. This option defaults off. Detaching the terminal leaves the receiver available while its worker is alive.

From a second Run, call the existing tool with the receiver's full Run ID:

```js
send_message({ targetRunId: "FULL_RECEIVER_RUN_ID", body: "I reproduced the failure with node --test. The zero case returned 3. Please check in your worktree." })
```

The service derives the destination Task from the receiver and the sender from its credential. Both Runs must belong to the same Project. An explicit `taskId` must match the receiver's Task. A targeted reply may include `replyToMessageId` referencing a message in that Project.

Busy recipients finish their current work. After Pi settles, an opted-in receiver takes up to four pending messages in ID order in one prompt. It can verify the claims, act, defer or end the turn. By default the Run has three automatic wakes until the next accepted local client input. Set a positive integer with `--peer-wake-limit N` alongside `--attach --wake-on-peer` or set `peerWakeLimit` on the launch request. `/fresh` reviews the limit and starts a new count. Surplus messages stay in the inbox. Stop ends the worker. An ended, unknown, background or opted-out Run keeps its addressed messages as inbox records.

Read the destination Task's messages to inspect `from_run_id`, `target_run_id`, `reply_to_message_id` and `delivery_state`. A targeted message starts as `pending`. The service durably marks an attempt `unconfirmed` before sending and marks it `accepted` when Pi acknowledges the prompt. To establish what the receiver actually did, inspect its public activity, checkpoint and workspace. If the connection fails during dispatch, inspect before sending another message. Restart preserves the delivery record and never automatically replays the attempt or assigns it to a replacement Run. Schema v10 adds these delivery records alongside existing inbox messages.

### Follow a busy Project

After an upgrade, compare `threshold --version` with `threshold service status`. The latter reports the running build when available. A daemon can keep the old code in memory while new workers load a newer extension from disk. A tool error with `AGENT_ROUTE_UNAVAILABLE` means the service lacks that route. Wake policy may still be enabled. A compact read that returns `COMPACT_BOARD_UNAVAILABLE` withheld an incompatible response. Keep the last valid cursor, inspect one Task by `taskId` if necessary and ask the operator to check the service before retrying.

```sh
threshold board --project PROJECT_ID --compact --json
threshold board --project PROJECT_ID --task-ids TASK_ID_A,TASK_ID_B --json
threshold board --project PROJECT_ID --task-ids TASK_ID_A,TASK_ID_B --since CURSOR --json
threshold status --run RUN_ID
threshold checkpoints --task TASK_ID --limit 5
threshold checkpoints --task TASK_ID --before CHECKPOINT_ID
threshold checkpoints --task TASK_ID --id CHECKPOINT_ID
```

The default Board still provides previews. Compact rows contain identifiers, title, assessment, revision, plan state, latest checkpoint ID, inbox counts and Run summaries. Supply up to 200 full Task IDs in the current Project. The agent tool accepts `read_project_board({ view: "compact", taskIds: [id] })`. Use `taskId` alone for full Task detail.

Keep the returned `cursor` with the exact Project and filter. On the next read pass it as `since`. When `delta` is true, replace only the returned Task rows. A different selection or service restart returns a snapshot with `reset: true`. Replace the selection's cached rows on any snapshot. Check both each returned Task's `unsettledRuns` and the new `otherUnsettledRuns` array on every read. Together they are the entire current occupancy for this Project, even for an empty delta. The service checks occupancy again at launch. Resources are home-wide. The cursor reports Task changes, so inspect a Run directly for live phase, context and delivery changes.

Checkpoint pages contain up to 20 previews, newest first. Follow `nextBefore` until null. Pass a full checkpoint ID with `--id` for the saved summary and historical Git observation. `read_checkpoints({ taskId, before, limit })` and `read_checkpoints({ taskId, id })` provide the same reads within the Project. Omitting taskId selects the current Task. Existing Task reads still return the latest checkpoint.

### Distinguish a finding from a worker exit

In `read_task`, `currentRun.execution.wakeOnPeer` is the configured policy. `currentRun.peerWake` describes eligibility at observation time. An active Run can report `wakeOnPeer: true` and `eligible: false` while working. A disabled policy reports zero remaining wakes and `blockedReason: "disabled"`. Missing data from an older service means unknown.

On a successful `send_message`, `messageStored` confirms the inbox write. For a directed message, `recipientStatus` and `recipientWake` describe the recipient at send time. A null wake snapshot means there was no directed recipient or the service supplied no observation. An accepted prompt can be handled without a model turn. A child can send a finding while still holding its worktree. The [optional scheduler](https://github.com/Key-of-door/Threshold-capability#coordinating-long-work) can inspect `workspaceHeldByRun`. False only releases that Run's claim. Check the current Board for other occupants.

An interactive scheduler with peer wakes enabled can request `notifyOnEnd: true` on a background `start_run` call. The service binds that notification to the initiating Run. A `run_ended` record becomes eligible after the child's end record commits and its workspace reservation clears. A later worker may already have reserved that workspace. Check the child's exit code, error and actual outputs. Startup failures and interrupted workers also warrant review. An unknown exit never generates an end notice.

A batch takes up to four records, addressed messages first and then pending exits. Each batch uses one automatic wake. End notices leave the Task inbox and approval records unchanged. The service never redirects a notice to a replacement Run. If the recipient ends first, the child is still inspectable. Continue using direct inspection for older service versions.

Use `threshold status --run ID --json`, `inspect_run` or `read_run_signals({})` (self) to see `peerWake` and `executionEvidence`.

- `eligible` means an idle Run could accept an automatic prompt. `blockedReason`, `remainingWakes`, pending and unconfirmed counts distinguish a busy Run, a depleted budget and a failed acknowledgement. A null remaining count means the runtime is unavailable. Inspect before sending a new input.
- The child's `endDelivery` follows the same pending, unconfirmed and accepted states as peer delivery. Acceptance records Pi's acknowledgement. The parent still needs to verify the work.
- Counts and latest IDs refer to the Run's own checkpoints and outgoing messages. Schema v14 saves a small summary at finalization, including observed start/end HEADs, model errors, last turn signal, tool-call count and Pi's latest available context estimate. Older or interrupted records may lack a summary. HEAD movement cannot establish authorship. Context tokens may be unknown after compaction. No transcript or compaction text is saved by this feature.

## Optional capabilities and worktrees

```sh
threshold run --task ID --provider PROVIDER --model MODEL --skill ./skills/reviewer --extension ./extensions/tool.ts
threshold run --task ID --provider PROVIDER --model MODEL --workspace PATH_TO_EXISTING_WORKTREE
```

Repeat skill/extension/mcp flags to compose capabilities; the next Run defaults to empty. A skill path can
name a SKILL.md or its directory. Extensions name entry files. Relative paths resolve from the CLI cwd.
Installed does not mean active. Entry path/SHA is selection metadata, not a full dependency snapshot.

The guided CLI and TUI New Run form also accept absolute MCP JSON file paths. Only selected files are
loaded; no global or project `mcp.json` is merged. See [MCP capabilities](mcp.md) for the format,
PyCharm setup, runtime observations and authentication limits.

### Revise a Task or replace an interactive Run

In **Run → Command**, enter `/task` to open the shared Task instructions. Edit the acceptance criteria and save with Ctrl+S. In an attached CLI, enter `/task` to read the current version, then `/task set TEXT` to replace it. A stale edit reports a conflict. Reopen `/task` to read the latest version before merging your changes.

Each Task starts at v1. A changed save records the previous and new instructions, operator and timestamp. Board shows the revised preview. `threshold status --task ID` shows the full current text. Use `threshold task history --task ID` for before/after records, with `--after REVISION` for later pages.

Saving leaves busy and idle workers in their current phase. Pi takes a snapshot of the Task instructions when it starts a prompt. The current tool loop keeps that snapshot for `read_task`. The next client turn or addressed peer wake receives the new version. Task status, checkpoints, messages and Human Decisions remain separate.

Enter `/fresh` to review the proposed replacement. Confirm with **Stop and start fresh Run** in the TUI or `/fresh confirm` in the attached CLI. Threshold waits for the operator to confirm while the source Run is idle. It validates the model, worktree and selected files before stopping that worker and starting the replacement. If a selected file has changed on disk, review the selection before retrying. If the old exit is abnormal, inspect its status and workspace before starting another Run.

The replacement opens on the same Task and worktree, including uncommitted files. It uses the previous Run's provider, model, requested settings, peer-wake policy and confirmed Skill, MCP and Extension selections. Its initial objective comes from the current Task. The old Run-specific objective, Pi session, transcript and wake counter stay with the previous Run. Both Run IDs are shown, and the new record links to its predecessor.

### Choose a Task plan

In an idle interactive Run, enter `/plan` in the attached CLI or **Run → Command** in the TUI. On a Task without a plan or pending options, this asks that Run to propose two to four approaches with concrete steps. The Run publishes the options to the Task. Its reply appears in the usual activity view.

Open `/plan` again to review the options. In the TUI, enter an optional operator note and choose a letter. In the attached CLI, for example, `/plan choose B Preserve the public API` selects option B with that constraint. After the proposing Run has exited, review the options from **Task → Overview** or use:

```sh
threshold task plan --task TASK_ID
threshold task plan --task TASK_ID --proposal PROPOSAL_ID --choice B --note "Preserve the public API"
```

The Board shows the selected plan and its review status. Open the Task to see all steps and the operator note. An existing Run sees the selection at its next prompt or peer wake, and a `/fresh` Run sees it on its first turn. Selecting a plan records working intent. It does not wake workers, launch steps or grant a controlled-operation decision.

A changed `/task` save marks the selected plan **Needs review**, preserves its steps and note, and retires pending options tied to the old instructions. Saving identical instructions keeps the current state. Use `/plan propose` to request new options. The prior plan stays visible until the operator selects its replacement.

### Continue the current Task with /goal

When an interactive Run shows **waiting for input**, enter `/goal` in the attached CLI or in **Run → Command** in the TUI. The same Pi session and worktree stay open. Each turn uses the current Task instructions and selected plan. To change the acceptance criteria, use `/task`.

At the end of each goal turn, the Run reports its assessment. A concrete next step schedules one more turn after Pi settles. Satisfied criteria, a blocker, a request for approval, risk, an execution limit, or a missing assessment pause continuation. A report of completion leaves the Task's recorded status to the existing Task assessment action. Marking the Task done pauses goal mode on its live Runs. Controlled operations still require their own decision.

If the acceptance criteria changed during a turn that reports completion, the Run pauses for review and identifies the revision it evaluated.

An opted-in Run can wait for a peer's addressed evidence. Waiting consumes no model calls. On delivery the same Run reads the latest Task revision and evaluates the claim. If peer wake is disabled or its wake allowance is exhausted, the Run pauses and shows the reason.

| Command | Effect |
| --- | --- |
| `/goal status` | Show the mode, turns started since the last activation, and the latest reason or next step. |
| `/pause` | Cancel future goal turns and let any current turn finish. Ordinary Run input also pauses continuation and follows the usual delivery rules. |
| `/goal` | Start again once idle. The Run's model settings still apply. Interactive goal mode has no fixed turn count or time limit. |
| `/stop` | Stop the worker using the usual Run stop operation. |

Closing the client leaves the service and worker running. A paused goal stays paused if a peer later wakes the Run for ordinary collaboration. A `/fresh` Run starts with goal mode off. After a service restart, the last reason and count can be inspected in Run status. An unknown worker still requires the usual recovery procedure.

### Change skills and MCP during an interactive Run

Wait for **waiting for input**. In TUI v0.2 Chat, type a command and press Enter. You can also use **Command**. In the attached CLI, type the same command at the prompt. The path after the kind is taken as one argument, including spaces.

```text
/cap attach skill E:\my project\skills\review\SKILL.md
/cap attach mcp E:\my project\pycharm.json
/cap detach skill E:\my project\skills\review\SKILL.md
/cap detach mcp E:\my project\pycharm.json
```

The TUI offers **Attach skill**, **Attach mcp** and per-file detach actions under **Run → Inspect**. From another terminal use `threshold capability attach --run ID --skill ABSOLUTE_PATH` or `threshold capability detach --run ID --mcp ABSOLUTE_PATH`. Each accepts one file, using either flag. A Skill directory containing `SKILL.md` also works.

- The selection changes inside the same Pi worker and session. The operation itself makes zero model calls. Send your next input normally. A busy worker returns a conflict; submit the change when it settles. Background Runs and executable Extension entries retain their startup selection.
- A newly attached Skill contributes its guidance on the next turn. `/skill:name` can explicitly invoke an active Skill. After detach, earlier text and tool results remain in the conversation; the next turn identifies the current selection and treats prior detached guidance as history. Detaching before the next turn also cancels the pending guidance.
- MCP uses the server's configured direct, codemode or deferred exposure. Detaching withdraws its tools and closes the Run's transport. Other selected servers keep their connections. A remote HTTP server or an external IDE retains its own lifecycle. To adopt edits to a selected file, detach and attach it again.
- Inspect the Run with `threshold status --run ID` or its full JSON with `--json`. The history records confirmed changes, failed attempts, and attempts whose result could not be confirmed. An unconfirmed control operation pauses further inputs; inspect before stopping that worker. Historical selection survives service restart. An explicit `/fresh` offers the confirmed selection for the replacement.

Use ordinary `git worktree` for parallel edits. The service checks same-repository roots and managed
workspace occupancy. This is not OS isolation. The service owns workers; one scheduler Run ending does
not stop peers, while service stop does. Third-party extensions execute code with the worker's access.

Pi's automatic project AGENTS/CLAUDE, skill and extension discovery is disabled for managed Runs.
Put relevant project requirements in the Task and explicitly select desired capabilities. Do not assume
a repository's instruction file has automatically been loaded.

## Upgrading

Finish the current work or intentionally stop it with `threshold service stop` (this stops managed
workers), then back up the closed service home. Run `npm install -g threshold-lite@alpha`, check
`threshold --version`, and use `threshold service start`. Keep the same `--home` and, if used,
`--agent-dir`. Alpha.13 retains schema 14 from alpha.12. Use the pre-upgrade backup to return
to an older schema. [Upgrade instructions](release-alpha13.md#upgrade)

If you temporarily defined a PowerShell `function threshold` to run a source checkout, it still takes
precedence over the installed npm command. Open a fresh terminal, or remove only that function with
`Remove-Item Function:\threshold`, then check `Get-Command threshold` and `threshold --version`.

## Technical errors and stopping

- No service address: check the printed home; use `service start` (background) or `serve` (foreground) with the same `--home` if used before.
- Cannot connect: run `threshold service status`; for a foreground service, inspect its terminal. A failed write response does not prove the action was absent;
  inspect status/messages before repeating it.
- Runtime startup: check installed Pi and the selected agent directory. Capability errors point to selection/loading.
- Model turn failure: known missing-key, HTTP 401, HTTP 429 and connection failures get specific hints.
  Other errors retain an explicit unknown cause. Credential presence does not prove remote authentication,
  quota or model compatibility. Threshold does not store raw provider errors.
- Port in use (`EADDRINUSE`): another process is listening. Identify it before stopping anything.
  If it is the intended service, use its original home and normal stop path. A different independent
  service can use a different `--home` and `service start --port NUMBER` (`0` chooses a free port).
  Do not change ports to start a second service against a home whose old process is still alive.
- `threshold status --all` and Board show unsettled Runs and historical starts across every Project in the home.
  Each created Run counts once, including workers that later failed. Rejected launch requests create no Run.
  These counts have no quota. The service accepts and ignores `--max-parallel-runs` and `--max-runs` in older startup scripts.
  In JSON, the historical count is `runCounts.started` in `status --all` and `resources.started` on Board.
  The former Board limit fields (`maxParallelRuns`, `maxRuns`, `remainingStarts`) are `null`.
- Stale lock / unknown exit: `threshold service status` shows recorded PIDs and exact marker paths.
  Windows can reuse a PID after a crash or reboot. When the service cannot be reached, the CLI
  checks the Windows process creation time against the lock and marker timestamps. A confirmed
  reuse appears as `stale` with `pidReused: true`. Leave the new owner of that PID running.
  If process identity remains uncertain, inspection reports `unconfirmed` and the CLI refuses
  to request shutdown. An absent or reused PID does not establish that descendants exited.
  Inspect the old service, workers and workspace before intervention. Remove stale
  `server.lock` / `server.json` only after checking the old service and workers are gone. Never remove
  `project.sqlite`, its WAL/SHM files, `human.key`, or project history as a startup fix. Removing markers does not recover a Run
  or establish external effects. After restarting, use the explicit recovery path below for stale occupancy.

If service status says stopped but startup reports an occupied port, the old service may still be alive
with missing locator files. This was observed during local onboarding. Status only describes what can
be discovered from the selected home; it is not a system-wide process inventory. On Windows, inspect
the listener without changing it:

```powershell
Get-NetTCPConnection -State Listen -LocalPort 8765 | Select-Object LocalAddress, LocalPort, OwningProcess
```

Use the returned PID to inspect the process and its command line. Do not delete markers repeatedly,
kill every Node process, or infer that a missing address means all workers are gone. Recover the intended
instance only after matching the process to its home; there is no automatic orphan-service adoption.

`run stop ID` stops one worker. `service stop` requests shutdown of this service and all managed workers.
Stopping an interactive Run observed idle, without pending or queued input, is a neutral end if Pi exits cleanly.
Stopping working/starting Runs remains an interruption. Prior model errors and abnormal process exits stay errors.
An exit observation is not proof of arbitrary child-process cleanup or absent external effects.
Interrupted/failed Runs keep their error; a successful stop request doesn't turn the Task into done.

### Recover an unknown Run's workspace

After a service restart, previously starting/running Runs become `unknown`. They still occupy their
worktree because the new service cannot establish the old worker's exit. `run stop`
cannot stop an unowned process. First independently check that the old worker is gone and inspect the
workspace and any relevant external effects. Only when you have confirmed the workspace is reusable:

```sh
threshold status --run ID
threshold run recover ID --confirm-reusable --note "Checked old worker is gone and workspace is reusable"
```

Recovery accepts a unique short prefix and prints the resolved full ID (JSON returns it in the Run).
Use `--project ID` to scope an ambiguous lookup. `threshold status --all` lists unresolved Runs across Projects;
Run detail provides a recovery command. Both the confirmation flag and a nonempty note are required. This records `workspace_recovery` with `source: client`, a server
timestamp and your note, and releases only that old Run's occupancy. Its `status` remains `unknown`;
session ID, error, exit code and end time are unchanged. It does not establish absent external effects,
restore the old conversation or change the Task status or historical start count. Repeating the
command returns the first recovery record unchanged, even if a new worker now occupies the worktree.
Start a fresh Run normally after recovery. Active/ended Runs cannot use this path.

This is a trusted local client confirmation, not authenticated Human identity or an automatic process
check. It is not exposed as an Agent tool. Clients can POST `/runs/FULL_RUN_ID/recover` with
`{"confirmReusable":true,"note":"..."}`. SQLite schema v6 adds a nullable recovery marker to existing
Run rows on service startup; it does not infer confirmations for historical Runs.

For a simple backup, stop the service normally and copy its data directory while it is closed. Keep your
Git repository/backups separately. Live SQLite backup, automatic crash recovery and moving registered
repository paths are not provided by this preview.

## Local Risk STOP example

`fake_deploy` only records a simulated deployment to staging/preview in local SQLite. It checks a Human
Decision for the exact Task/target in the same execution path. Missing decision gives ASK; deny gives NO.
It does not block editing, tests or messages. `threshold decision --help` describes the Human CLI.
Agent messages cannot grant that decision; CLI client source alone is not authenticated Human identity.
The same OS user's shell can read Human credentials: this is not a sandbox or multi-user authentication system.
