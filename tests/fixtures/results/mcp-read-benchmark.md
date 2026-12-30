# VPS Pilot MCP read benchmark

Measured 30 December 2026 on local Linux x86-64 with Codex CLI 0.174.0,
the installed VPS Pilot MCP companion 0.1.0, and the app backend from
`cf5cc06`. Codex used isolated app-server stdio, the private bridge, and a
disposable loopback SSH server with fixed measurements. Pairing and discovery
completed before timing. Latency is client-observed wall time for the entire
scenario, including both calls in the alias path. Each row summarizes 12 runs.

| Scenario | Median | Maximum | Tool calls | SSH execs | Argument bytes | Structured bytes | Result bytes |
|---|---:|---:|---:|---:|---:|---:|---:|
| Known ID, cached | 0.94 ms | 1.77 ms | 1 | 0 | 32 | 206 | 514 |
| Known ID, forced fresh | 36.92 ms | 38.14 ms | 1 | 1 | 46 | 205 | 512 |
| Alias, cached | 2.24 ms | 2.68 ms | 2 | 0 | 51 | 309 | 812 |
| Denied ID | 0.80 ms | 0.96 ms | 1 | 0 | 25 | 0 | 128 |
| Known ID, cold without monitor | 41.13 ms | 42.01 ms | 1 | 1 | 32 | 205 | 512 |

All successful reads matched the fixture (7,000 of 10,000 root bytes available
and 4,096 of 8,192 memory bytes available). All denied IDs returned
`TARGET_UNAVAILABLE`. The SSH fixture asserted 12 fixed one-shot commands per
run. The warm run seeded exactly one monitor sample. The cold run had no sampler.
JSON sizes are compact UTF-8 payload bytes, excluding JSON-RPC framing.
Result bytes include both structured content and the compatibility text.
The two-tool catalog was 3,223 bytes, counted once and excluded from the table.

Model input, cached input, and output tokens are unobserved. This experiment
made no model call. Payload sizes are measured separately from model usage.
Loopback results are a local baseline and exclude real VPS network latency.

Raw samples are in [warm, forced fresh, alias and denial](mcp-read-benchmark.csv)
and [cold](mcp-read-cold.csv).

## Reproduce

Build the companion as described in the [fixture README](../README.md).
Set `VPS_PILOT_MCP_FIXTURE_BIN` to the absolute executable path and
`VPS_PILOT_MCP_BENCHMARK_CSV` to a new absolute CSV path. Run the following
command once with `VPS_PILOT_MCP_BENCHMARK_COLD` unset, then once with it set to
`1` and a different CSV path.

```sh
umask 022
cargo test --locked --manifest-path src-tauri/Cargo.toml --lib \
  codex_mcp_disposable_ssh -- --ignored --nocapture
```
