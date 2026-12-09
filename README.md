# LoadStorm

LoadStorm is a fast command-line tool for HTTP load testing. Fire concurrent requests (or run for a fixed duration), measure latency percentiles, status codes, throughput and errors, then export JSON, CSV and self-contained HTML reports — with CI-ready thresholds and exit codes.

[![npm version](https://img.shields.io/npm/v/loadstorm?logo=npm&logoColor=white)](https://www.npmjs.com/package/loadstorm)
[![npm downloads](https://img.shields.io/npm/dm/loadstorm)](https://www.npmjs.com/package/loadstorm)
[![Node.js version](https://img.shields.io/node/v/loadstorm?logo=nodedotjs&logoColor=white)](https://nodejs.org/)
[![License: MIT](https://img.shields.io/npm/l/loadstorm)](LICENSE)
[![GitHub repository](https://img.shields.io/badge/GitHub-loadstorm-black?logo=github)](https://github.com/maheshmthorat/loadstorm)

## 🚀 Live Playground

Try LoadStorm in your browser (no install):

[![Open LoadStorm Playground](https://img.shields.io/badge/Try%20Now-Playground-blueviolet?style=for-the-badge&logo=vercel&logoColor=white)](https://loadstorm.vercel.app)

> Run stress tests right in your browser — perfect for demos and quick experiments.

## Features

- **Two ways to run**: a fixed number of requests, or run for a duration (`--duration=30s`).
- **True concurrency**: a worker pool of `--concurrency` workers with keep-alive connections.
- **Rich metrics**: min/max/mean/median, p50/p75/p90/p95/p99, std deviation, requests-per-second, bytes received, and an error-rate percentage.
- **Status & error breakdown**: counts per status code and class (`2xx`/`3xx`/`4xx`/`5xx`), plus network error types (timeout, DNS, connection refused, TLS, …). Responses with status `>= 400` and network errors count as **failed** (see [Changelog](#changelog)).
- **Requests your way**: any HTTP method, custom headers/auth/cookies/User-Agent, JSON payloads from a string or a file, redirects on/off, TLS verification on/off, per-request timeout, think-time, and exponential-backoff retries on network errors, `429` and `5xx`.
- **Reports in 3 formats**: JSON summary, per-request CSV, and an offline HTML dashboard with percentile bars and a latency histogram — or all three at once.
- **Compare runs**: `--compare=previous-report.json` shows how p95, average latency, throughput and error rate changed.
- **CI/CD ready**: latency/error thresholds and status assertions with a dedicated exit code (`2`), a `--json-only` machine-readable mode, and quiet mode.
- **Configure anywhere**: CLI flags, `loadstorm.config.json`, or `LOADSTORM_*` environment variables.
- **System details**: hostname, OS, CPU and memory are included in every report.

> ⚠️ Only load-test systems you own or have permission to test.

## Installation

Requires **Node.js ≥ 18**.

```bash
# Run without installing (recommended for a quick try)
npx loadstorm --site=https://your-domain.com

# Install globally, then use the `loadstorm` command
npm install -g loadstorm
loadstorm --site=https://your-domain.com

# Or from a clone of this repository
git clone https://github.com/maheshmthorat/loadstorm.git
cd loadstorm
npm install
node index.js --site=https://your-domain.com
```

> The legacy binary name `loadtest` (from versions before 3.1.0) still works and points to the same CLI.

## Quick start

Only `--site` is required — everything else has a sensible default (`--requests=20`, `--concurrency=5`):

```bash
loadstorm --site=https://your-domain.com
```

Both flag styles work, for value and boolean flags alike:

```bash
loadstorm --site https://your-domain.com --requests 50 --concurrency 10
loadstorm --site=https://your-domain.com --requests=50 --concurrency=10 --detailed-log
loadstorm https://your-domain.com            # positional URL also works
```

## Options

| Option | Default | Description |
|---|---|---|
| `--site=<url>` | *(required)* | Target URL (`http`/`https`). Also settable via positional arg, `LOADSTORM_SITE`, or config file. |
| `--requests=<n>` | `20` | Total requests in fixed-count mode. Ignored as a cap if `--duration` ends the run first. |
| `--concurrency=<n>` | `5` | Number of concurrent workers. |
| `--duration=<time>` | — | Run until this duration elapses instead of a fixed count: `30s`, `500ms`, `2m`, `1m30s`. In-flight requests finish after the deadline (soft stop). |
| `--method=<method>` | `GET` | `GET`, `HEAD`, `POST`, `PUT`, `PATCH`, `DELETE`, `OPTIONS`. |
| `--headers=<json>` | `{}` | Custom headers as a JSON object. |
| `--headers-file=<path>` | — | JSON headers file; `--headers` values win on conflicts. |
| `--payload=<json>` | — | Request body (any JSON value) for `POST`/`PUT`/`PATCH`/`DELETE`. |
| `--payload-file=<path>` | — | JSON payload file; `--payload` wins if both are given. |
| `--auth=<value>` | — | `Bearer <token>`, `Basic <base64>`, `user:pass`, or a bare token (sent as Bearer). |
| `--cookie=<value>` | — | Value for the `Cookie` header. |
| `--user-agent=<value>` | — | Custom `User-Agent` header. |
| `--timeout=<ms>` | `30000` | Per-request timeout in milliseconds. |
| `--retries=<n>` | `0` | Retries per request on network errors, `429` and `5xx` responses. |
| `--retry-delay=<ms>` | `1000` | Base retry delay; doubles after every attempt (1000, 2000, 4000, …). |
| `--think-time=<ms>` | `0` | Pause before each worker sends its next request. |
| `--follow-redirects=<bool>` | `true` | Follow redirects (up to 5). |
| `--insecure=<bool>` | `false` | Skip TLS certificate verification. |
| `--detailed-log=<bool>` | `false` | Log every request (time, status, attempt) as it completes. |
| `--quiet` | `false` | Suppress banner, progress, terminal report and the JSON block on stdout. Report files and threshold errors (stderr) still happen. |
| `--json-only` | `false` | Print **only** the `REPORT_JSON_START`/`REPORT_JSON_END` block — ideal for scripts. |
| `--config=<path>` | `./loadstorm.config.json` if present | JSON config file (see below). Missing explicit files are an error. |
| `--save-report=<bool>` | `true` | Write report files to `--report-dir`. |
| `--report-format=<format>` | `json` | `json`, `csv`, `html`, or `all`. |
| `--report-dir=<path>` | `./reports` | Report output directory, relative to the current working directory. |
| `--compare=<path>` | — | Previous LoadStorm JSON report; adds run-to-run deltas to the report. |
| `--thresholds=<json>` | — | e.g. `'{"p95":500,"errorRate":1}'`. Breaching any check exits with code `2`. |
| `--fail-on-error-rate=<pct>` | — | Fail if error rate exceeds this percentage (0–100). |
| `--fail-on-p95=<ms>` | — | Fail if p95 latency exceeds this many milliseconds. |
| `--fail-on-p99=<ms>` | — | Fail if p99 latency exceeds this many milliseconds. |
| `--fail-on-failed-requests=<n>` | — | Fail if failures exceed this count. |
| `--expected-status=<code>` | — | Every response must return this HTTP status, otherwise exit `2`. |
| `--max-requests=<n>` | `100000` | Safety cap for `--requests`. |
| `--max-concurrency=<n>` | `1000` | Safety cap for `--concurrency`. |
| `--speed-test=<bool>` | `false` | Also measure download speed after the run. Streams to a temp file that is deleted afterwards. |
| `--speed-test-url=<url>` | sample download URL | URL used by `--speed-test`. |
| `-h`, `--help` | — | Show help and exit. |
| `-v`, `--version` | — | Print version and exit. |

Boolean flags accept a bare flag (`--detailed-log`), `--flag=true/false`, or `--flag true/false`.

### Thresholds reference

Supported `--thresholds` keys: `p50`, `p75`, `p90`, `p95`, `p99`, `avgMs`, `errorRate` (percent), `failedRequests` (count). The `--fail-on-*` flags are shortcuts for the same checks and take precedence over `--thresholds`.

### Exit codes

| Code | Meaning |
|---|---|
| `0` | Run finished and all thresholds/assertions passed (or none were set). |
| `1` | Usage error (missing/invalid option, unreadable file) or unexpected runtime failure. |
| `2` | Threshold or `--expected-status` assertion failure. Reports are still written before exiting. |

Note: without thresholds, a run where every request fails still exits `0` (backwards-compatible behaviour) — set `--fail-on-error-rate` in CI to gate on failures.

## Examples

```bash
# Basic fixed-count test
loadstorm --site=https://your-domain.com --requests=200 --concurrency=20

# Duration-based test: keep 10 workers busy for 30 seconds
loadstorm --site=https://your-domain.com --duration=30s --concurrency=10

# POST with auth and a payload file
loadstorm --site=https://api.your-domain.com/login \
  --method=POST --payload-file=body.json --auth=$TOKEN \
  --requests=50 --concurrency=10

# HTML + CSV + JSON reports in ./reports
loadstorm --site=https://your-domain.com --requests=100 --report-format=all

# CI gate: fail the pipeline if p95 > 500ms or more than 1% of requests fail
loadstorm --site=https://your-domain.com --requests=500 --concurrency=20 \
  --fail-on-p95=500 --fail-on-error-rate=1
echo "exit code: $?"   # 2 when a threshold is breached

# Assertions + retries with exponential backoff
loadstorm --site=https://your-domain.com/health --expected-status=200 \
  --retries=3 --retry-delay=500 --timeout=5000

# Compare against the previous run of the same endpoint
loadstorm --site=https://your-domain.com --compare=reports/loadstorm-report-1700000000000.json

# Script-friendly: only the JSON report on stdout
loadstorm --site=https://your-domain.com --json-only --save-report=false
```

## Configuration file & environment variables

LoadStorm reads `./loadstorm.config.json` (or `./.loadstormrc.json`) from the current directory when present, or the file given with `--config`. Keys use camelCase or kebab-case and mirror the flags:

```json
{
  "site": "https://your-domain.com",
  "requests": 200,
  "concurrency": 20,
  "method": "GET",
  "timeout": 10000,
  "reportFormat": "all",
  "thresholds": { "p95": 500, "errorRate": 1 }
}
```

Precedence (lowest → highest): **defaults → config file → environment variables → CLI flags**.

Environment variables: `LOADSTORM_SITE`, `LOADSTORM_REQUESTS`, `LOADSTORM_CONCURRENCY`, `LOADSTORM_METHOD`, `LOADSTORM_TIMEOUT`, `LOADSTORM_DURATION`, `LOADSTORM_AUTH`, `LOADSTORM_USER_AGENT`, `LOADSTORM_HEADERS`, `LOADSTORM_PAYLOAD`, `LOADSTORM_REPORT_FORMAT`, `LOADSTORM_REPORT_DIR`, `LOADSTORM_THRESHOLDS`.

> Prefer `LOADSTORM_AUTH` over committing tokens in a config file.

## Reports

Reports are written to `./reports` (relative to where you run the command) as `loadstorm-report-<timestamp>.<ext>` — with `--report-format=all`, all three files share one timestamp:

- **`.json`** — full summary (same object printed between `REPORT_JSON_START`/`REPORT_JSON_END`). Key fields: `url`, `mode`, `requests`/`plannedRequests`/`durationMs`, `concurrency`, `completedRequests`, `successfulRequests`, `failedRequests`, `errorRatePercent`, `statusCodes`, `statusClasses`, `errorsByType`, `bytesReceived`, `requestsPerSecond`, `totalTimeSeconds`, `statistics` (`minMs`, `maxMs`, `meanMs`, `medianMs`, `stddevMs`, `percentiles` with p50/p75/p90/p95/p99), `thresholds` (limits, `passed`, `failures`), `expectedStatus`, `assertionFailures`, `comparison`, `system`, `timestamp`. Older field names (`percentiles`, `averageTimeSeconds`, `system.environmentDetails`, `speedReport`, …) are kept for backwards compatibility.
- **`.csv`** — one row per request: `index, elapsedMs, timeMs, status, success, attempt, bytes, errorType, error`.
- **`.html`** — a single self-contained file (inline CSS/SVG, **no external requests**): summary, percentile bars, latency histogram, status/error tables, threshold results and comparison. Just open it in a browser.

Disable saving with `--save-report=false`.

## Example output

```plaintext
Welcome to LoadStorm! Starting load testing...
Running 20 requests with concurrency 5 for http://127.0.0.1:8791/api

Load test completed successfully!

📊 REPORT
────────────────────────┬──────────────────────────────────────────────────────
 Metric                  │ Value
────────────────────────┬──────────────────────────────────────────────────────
 URL                     │ http://127.0.0.1:8791/api
 Mode                    │ fixed requests
 Planned Requests        │ 20
 Completed Requests      │ 20
 Concurrency Level       │ 5
 Method                  │ GET
 Timeout (ms)            │ 30000
 Retries                 │ 0
 Retry Delay (ms)        │ 1000
 Failed Requests         │ 2
 Error Rate              │ 10%
 Total Time              │ 0.03 seconds
 Throughput              │ 666.667 req/s
 Average Response Time   │ 0.006 seconds
 Min Response Time       │ 2 ms
 Median (p50)            │ 3 ms
 90th Percentile         │ 11 ms
 95th Percentile         │ 11 ms
 99th Percentile         │ 16 ms
 Std Deviation           │ 3.905 ms
 Status Codes            │ 200×18, 500×2
 Bytes Received          │ 230
 Thresholds              │ PASS
 System Details          │ Hostname: … | Operating System: … | CPU Model: … | Memory: …
────────────────────────┴──────────────────────────────────────────────────────
REPORT_JSON_START
{"tool":"loadstorm","version":"3.1.0","url":"…","requests":20,"completedRequests":20,"statusCodes":{"200":18,"500":2},…}
REPORT_JSON_END
Saved report to /home/you/project/reports/loadstorm-report-1796798335580.json
```

An interactive terminal also shows a live progress bar (TTY only; piped output stays clean for scripts).

## Development

```bash
npm install
npm test          # node --test — black-box tests against a local HTTP server
node index.js --help
```

## Changelog

### 3.1.1

- Docs fix: replaced the broken playground image (it pointed at the HTML homepage instead of an image badge) with a working Shields badge. No code changes.

### 3.1.0

- **New modes**: `--duration` runs, `--think-time`, configurable safety caps (`--max-requests`, `--max-concurrency`).
- **New metrics**: status codes/classes, error types, error rate, RPS, bytes received, min/median/std-dev, p50/p75 percentiles, retried-request counts.
- **New reports**: `--report-format=json|csv|html|all`, `--report-dir`, `--compare` run-to-run deltas.
- **CI**: `--thresholds`, `--fail-on-*`, `--expected-status` with exit code `2`; `--quiet` and `--json-only` output modes.
- **Configuration**: `loadstorm.config.json` auto-discovery, `--config`, `LOADSTORM_*` env vars, positional URL, and `--flag value` space syntax. `--requests`/`--concurrency` now have defaults (20/5), so only `--site` is required.
- **Request options**: `--timeout`, `--user-agent`, `--cookie`, `--payload-file`, `--headers-file`, `--follow-redirects`, `--insecure`, `--speed-test-url`. Retries now cover `429`/`5xx` with exponential backoff.
- **npm package**: the primary bin is now `loadstorm` (the legacy `loadtest` bin still works), package metadata/badges/keywords synced, Node ≥ 18 required.
- **Behaviour changes** (migration notes):
  - Responses with status `>= 400` and network errors now count as failed (previously every HTTP response counted as successful). Use thresholds to gate CI on this.
  - Report files now default to `./reports` in the **current working directory** (previously inside the package folder — a problem for global installs).
  - Concurrency is a true worker pool instead of fixed-size batches, so slow responses no longer hold up fast ones.
  - The hard-coded 1000-request / 10-concurrency limits were replaced by the configurable `--max-requests` (100000) and `--max-concurrency` (1000) safety caps.

## Contributing

Contributions are welcome! Please open an issue or submit a pull request for any bugs or enhancements. Run `npm test` before submitting.

## Donate

Like LoadStorm? Support its development: [buymeacoffee.com/maheshmthorat](https://buymeacoffee.com/maheshmthorat)

## License

[MIT](LICENSE)

## Author

Mahesh Thorat — [maheshthorat.web.app](https://maheshthorat.web.app/)
