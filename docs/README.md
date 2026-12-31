# Threshold documentation

| I want to… | Start here |
| --- | --- |
| Run my first Task | [Quick start](../README.md#quick-start) |
| Configure a provider, continue a Task or recover a worktree | [User guide](user-guide.md) |
| Navigate the Board or interact with a worker | [TUI guide](tui.md) |
| Give a Run access to an MCP server, including PyCharm | [MCP setup](mcp.md) |
| Understand what survives a Run and who can act | [Runtime design](design/runtime.md) |
| Follow a busy Project or review checkpoint history | [Compact Board and checkpoints](user-guide.md#follow-a-busy-project) |
| Find out why a scheduler is waiting | [Wake signals and worker exits](user-guide.md#distinguish-a-finding-from-a-worker-exit) |
| Upgrade an existing installation | [Alpha.13 release notes](release-alpha13.md) |
| Choose a Node version on Windows | [Runtime validation](runtime-validation.md) |

Earlier releases and their documentation are available in the [Git tags](https://github.com/Key-of-door/Threshold/tags).

## Contributing

From a source checkout with Node and Git installed, run:

```sh
npm ci
npm test
npm run check:hygiene
```

The hygiene check scans Git-tracked files for personal paths and broken relative Markdown links. Stage new documentation and assets before running it.

For bugs or usability feedback, include the Threshold version, OS, steps and observed result. Remove credentials and private project data. English and 中文 are welcome. [Report an issue](https://github.com/Key-of-door/Threshold/issues/new/choose)

For capability examples, experiments and questions, visit the [capability cookbook](https://github.com/Key-of-door/Threshold-capability) or [discussions](https://github.com/Key-of-door/Threshold-capability/discussions).
