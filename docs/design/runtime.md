# Why the Task outlives the Run

A Project registers a local Git repository. A Task can take several attempts, require an independent review, or sit idle between sessions. It owns the instructions, work assessment, inbox and checkpoints that the next worker needs. Each Run belongs to one Task and starts a fresh Pi session.

| Where to look | What it tells you |
| --- | --- |
| Task in the service database | The work requested, its current assessment, who reported a finding and what a worker saved for handoff |
| Git worktree | The files, changes and commit the next worker can inspect or test |
| Run record | The worker’s identity, selected capabilities, recorded settings and observed exit |
| Live activity | Recent public replies, tool summaries and input while the service has the worker’s activity window |

## Independent work and review

Two Runs can work on the same Task using separate worktrees. For example, a reviewer can reproduce a failure on the original commit while the implementer tries a fix. The service reserves each managed worktree for one unsettled worker. An idle interactive Run keeps its worktree. An unknown exit holds it until the operator checks the old process and confirms recovery.

A checkpoint is a worker’s account of progress with a Git observation at that time. A later Run can inspect the current files and rerun the test. Finishing a Run records its exit. Changing the Task assessment takes a separate update.

## Reading changes at Project scale

The full Board remains available. Compact reads query indexed summaries directly. The service's SQLite connection uses transaction-local updates to a temporary generation counter and keeps one value per touched Task. An opaque cursor scopes that counter to the running service, Project and task selection. A restart invalidates it. A compact response always carries the current Project occupancy, including unresolved workspaces outside the selection.

A final Run observation and any requested exit delivery are committed with the Run's end state. The sender cannot redirect an exit notice. The service records attempted delivery before prompting Pi, leaving an uncertain attempt visible across restart. Live context estimates remain optional. The stored end summary and historical checkpoints are observations, with no implied outcome or permission.

## What starts the next turn

A Run can leave a finding in a Task inbox or address it to a specific Run in the same Project. The service records the sender and recipient. An interactive Run started with `--wake-on-peer` can receive addressed evidence when idle. Pi accepting delivery and the receiver verifying the claim are separate observations. An ended Run leaves the message for later inspection. [Peer delivery](../user-guide.md#wake-an-idle-run-with-a-peers-evidence)

## Who selects capabilities and grants approval

The operator chooses optional Skill, Extension and MCP paths for each new Run. An idle interactive worker can apply Skill or MCP changes in the same session. Detaching a Skill updates the current selection while earlier text stays in context. Detaching an MCP configuration closes its transports and removes its tools. Executable Extensions load at startup. [Live capability controls](../user-guide.md#change-skills-and-mcp-during-an-interactive-run)

Agents act with the local worker’s OS permissions. In the built-in simulated deployment example, the service checks an explicit decision for the exact Task and target. A message, checkpoint or successful process exit cannot supply that decision. [Local approval example](../user-guide.md#local-risk-stop-example)
