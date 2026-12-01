# 0.2.0-alpha.11 — Interactive Task and Run commands

You can now change what a Task needs, choose a plan, and decide how its interactive Run proceeds. Enter these commands in the attached CLI or choose **Run → Command** in the TUI.

| Command | What happens |
| --- | --- |
| `/task` | Review or revise the Task’s shared instructions and acceptance criteria. A busy Run finishes its turn with the revision it started with. Its next turn sees the update. `threshold task history --task ID` shows the edits. |
| `/plan` | An idle Run can propose alternatives. Review them, choose one and optionally add a constraint. Other Runs see the chosen plan on their next turn. Revising the Task marks the current plan **Needs review**. |
| `/fresh` | Preview and confirm a replacement for an idle interactive Run. The new Pi session opens on the same Task and worktree with the selected model and capabilities. Uncommitted files stay in place. The new Run links back to the old one. |
| `/goal` | Let this Run keep working across turns. It reports a concrete next step to continue, and can wait for addressed peer evidence when peer wake is enabled. `/goal status` shows the reason and turn count. |

Use `/pause` to let the current turn finish, send ordinary input to take over, or use `/stop` to end the worker. Goal mode pauses when the Run reports completion, needs approval, encounters a blocker or reaches a limit. Task completion and controlled-operation approval retain their existing explicit actions. A fresh Run starts with goal mode off. [Interactive command guide](user-guide.md#revise-a-task-or-replace-an-interactive-run)

## Upgrade

Check for active Runs with `threshold status --all`. When their work is finished, stop the service and back up its closed home if you need to return to alpha.10.

```sh
threshold service stop
npm install -g threshold-lite@0.2.0-alpha.11
threshold --version
threshold service start
```

Keep your usual service home and Pi configuration. The first start migrates schema 11 to 13, adding Task revisions, links between replacement Runs and their predecessors, and Task plans. Existing Tasks begin at revision 1 with their saved instructions. To roll back, restore the pre-upgrade backup with the previous release.

## Validation

On Windows x64 with Node 24.21.0 and Pi 1.7.0, 111 source tests passed. Two integration tests also ran against a fresh installation of the release tarball, using real Pi workers and a deterministic local model fixture:

- One Run kept its in-flight Task revision while the operator edited the criteria. A peer and a fresh replacement received the selected plan. A later edit marked that plan for review.
- One goal-enabled Run continued, waited for a reviewer, then woke in the same session and worktree. Its next turn saw the reviewer’s addressed message and the revised criteria. The operator could inspect its final assessment separately from the Task status.
