import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const CLI = path.join(__dirname, '..', 'index.js');
const PKG = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'package.json'), 'utf-8'));

let server;
let baseUrl;
let mixedCounter;

function startServer() {
  mixedCounter = 0;
  server = http.createServer((req, res) => {
    res.setHeader('content-type', 'application/json');

    if (req.url === '/ok') {
      res.end(JSON.stringify({ ok: true }));
      return;
    }
    if (req.url === '/slow') {
      setTimeout(() => res.end(JSON.stringify({ ok: true })), 40);
      return;
    }
    if (req.url === '/mixed') {
      mixedCounter += 1;
      if (mixedCounter % 4 === 0) {
        res.statusCode = 500;
        res.end(JSON.stringify({ error: 'boom' }));
      } else {
        res.end(JSON.stringify({ ok: true }));
      }
      return;
    }
    if (req.url === '/needs-auth') {
      if (req.headers.authorization === 'Bearer test-token' && req.headers.cookie === 'session=abc') {
        res.end(JSON.stringify({ authed: true }));
      } else {
        res.statusCode = 401;
        res.end(JSON.stringify({ error: 'unauthorized' }));
      }
      return;
    }
    if (req.url === '/echo') {
      let body = '';
      req.on('data', (chunk) => { body += chunk; });
      req.on('end', () => {
        res.statusCode = req.method === 'POST' && body.includes('hello') ? 200 : 400;
        res.end(JSON.stringify({ method: req.method, body }));
      });
      return;
    }
    res.statusCode = 404;
    res.end(JSON.stringify({ error: 'not found' }));
  });

  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      baseUrl = `http://127.0.0.1:${server.address().port}`;
      resolve();
    });
  });
}

function stopServer() {
  return new Promise((resolve) => {
    server.closeAllConnections?.();
    server.close(() => resolve());
  });
}

beforeEach(async () => {
  await startServer();
});

afterEach(async () => {
  await stopServer();
});

// Async spawn (not spawnSync): the test server lives in this process, so
// blocking the event loop while the CLI runs would deadlock the requests.
function runCli(args, { cwd, env } = {}) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [CLI, ...args], {
      cwd: cwd || fs.mkdtempSync(path.join(os.tmpdir(), 'loadstorm-test-')),
      env: { ...process.env, ...env },
    });
    let stdout = '';
    let stderr = '';
    const killer = setTimeout(() => child.kill('SIGKILL'), 30000);
    child.stdout.on('data', (chunk) => { stdout += chunk; });
    child.stderr.on('data', (chunk) => { stderr += chunk; });
    child.on('error', (error) => {
      clearTimeout(killer);
      resolve({ status: 1, stdout, stderr: stderr + error.message });
    });
    child.on('close', (status) => {
      clearTimeout(killer);
      resolve({ status, stdout, stderr });
    });
  });
}

function parseReport(result) {
  const match = result.stdout.match(/REPORT_JSON_START\n([\s\S]*?)\nREPORT_JSON_END/);
  assert.ok(match, `expected REPORT_JSON block in stdout:\n${result.stdout}\n${result.stderr}`);
  return JSON.parse(match[1]);
}

test('--help and --version exit 0', async () => {
  const help = await runCli(['--help']);
  assert.equal(help.status, 0);
  assert.match(help.stdout, /--duration/);
  assert.match(help.stdout, /--thresholds/);
  assert.match(help.stdout, /--report-format/);

  const version = await runCli(['--version']);
  assert.equal(version.status, 0);
  assert.match(version.stdout, new RegExp(version0(PKG.version)));
});

function version0(v) {
  return v.replace(/\./g, '\\.');
}

test('defaults + space-separated args: status codes, RPS and percentiles are reported', async () => {
  // No --requests/--concurrency: defaults (20 / 5) must apply.
  const result = await runCli(['--site', `${baseUrl}/ok`, '--save-report=false', '--json-only']);
  assert.equal(result.status, 0, result.stderr);
  const report = parseReport(result);

  assert.equal(report.requests, 20);
  assert.equal(report.completedRequests, 20);
  assert.equal(report.successfulRequests, 20);
  assert.equal(report.failedRequests, 0);
  assert.deepEqual(report.statusCodes, { 200: 20 });
  assert.equal(report.statusClasses['2xx'], 20);
  assert.ok(report.requestsPerSecond > 0);
  assert.ok(report.statistics.maxMs >= report.statistics.minMs);
  assert.equal(report.percentiles[95] >= report.percentiles[50], true);
  assert.ok(report.bytesReceived > 0);
  assert.equal(report.thresholds.passed, true);
  assert.equal(report.system.hostname.length > 0, true);
});

test('5xx responses count as failures and --fail-on-error-rate exits with code 2', async () => {
  const result = await runCli([
    `--site=${baseUrl}/mixed`,
    '--requests=20',
    '--concurrency=4',
    '--save-report=false',
    '--json-only',
    '--fail-on-error-rate=10',
  ]);
  assert.equal(result.status, 2, result.stderr);
  const report = parseReport(result);

  assert.equal(report.statusClasses['5xx'], 5);
  assert.equal(report.statusClasses['2xx'], 15);
  assert.equal(report.failedRequests, 5);
  assert.equal(report.errorRatePercent, 25);
  assert.equal(report.thresholds.passed, false);
  assert.equal(report.thresholds.failures[0].check, 'errorRate');
});

test('--duration mode runs until the deadline instead of a fixed count', async () => {
  const result = await runCli([
    `--site=${baseUrl}/slow`,
    '--duration=900ms',
    '--concurrency=3',
    '--save-report=false',
    '--json-only',
  ]);
  assert.equal(result.status, 0, result.stderr);
  const report = parseReport(result);

  assert.equal(report.mode, 'duration');
  assert.equal(report.durationMs, 900);
  assert.equal(report.plannedRequests, null);
  assert.ok(report.completedRequests >= 5, `expected several requests, got ${report.completedRequests}`);
  assert.equal(report.requests, report.completedRequests);
});

test('--report-format=all writes json, csv and html reports', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'loadstorm-reports-'));
  const result = await runCli([
    `--site=${baseUrl}/ok`,
    '--requests=6',
    '--concurrency=2',
    `--report-dir=${dir}`,
    '--report-format=all',
  ]);
  assert.equal(result.status, 0, result.stderr);
  const report = parseReport(result);
  assert.equal(report.reportFiles.length, 3);

  const files = fs.readdirSync(dir).sort();
  assert.equal(files.length, 3);
  assert.ok(files.some((f) => f.endsWith('.json')));
  assert.ok(files.some((f) => f.endsWith('.csv')));
  assert.ok(files.some((f) => f.endsWith('.html')));

  const csv = fs.readFileSync(path.join(dir, files.find((f) => f.endsWith('.csv'))), 'utf-8');
  assert.match(csv, /^index,elapsedMs,timeMs,status,success,attempt,bytes,errorType,error/);
  assert.equal(csv.trim().split('\n').length, 7); // header + 6 requests

  const html = fs.readFileSync(path.join(dir, files.find((f) => f.endsWith('.html'))), 'utf-8');
  assert.match(html, /LoadStorm Report/);
  assert.match(html, new RegExp(baseUrl.replace(/\//g, '\\/')));
});

test('POST payload file, auth and cookie headers are sent', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'loadstorm-fixture-'));
  const payloadFile = path.join(dir, 'payload.json');
  fs.writeFileSync(payloadFile, JSON.stringify({ message: 'hello' }));

  const echo = await runCli([
    `--site=${baseUrl}/echo`,
    '--requests=4',
    '--concurrency=2',
    '--method=POST',
    `--payload-file=${payloadFile}`,
    '--save-report=false',
    '--json-only',
  ]);
  assert.equal(echo.status, 0, echo.stderr);
  assert.deepEqual(parseReport(echo).statusCodes, { 200: 4 });

  const authed = await runCli([
    `--site=${baseUrl}/needs-auth`,
    '--requests=3',
    '--concurrency=1',
    '--auth=Bearer test-token',
    '--cookie=session=abc',
    '--save-report=false',
    '--json-only',
  ]);
  assert.equal(authed.status, 0, authed.stderr);
  assert.deepEqual(parseReport(authed).statusCodes, { 200: 3 });
});

test('config file values are used, CLI values override them', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'loadstorm-config-'));
  fs.writeFileSync(path.join(dir, 'loadstorm.config.json'), JSON.stringify({
    site: `${baseUrl}/ok`,
    requests: 7,
    concurrency: 2,
  }));

  const result = await runCli(['--concurrency=3', '--save-report=false', '--json-only'], { cwd: dir });
  assert.equal(result.status, 0, result.stderr);
  const report = parseReport(result);
  assert.equal(report.requests, 7);
  assert.equal(report.concurrency, 3);
  assert.equal(report.completedRequests, 7);
});

test('--compare reports deltas against a previous run', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'loadstorm-compare-'));
  const previousPath = path.join(dir, 'previous.json');
  fs.writeFileSync(previousPath, JSON.stringify({
    url: `${baseUrl}/ok`,
    completedRequests: 10,
    failedRequests: 1,
    totalTimeSeconds: 1,
    requestsPerSecond: 10,
    errorRatePercent: 10,
    averageTimeSeconds: 0.1,
    percentiles: { 50: 90, 90: 110, 95: 120, 99: 150 },
  }));

  const result = await runCli([
    `--site=${baseUrl}/ok`,
    '--requests=5',
    '--concurrency=2',
    `--compare=${previousPath}`,
    '--save-report=false',
    '--json-only',
  ]);
  assert.equal(result.status, 0, result.stderr);
  const report = parseReport(result);

  assert.ok(report.comparison, 'comparison block missing');
  assert.equal(report.comparison.metrics.errorRatePercent.previous, 10);
  assert.equal(report.comparison.metrics.p95Ms.previous, 120);
  assert.equal(report.comparison.metrics.errorRatePercent.current, 0);
  assert.equal(report.comparison.metrics.errorRatePercent.changePercent, -100);
});

test('missing or invalid --site exits 1 with a helpful error', async () => {
  const missing = await runCli(['--requests=5']);
  assert.equal(missing.status, 1);
  assert.match(missing.stderr, /--site is required/);

  const invalid = await runCli(['--site=not-a-url']);
  assert.equal(invalid.status, 1);
  assert.match(invalid.stderr, /valid URL/);

  const badMethod = await runCli([`--site=${baseUrl}/ok`, '--method=FETCH']);
  assert.equal(badMethod.status, 1);
  assert.match(badMethod.stderr, /--method must be one of/);
});

test('--quiet suppresses stdout banner, report text and the JSON block', async () => {
  const result = await runCli([
    `--site=${baseUrl}/ok`,
    '--requests=3',
    '--concurrency=1',
    '--save-report=false',
    '--quiet',
  ]);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout, '');
});

test('loading still works when stdout is piped (no progress bar corruption)', async () => {
  // Regression: progress rendering must not interleave into non-TTY stdout.
  const result = await new Promise((resolve) => {
    const child = spawn(process.execPath, [
      CLI,
      `--site=${baseUrl}/ok`,
      '--requests=10',
      '--concurrency=3',
      '--save-report=false',
    ], { cwd: fs.mkdtempSync(path.join(os.tmpdir(), 'loadstorm-pipe-')) });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk) => { stdout += chunk; });
    child.stderr.on('data', (chunk) => { stderr += chunk; });
    child.on('close', (status) => resolve({ status, stdout, stderr }));
  });

  assert.equal(result.status, 0);
  assert.ok(!result.stdout.includes('\rProgress'), 'progress bar leaked into piped stdout');
  assert.match(result.stdout, /REPORT_JSON_START/);
});
