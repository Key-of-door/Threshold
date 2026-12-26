# 0.2.0-alpha.12 — Follow long-running projects

A reviewer can send a finding while tests are still running. An interactive scheduler can now ask for a second signal when that worker exits, then review the final checkpoint before reusing the worktree.

## Follow the work that changed

```sh
threshold board --compact
threshold board --project PROJECT_ID --task-ids TASK_ID_A,TASK_ID_B --json
threshold board --project PROJECT_ID --task-ids TASK_ID_A,TASK_ID_B --since CURSOR --json
threshold status --run RUN_ID
threshold checkpoints --task TASK_ID --limit 5
threshold checkpoints --task TASK_ID --id CHECKPOINT_ID
```

The default Board keeps its previews. Compact reads can select Tasks and return only rows changed since a cursor. Every response accounts for all occupied worktrees in the Project, including unknown exits that still hold a reservation. A service restart or different selection returns a fresh snapshot. [Board and history guide](user-guide.md#follow-a-busy-project)

In the TUI, choose **Task → Checkpoint → Checkpoint history** to open earlier summaries with their saved Git observations. **Run → Inspect** shows recorded outputs, model errors, start and end Git HEADs, and available Pi context and compaction estimates. The service retains a small execution summary at Run finalization. A checkpoint, a changed HEAD or a zero exit code alone cannot establish that the Task passed review.

## Coordinate workers

Start the receiving Run with `threshold run --attach --wake-on-peer`. The allowance defaults to three automatic wakes between accepted client inputs. Set a positive `--peer-wake-limit N` or enter a limit in the TUI. Inspect the remaining allowance, blocked reason and pending or unconfirmed deliveries with `threshold status --run RUN_ID`. Agents can read their own signals with `read_run_signals`.

The [optional scheduler and background process tools](https://github.com/Key-of-door/Threshold-capability#coordinating-long-work) live in Threshold-capability. Select their extension paths explicitly on the Runs that need them.

- A scheduler can pass `notifyOnEnd: true` to `start_run`. The service records the child's end and releases its reservation before notifying its starter. Messages and exit notifications share the same idle wake allowance. An unknown exit produces no notification. An ended starter's notices stay with that Run.
- A worker can start a build, continue other work and wait for exit in one tool call. The extension bounds retained output and can request termination of direct children. Check for surviving descendants after interruption. Existing Run deadlines still apply.

[Delivery states and execution evidence](user-guide.md#distinguish-a-finding-from-a-worker-exit)

## Upgrade

Check `threshold status --all` first. Finish active work before stopping the service. Back up the closed service home before installing the new version.

```sh
threshold service stop
# Back up the closed service home here.
npm install -g threshold-lite@0.2.0-alpha.12
threshold --version
threshold service start
threshold status --all
```

Keep the same service home and Pi configuration. The first start migrates schema 13 to 14, adding Run summaries, exit delivery state and query indexes. Existing checkpoints remain readable. Historical Runs have no invented end summaries. To roll back, restore the pre-upgrade backup and use the previous release.

## Validation

Windows x64, Node 24.21.0 and Pi 1.7.0. The core suite covers migration, interrupted delivery, worktree recovery, Board cursors and checkpoint history. A separate integration test drives real Pi workers with a deterministic local provider through a compact Board read, child launch, command completion, exit wake and checkpoint review.

The [synthetic Board test](https://github.com/Key-of-door/Threshold/blob/v0.2.0-alpha.12/tests/board-signals.test.mjs) uses 89 Tasks, 516 Runs, 1,075 checkpoints and 850 messages. Serialized store responses measured 341,059 bytes for the full Board, 51,702 for compact, 3,631 for five selected Tasks and 771 for an unchanged delta. Both occupied worktrees remained visible. These are fixture payload sizes. Actual sizes depend on record contents and active workspaces.
