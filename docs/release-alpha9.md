# 0.2.0-alpha.9 — Pi 1.7.0 and accurate MCP tool counts

Some MCP servers reply to a numeric request ID such as `1` with the string
`"1"`. Pi 1.7.0 accepts the reply. Threshold now matches it to the original
discovery request, so Run inspection shows how many tools the server returned.
Previously, a worker could call a tool successfully while inspection showed zero
tools discovered.

Both `@earendil-works/pi-coding-agent` and `@earendil-works/pi-tui` move
from 1.1.0 to 1.7.0. For teams comparing tool use across Runs, record the Pi
version alongside the model and MCP configuration. Upstream changes include
tool search ranking and support for Chinese search terms.
See the [Pi changelog](https://github.com/earendil-works/pi/blob/v1.7.0/packages/coding-agent/CHANGELOG.md).

## Validation

On Windows x64 with Node 24.21.0, all 95 source tests and the repository hygiene
check passed. The end-to-end regression test starts a real Pi worker, calls both
a stdio server and an HTTP server, and checks the reported tool count. The stdio
server preserves numeric IDs and the HTTP server returns string IDs.

A clean installation of the packed release passed RPC startup, MCP discovery and
shutdown checks. The TUI rendered 15 scenes at each of 180×50, 120×32, 80×24 and
40×20. Validation used local model and MCP fixtures. Earlier Linux and WSL2
results are listed in the [README](../README.md#install).

## Upgrade

Finish active Runs before stopping the service. For a default installation, run
the following commands and confirm that the CLI reports `0.2.0-alpha.9`.

```sh
threshold service stop
npm install -g threshold-lite@0.2.0-alpha.9
threshold --version
threshold service start
```

If a launcher manages your service, restart it through that launcher. For a
custom setup, reuse your usual service home, agent directory and Run limits.
