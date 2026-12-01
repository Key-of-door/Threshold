# Choosing Node on Windows

Use Node 24 LTS **24.20.0 or newer** and Git for Windows Bash. Threshold alpha.11 was validated on Windows x64 with Node **24.21.0** and Pi **1.7.0**. After updating Node, restart the Threshold service so new Pi workers use the updated executable.

Earlier Windows tests reproduced a native `UV_HANDLE_CLOSING` assertion during Pi shutdown after a completed tool call. The same immediate-response fixture failed on Node 24.18.0 and 24.19.0 (three attempts each), then exited cleanly on 24.20.0 (three attempts) and 24.21.0 (ten). Node 24.20 contains the upstream teardown fix. [Node change](https://github.com/nodejs/node/pull/61999/files) · [Node 24.20 release](https://nodejs.org/en/blog/release/v24.20.0)

To exercise this path from a source checkout after `npm ci`:

```sh
node --version
node --test tests/peer-message-pi.test.mjs
```

The test uses real Pi workers and a local model fixture. If a worker exits unexpectedly during real work, inspect the Run record, Task state and worktree before retrying a write. [Recovery guide](user-guide.md#recover-an-unknown-runs-workspace)
