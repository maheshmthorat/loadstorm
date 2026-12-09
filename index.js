#!/usr/bin/env node
import axios from 'axios';
import chalk from 'chalk';
import os from 'os';
import fs from 'fs';
import http from 'http';
import https from 'https';
import path from 'path';
import { pipeline } from 'stream/promises';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

function readPackageVersion() {
  try {
    return JSON.parse(fs.readFileSync(path.join(__dirname, 'package.json'), 'utf-8')).version || '0.0.0';
  } catch {
    return '0.0.0';
  }
}

const VERSION = readPackageVersion();
const VALID_METHODS = ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'];

// ---------------------------------------------------------------------------
// CLI parsing
// ---------------------------------------------------------------------------

// Canonical option name -> accepted flag names (without leading dashes).
const FLAG_TO_KEY = {
  site: 'site',
  url: 'site',
  requests: 'requests',
  concurrency: 'concurrency',
  headers: 'headers',
  'headers-file': 'headersFile',
  method: 'method',
  payload: 'payload',
  'payload-file': 'payloadFile',
  'detailed-log': 'detailedLog',
  auth: 'auth',
  retries: 'retries',
  'retry-delay': 'retryDelay',
  'speed-test': 'speedTest',
  'speed-test-url': 'speedTestUrl',
  'save-report': 'saveReport',
  timeout: 'timeout',
  'user-agent': 'userAgent',
  cookie: 'cookie',
  'follow-redirects': 'followRedirects',
  insecure: 'insecure',
  'think-time': 'thinkTime',
  delay: 'thinkTime',
  duration: 'duration',
  config: 'config',
  'report-format': 'reportFormat',
  format: 'reportFormat',
  'report-dir': 'reportDir',
  'output-dir': 'reportDir',
  compare: 'compare',
  thresholds: 'thresholds',
  'fail-on-error-rate': 'failOnErrorRate',
  'fail-on-p95': 'failOnP95',
  'fail-on-p99': 'failOnP99',
  'fail-on-failed-requests': 'failOnFailedRequests',
  'expected-status': 'expectedStatus',
  'max-requests': 'maxRequests',
  'max-concurrency': 'maxConcurrency',
  quiet: 'quiet',
  silent: 'quiet',
  'json-only': 'jsonOnly',
};

const BOOLEAN_KEYS = new Set([
  'detailedLog',
  'speedTest',
  'saveReport',
  'followRedirects',
  'insecure',
  'quiet',
  'jsonOnly',
]);

const CANONICAL_KEYS = new Set(Object.values(FLAG_TO_KEY));

function kebabToCamel(name) {
  return name.replace(/-([a-z])/g, (_, c) => c.toUpperCase());
}

function parseArgs(argv) {
  const options = {};
  const positional = [];
  const unknown = [];

  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];

    if (token === '--') {
      positional.push(...argv.slice(i + 1));
      break;
    }
    if (token === '-h' || token === '--help') {
      options.help = true;
      continue;
    }
    if (token === '-v' || token === '--version') {
      options.version = true;
      continue;
    }
    if (!token.startsWith('-') || token === '-') {
      positional.push(token);
      continue;
    }

    const raw = token.replace(/^-+/, '');
    const eqIndex = raw.indexOf('=');
    const name = eqIndex >= 0 ? raw.slice(0, eqIndex) : raw;
    const inlineValue = eqIndex >= 0 ? raw.slice(eqIndex + 1) : undefined;
    const key = FLAG_TO_KEY[name];

    if (!key) {
      unknown.push(name);
      // Swallow a following value so it is not mistaken for a positional URL.
      if (inlineValue === undefined && i + 1 < argv.length && !argv[i + 1].startsWith('-')) {
        i += 1;
      }
      continue;
    }

    if (BOOLEAN_KEYS.has(key)) {
      // Bare flag means true; "--flag false" (space form) is also accepted.
      if (inlineValue === undefined && i + 1 < argv.length && ['true', 'false'].includes(argv[i + 1].toLowerCase())) {
        options[key] = argv[++i].toLowerCase() === 'true';
      } else {
        options[key] = inlineValue === undefined ? true : !['false', '0', 'no', 'off'].includes(inlineValue.toLowerCase());
      }
    } else if (inlineValue !== undefined) {
      options[key] = inlineValue;
    } else if (i + 1 < argv.length && !argv[i + 1].startsWith('--')) {
      options[key] = argv[++i];
    } else {
      options[key] = undefined;
      options.__missingValue = name;
    }
  }

  return { options, positional, unknown };
}

function loadConfigFile(explicitPath) {
  const candidates = explicitPath
    ? [path.resolve(explicitPath)]
    : [path.join(process.cwd(), 'loadstorm.config.json'), path.join(process.cwd(), '.loadstormrc.json')];

  const found = candidates.find((candidate) => fs.existsSync(candidate));
  if (!found) {
    if (explicitPath) {
      console.error(chalk.red(`Error: config file not found: ${explicitPath}`));
      process.exit(1);
    }
    return {};
  }

  try {
    const parsed = JSON.parse(fs.readFileSync(found, 'utf-8'));
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new Error('config file must contain a JSON object');
    }
    const normalized = {};
    for (const [rawKey, value] of Object.entries(parsed)) {
      const key = FLAG_TO_KEY[rawKey] || kebabToCamel(rawKey);
      if (CANONICAL_KEYS.has(key)) normalized[key] = value;
    }
    return normalized;
  } catch (error) {
    console.error(chalk.red(`Error reading config file ${found}: ${error.message}`));
    process.exit(1);
  }
}

const ENV_MAP = {
  LOADSTORM_SITE: 'site',
  LOADSTORM_REQUESTS: 'requests',
  LOADSTORM_CONCURRENCY: 'concurrency',
  LOADSTORM_METHOD: 'method',
  LOADSTORM_TIMEOUT: 'timeout',
  LOADSTORM_DURATION: 'duration',
  LOADSTORM_AUTH: 'auth',
  LOADSTORM_USER_AGENT: 'userAgent',
  LOADSTORM_HEADERS: 'headers',
  LOADSTORM_PAYLOAD: 'payload',
  LOADSTORM_REPORT_FORMAT: 'reportFormat',
  LOADSTORM_REPORT_DIR: 'reportDir',
  LOADSTORM_THRESHOLDS: 'thresholds',
};

function envOptions() {
  const out = {};
  for (const [envName, key] of Object.entries(ENV_MAP)) {
    if (process.env[envName] !== undefined && process.env[envName] !== '') out[key] = process.env[envName];
  }
  return out;
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function fail(message) {
  console.error(chalk.red(`Error: ${message}`));
  console.error('Run "loadstorm --help" for usage.');
  process.exit(1);
}

function toBool(value, fallback) {
  if (value === undefined || value === null) return fallback;
  if (typeof value === 'boolean') return value;
  if (typeof value === 'number') return value !== 0;
  const normalized = String(value).toLowerCase();
  if (['true', '1', 'yes', 'on', ''].includes(normalized)) return true;
  if (['false', '0', 'no', 'off'].includes(normalized)) return false;
  return fallback;
}

function parseWholeNumber(value, label, { allowZero = false } = {}) {
  const minimum = allowZero ? 0 : 1;
  const isValidString = typeof value !== 'string' || /^\d+$/.test(value.trim());
  const num = Number(value);
  if (!isValidString || !Number.isInteger(num) || num < minimum) {
    fail(`${label} must be a whole number >= ${minimum} (received: ${value})`);
  }
  return num;
}

function parseNonNegativeNumber(value, label) {
  const num = Number(value);
  if (value === '' || value === undefined || Number.isNaN(num) || num < 0) {
    fail(`${label} must be a number >= 0 (received: ${value})`);
  }
  return num;
}

function parseDuration(value, label = '--duration') {
  if (typeof value === 'number') {
    if (!Number.isFinite(value) || value < 0) fail(`${label} must be a positive duration (received: ${value})`);
    return Math.round(value * 1000); // bare numbers in config files mean seconds
  }
  const text = String(value).trim().toLowerCase();
  if (/^\d+$/.test(text)) return parseInt(text, 10) * 1000;
  const tokenPattern = /(\d+)(ms|s|m|h)/g;
  let match;
  let total = 0;
  let consumed = '';
  const multipliers = { ms: 1, s: 1000, m: 60 * 1000, h: 60 * 60 * 1000 };
  while ((match = tokenPattern.exec(text)) !== null) {
    total += parseInt(match[1], 10) * multipliers[match[2]];
    consumed += match[0];
  }
  if (!total || consumed !== text) {
    fail(`${label} must look like 30s, 500ms, 2m or 1m30s (received: ${value})`);
  }
  return total;
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function formatPercent(value) {
  return `${Number(value).toFixed(2)}%`;
}

function percentChange(current, previous) {
  if (previous === 0 || previous === undefined || previous === null) return current === 0 ? 0 : null;
  return ((current - previous) / previous) * 100;
}

// ---------------------------------------------------------------------------
// Options resolution: defaults < config file < environment < CLI
// ---------------------------------------------------------------------------

const { options: cliOptions, positional, unknown } = parseArgs(process.argv.slice(2));

if (cliOptions.help) {
  console.log(`LoadStorm ${VERSION} — concurrent HTTP load testing CLI

Usage:
  loadstorm --site=https://example.com [--requests=50] [--concurrency=10]
  loadstorm <url> [--requests=50] [--concurrency=10]

Options:
  --site=<url>                  URL to test (required; can also be env LOADSTORM_SITE or a positional arg)
  --requests=<n>                Total requests in fixed-count mode (default: 20)
  --concurrency=<n>             Concurrent workers (default: 5)
  --duration=<time>             Run for a duration instead of a fixed count, e.g. 30s, 500ms, 2m, 1m30s.
                                If both are given, whichever finishes first wins.
  --method=<method>             GET, HEAD, POST, PUT, PATCH, DELETE, OPTIONS (default: GET)
  --headers=<json>              Custom headers JSON object
  --headers-file=<path>         JSON headers file (CLI --headers wins on conflicts)
  --payload=<json>              Request body JSON for POST/PUT/PATCH/DELETE
  --payload-file=<path>         JSON payload file (CLI --payload wins)
  --auth=<value>                "Bearer <token>", "Basic <b64>", "user:pass", or a bare token (Bearer)
  --cookie=<value>              Cookie header value
  --user-agent=<value>          Custom User-Agent header
  --timeout=<ms>                Per-request timeout in milliseconds (default: 30000)
  --retries=<n>                 Retries on network errors, 429 and 5xx (default: 0)
  --retry-delay=<ms>            Base retry delay; doubles after every attempt (default: 1000)
  --think-time=<ms>             Delay before each worker issues its next request (default: 0)
  --follow-redirects=<bool>     Follow redirects (default: true)
  --insecure=<bool>             Skip TLS certificate verification (default: false)
  --detailed-log=<bool>         Log every request (default: false)
  --quiet                     Suppress banner/progress/report text (errors still go to stderr)
  --json-only                   Print only the REPORT_JSON_START/END block
  --config=<path>               JSON config file (default: ./loadstorm.config.json if present)
  --save-report=<bool>          Save report files (default: true)
  --report-format=<format>      json, csv, html or all (default: json)
  --report-dir=<path>           Report output directory (default: ./reports)
  --compare=<path>              Previous JSON report; adds delta metrics to the report
  --thresholds=<json>           e.g. '{"p95":500,"errorRate":1}' — breaching exits with code 2
  --fail-on-error-rate=<pct>    Shortcut threshold: fail above this error rate %
  --fail-on-p95=<ms>            Shortcut threshold: fail when p95 latency exceeds this
  --fail-on-p99=<ms>            Shortcut threshold: fail when p99 latency exceeds this
  --fail-on-failed-requests=<n> Shortcut threshold: fail when failures exceed this count
  --expected-status=<code>      Every response must return this status, otherwise exit 2
  --max-requests=<n>            Safety cap for --requests (default: 100000)
  --max-concurrency=<n>         Safety cap for --concurrency (default: 1000)
  --speed-test=<bool>           Measure download speed after the test (default: false)
  --speed-test-url=<url>        Download URL for --speed-test
  -h, --help                    Show this help
  -v, --version                 Show version

Exit codes: 0 = finished (and thresholds passed), 1 = usage/runtime error, 2 = threshold/assertion failure
Env vars:   LOADSTORM_SITE, LOADSTORM_REQUESTS, LOADSTORM_CONCURRENCY, LOADSTORM_METHOD, LOADSTORM_TIMEOUT,
            LOADSTORM_DURATION, LOADSTORM_AUTH, LOADSTORM_USER_AGENT, LOADSTORM_HEADERS, LOADSTORM_PAYLOAD,
            LOADSTORM_REPORT_FORMAT, LOADSTORM_REPORT_DIR, LOADSTORM_THRESHOLDS

Examples:
  loadstorm --site=https://example.com
  loadstorm --site=https://example.com --requests=200 --concurrency=20
  loadstorm --site=https://example.com --duration=30s --concurrency=10
  loadstorm --site=https://api.example.com/login --method=POST --payload-file=body.json --auth=$TOKEN
  loadstorm --site=https://example.com --report-format=all --fail-on-p95=500 --fail-on-error-rate=1`);
  process.exit(0);
}

if (cliOptions.version) {
  console.log(`loadstorm ${VERSION}`);
  process.exit(0);
}

if (cliOptions.__missingValue) {
  fail(`--${cliOptions.__missingValue} requires a value`);
}

const fileConfig = loadConfigFile(cliOptions.config);
const config = { ...fileConfig, ...envOptions(), ...cliOptions };
delete config.help;
delete config.version;

if (!config.site && positional[0]) config.site = positional[0];
if (config.site && positional.length > 0 && positional[0] !== config.site) {
  console.error(chalk.yellow(`Warning: ignoring unexpected positional argument(s): ${positional.join(' ')}`));
}
if (unknown.length > 0) {
  console.error(chalk.yellow(`Warning: unknown option(s) ignored: ${unknown.map((name) => `--${name}`).join(', ')}`));
}

// --- Resolve and validate every option -------------------------------------

const SITE = config.site ? String(config.site) : null;
if (!SITE) fail('--site is required (pass --site=https://example.com, a positional URL, LOADSTORM_SITE, or a config file)');

let parsedUrl;
try {
  parsedUrl = new URL(SITE);
} catch {
  fail(`--site must be a valid URL (received: ${SITE})`);
}
if (!['http:', 'https:'].includes(parsedUrl.protocol)) {
  fail(`--site must use http or https (received: ${SITE})`);
}

const METHOD = String(config.method || 'GET').toUpperCase();
if (!VALID_METHODS.includes(METHOD)) fail(`--method must be one of ${VALID_METHODS.join(', ')} (received: ${METHOD})`);

const TIMEOUT_MS = config.timeout !== undefined ? parseWholeNumber(config.timeout, '--timeout') : 30000;
const RETRIES = config.retries !== undefined ? parseWholeNumber(config.retries, '--retries', { allowZero: true }) : 0;
const RETRY_DELAY_MS = config.retryDelay !== undefined ? parseWholeNumber(config.retryDelay, '--retry-delay', { allowZero: true }) : 1000;
const THINK_TIME_MS = config.thinkTime !== undefined ? parseWholeNumber(config.thinkTime, '--think-time', { allowZero: true }) : 0;
const MAX_REQUESTS = config.maxRequests !== undefined ? parseWholeNumber(config.maxRequests, '--max-requests') : 100000;
const MAX_CONCURRENCY = config.maxConcurrency !== undefined ? parseWholeNumber(config.maxConcurrency, '--max-concurrency') : 1000;

const DURATION_MS = config.duration !== undefined && config.duration !== null && config.duration !== ''
  ? parseDuration(config.duration)
  : null;
const MODE = DURATION_MS ? 'duration' : 'fixed-requests';

let NUM_REQUESTS = null;
if (config.requests !== undefined && config.requests !== null && config.requests !== '') {
  NUM_REQUESTS = parseWholeNumber(config.requests, '--requests');
} else if (!DURATION_MS) {
  NUM_REQUESTS = 20;
}
if (NUM_REQUESTS !== null && NUM_REQUESTS > MAX_REQUESTS) {
  fail(`--requests must be <= --max-requests (${MAX_REQUESTS})`);
}

let CONCURRENCY = config.concurrency !== undefined && config.concurrency !== null && config.concurrency !== ''
  ? parseWholeNumber(config.concurrency, '--concurrency')
  : 5;
if (CONCURRENCY > MAX_CONCURRENCY) fail(`--concurrency must be <= --max-concurrency (${MAX_CONCURRENCY})`);

let EFFECTIVE_CONCURRENCY = CONCURRENCY;
if (NUM_REQUESTS !== null && CONCURRENCY > NUM_REQUESTS) {
  EFFECTIVE_CONCURRENCY = NUM_REQUESTS;
  if (NUM_REQUESTS > 1) {
    console.error(chalk.yellow(`Warning: --concurrency (${CONCURRENCY}) is higher than --requests (${NUM_REQUESTS}); using ${NUM_REQUESTS} workers.`));
  }
}

const REPORT_FORMAT = String(config.reportFormat || 'json').toLowerCase();
if (!['json', 'csv', 'html', 'all'].includes(REPORT_FORMAT)) {
  fail(`--report-format must be json, csv, html or all (received: ${REPORT_FORMAT})`);
}
const REPORT_FORMATS = REPORT_FORMAT === 'all' ? ['json', 'csv', 'html'] : [REPORT_FORMAT];
const REPORT_DIR = path.resolve(String(config.reportDir || 'reports'));

const DETAILED_LOG = toBool(config.detailedLog, false);
const SPEED_TEST = toBool(config.speedTest, false);
const SAVE_REPORT = toBool(config.saveReport, true);
const FOLLOW_REDIRECTS = toBool(config.followRedirects, true);
const INSECURE = toBool(config.insecure, false);
const QUIET = toBool(config.quiet, false);
const JSON_ONLY = toBool(config.jsonOnly, false);
const SPEED_TEST_URL = config.speedTestUrl
  || 'https://drive.usercontent.google.com/download?id=14y5fwbMvHiSgiHABPCMx1HC8XHXpChYV&export=download&authuser=0';

const EXPECTED_STATUS = config.expectedStatus !== undefined && config.expectedStatus !== null && config.expectedStatus !== ''
  ? parseWholeNumber(config.expectedStatus, '--expected-status')
  : null;
if (EXPECTED_STATUS !== null && (EXPECTED_STATUS < 100 || EXPECTED_STATUS > 599)) {
  fail('--expected-status must be between 100 and 599');
}

// Headers / payload (files first, inline JSON merges on top).
let HEADERS = {};
let PAYLOAD = null;

function readJsonFile(filePath, label) {
  try {
    return JSON.parse(fs.readFileSync(path.resolve(filePath), 'utf-8'));
  } catch (error) {
    fail(`${label} could not be read as JSON (${error.message})`);
    return null;
  }
}

try {
  if (config.headersFile) {
    const fromFile = readJsonFile(config.headersFile, '--headers-file');
    if (typeof fromFile !== 'object' || fromFile === null || Array.isArray(fromFile)) {
      fail('--headers-file must contain a JSON object');
    }
    HEADERS = { ...fromFile };
  }
  if (config.headers) {
    const inline = typeof config.headers === 'string' ? JSON.parse(config.headers) : config.headers;
    if (typeof inline !== 'object' || inline === null || Array.isArray(inline)) {
      fail('--headers must be a JSON object');
    }
    HEADERS = { ...HEADERS, ...inline };
  }
  if (config.payloadFile) {
    PAYLOAD = readJsonFile(config.payloadFile, '--payload-file');
  }
  if (config.payload !== undefined && config.payload !== null && config.payload !== '') {
    PAYLOAD = typeof config.payload === 'string' ? JSON.parse(config.payload) : config.payload;
  }
} catch (error) {
  if (error && error.__isFail) throw error;
  fail(`Error parsing JSON arguments: ${error.message}`);
}

for (const [key, value] of Object.entries(HEADERS)) HEADERS[key] = String(value);

if (config.userAgent) HEADERS['User-Agent'] = String(config.userAgent);
if (config.cookie) HEADERS.Cookie = String(config.cookie);

if (config.auth) {
  const auth = String(config.auth);
  if (auth.startsWith('Bearer ') || auth.startsWith('Basic ')) {
    HEADERS.Authorization = auth;
  } else if (auth.includes(':')) {
    HEADERS.Authorization = `Basic ${Buffer.from(auth).toString('base64')}`;
  } else {
    HEADERS.Authorization = `Bearer ${auth}`;
  }
}

if ((METHOD === 'GET' || METHOD === 'HEAD') && PAYLOAD !== null) {
  console.error(chalk.yellow(`Warning: a payload was supplied with ${METHOD}; most servers ignore bodies on ${METHOD} requests.`));
}

// Thresholds (JSON and/or shortcut flags; flags win).
const thresholds = {};
if (config.thresholds !== undefined && config.thresholds !== null && config.thresholds !== '') {
  let parsedThresholds = config.thresholds;
  if (typeof parsedThresholds === 'string') {
    try {
      parsedThresholds = JSON.parse(parsedThresholds);
    } catch {
      fail('--thresholds must be valid JSON, e.g. \'{"p95":500,"errorRate":1}\'');
    }
  }
  if (typeof parsedThresholds !== 'object' || parsedThresholds === null || Array.isArray(parsedThresholds)) {
    fail('--thresholds must be a JSON object');
  }
  const aliases = { avg: 'avgMs', average: 'avgMs', avgMs: 'avgMs', error_rate: 'errorRate' };
  for (const [key, value] of Object.entries(parsedThresholds)) {
    thresholds[aliases[key] || key] = value;
  }
}
if (config.failOnErrorRate !== undefined) thresholds.errorRate = config.failOnErrorRate;
if (config.failOnP95 !== undefined) thresholds.p95 = config.failOnP95;
if (config.failOnP99 !== undefined) thresholds.p99 = config.failOnP99;
if (config.failOnFailedRequests !== undefined) thresholds.failedRequests = config.failOnFailedRequests;

for (const key of ['p50', 'p75', 'p90', 'p95', 'p99', 'avgMs', 'errorRate']) {
  if (thresholds[key] !== undefined) thresholds[key] = parseNonNegativeNumber(thresholds[key], `--thresholds.${key}`);
}
if (thresholds.errorRate !== undefined && thresholds.errorRate > 100) fail('--thresholds.errorRate must be between 0 and 100');
if (thresholds.failedRequests !== undefined) {
  thresholds.failedRequests = parseWholeNumber(thresholds.failedRequests, '--thresholds.failedRequests', { allowZero: true });
}

// Optional previous report for comparison (validated up front, fail fast).
let previousReport = null;
let previousReportPath = null;
if (config.compare) {
  previousReportPath = path.resolve(String(config.compare));
  previousReport = readJsonFile(previousReportPath, '--compare');
  if (!previousReport || typeof previousReport !== 'object' || !previousReport.url) {
    fail(`--compare file does not look like a LoadStorm report: ${previousReportPath}`);
  }
}

const log = (...args) => {
  if (!QUIET && !JSON_ONLY) console.log(...args);
};

// ---------------------------------------------------------------------------
// HTTP engine (true worker pool, keep-alive connections)
// ---------------------------------------------------------------------------

const httpAgent = new http.Agent({ keepAlive: true, maxSockets: Infinity });
const httpsAgent = new https.Agent({ keepAlive: true, maxSockets: Infinity, rejectUnauthorized: !INSECURE });

function responseBytes(response) {
  const contentLength = parseInt(response.headers?.['content-length'] || '', 10);
  if (Number.isFinite(contentLength) && contentLength >= 0) return contentLength;
  const data = response.data;
  if (data === undefined || data === null) return 0;
  if (Buffer.isBuffer(data)) return data.length;
  if (typeof data === 'string') return Buffer.byteLength(data);
  try {
    return Buffer.byteLength(JSON.stringify(data) || '');
  } catch {
    return 0;
  }
}

function classifyError(error) {
  const code = error.code || '';
  const message = error.message || '';
  if (code === 'ECONNABORTED' || /timeout/i.test(message)) return 'timeout';
  if (['ENOTFOUND', 'EAI_AGAIN'].includes(code)) return 'dns';
  if (code === 'ECONNREFUSED') return 'connection_refused';
  if (code === 'ECONNRESET') return 'connection_reset';
  if (/certificate|ssl|tls/i.test(`${code} ${message}`)) return 'tls';
  if (error.response) return 'http';
  return 'network';
}

async function makeRequest() {
  let attempt = 0;
  for (;;) {
    attempt += 1;
    const startTime = Date.now();
    try {
      const response = await axios({
        method: METHOD,
        url: SITE,
        headers: HEADERS,
        data: PAYLOAD,
        timeout: TIMEOUT_MS,
        httpAgent,
        httpsAgent,
        maxRedirects: FOLLOW_REDIRECTS ? 5 : 0,
        validateStatus: () => true,
      });
      const timeTaken = Date.now() - startTime;
      const status = response.status;
      const retryable = status === 429 || status >= 500;
      if (retryable && attempt <= RETRIES) {
        const delay = RETRY_DELAY_MS * 2 ** (attempt - 1);
        if (DETAILED_LOG) console.log(chalk.yellow(`Retrying request ${attempt}/${RETRIES} after ${delay}ms (status ${status})...`));
        await sleep(delay);
        continue;
      }
      return {
        timeTaken,
        status,
        success: status < 400,
        attempt,
        bytes: responseBytes(response),
        errorType: null,
        error: retryable && status >= 400 ? `HTTP ${status}` : null,
      };
    } catch (error) {
      const timeTaken = Date.now() - startTime;
      const errorType = classifyError(error);
      if (attempt <= RETRIES) {
        const delay = RETRY_DELAY_MS * 2 ** (attempt - 1);
        if (DETAILED_LOG) console.log(chalk.yellow(`Retrying request ${attempt}/${RETRIES} after ${delay}ms (${error.message})...`));
        await sleep(delay);
        continue;
      }
      if (DETAILED_LOG) {
        console.error(chalk.red(`Error: ${error.message} (attempt ${attempt}), Time Taken: ${timeTaken} ms`));
      }
      return {
        timeTaken,
        status: error.response?.status ?? null,
        success: false,
        attempt,
        bytes: 0,
        errorType,
        error: error.message,
      };
    }
  }
}

const startTimestamp = Date.now();

async function runLoadTest() {
  const results = [];
  const deadline = DURATION_MS ? startTimestamp + DURATION_MS : null;
  let nextIndex = 0;
  let generated = 0;
  let completed = 0;
  let lastProgressRender = 0;
  let progressRendered = false;

  function renderProgress() {
    if (QUIET || JSON_ONLY || DETAILED_LOG || !process.stdout.isTTY) return;
    const now = Date.now();
    if (now - lastProgressRender < 100) return;
    lastProgressRender = now;
    progressRendered = true;

    let bar;
    let label;
    if (deadline) {
      const elapsed = Math.min(now - startTimestamp, DURATION_MS);
      const pct = Math.min(100, (elapsed / DURATION_MS) * 100);
      const filled = Math.round((pct / 100) * 25);
      bar = '#'.repeat(filled) + '-'.repeat(25 - filled);
      label = `${completed} requests | ${(elapsed / 1000).toFixed(1)}s elapsed`;
    } else {
      const pct = NUM_REQUESTS ? (completed / NUM_REQUESTS) * 100 : 0;
      const filled = Math.round((pct / 100) * 25);
      bar = '#'.repeat(filled) + '-'.repeat(25 - filled);
      label = `${completed}/${NUM_REQUESTS} (${pct.toFixed(1)}%)`;
    }
    const elapsedSeconds = Math.max((now - startTimestamp) / 1000, 0.001);
    process.stdout.write(`\rProgress [${bar}] ${label} | ${(completed / elapsedSeconds).toFixed(1)} req/s`);
  }

  async function worker() {
    for (;;) {
      if (deadline && Date.now() >= deadline) break;
      let index;
      if (deadline) {
        index = generated;
        generated += 1;
      } else {
        index = nextIndex;
        nextIndex += 1;
        if (index >= NUM_REQUESTS) break;
      }

      const result = await makeRequest();
      completed += 1;
      results.push({
        index,
        elapsedMs: Date.now() - startTimestamp,
        timeTaken: result.timeTaken,
        status: result.status,
        success: result.success,
        attempt: result.attempt,
        bytes: result.bytes,
        errorType: result.errorType,
        error: result.error,
      });

      if (DETAILED_LOG) {
        const elapsedLabel = deadline
          ? `${completed} done`
          : `${completed}/${NUM_REQUESTS} (${((completed / NUM_REQUESTS) * 100).toFixed(1)}%)`;
        const statusLabel = result.status ? `status ${result.status}` : 'no response';
        console.log(
          `Progress: ${elapsedLabel} | Request ${index + 1}: ${result.timeTaken} ms, ${statusLabel}, attempt ${result.attempt}`,
        );
      } else {
        renderProgress();
      }

      if (THINK_TIME_MS > 0) await sleep(THINK_TIME_MS);
    }
  }

  await Promise.all(Array.from({ length: EFFECTIVE_CONCURRENCY }, () => worker()));

  if (progressRendered) process.stdout.write('\n');

  return {
    results,
    totalTime: Date.now() - startTimestamp,
    startTime: startTimestamp,
    endTime: Date.now(),
  };
}

function getEnvironmentDetails() {
  const hostname = os.hostname();
  const osType = `${os.type()} ${os.release()}`;
  const cpuInfo = os.cpus()[0]?.model || 'unknown';
  const memory = `${(os.totalmem() / (1024 * 1024 * 1024)).toFixed(2)} GB`;
  return {
    environmentDetails: `Hostname: ${hostname} | Operating System: ${osType} | CPU Model: ${cpuInfo} | Memory: ${memory}`,
    hostname,
    os: osType,
    cpu: cpuInfo,
    memory,
  };
}

// ---------------------------------------------------------------------------
// Statistics
// ---------------------------------------------------------------------------

function calculatePercentiles(data, percentiles = [50, 75, 90, 95, 99]) {
  const sorted = [...data].sort((a, b) => a - b);
  const results = {};
  percentiles.forEach((percentile) => {
    const index = Math.max(0, Math.ceil((percentile / 100) * sorted.length) - 1);
    results[percentile] = sorted.length ? (sorted[index] ?? 0) : 0;
  });
  return results;
}

function summarizeTimes(data) {
  if (!data.length) {
    return { minMs: 0, maxMs: 0, meanMs: 0, medianMs: 0, stddevMs: 0, percentiles: calculatePercentiles([]) };
  }
  const mean = data.reduce((sum, value) => sum + value, 0) / data.length;
  const variance = data.reduce((sum, value) => sum + (value - mean) ** 2, 0) / data.length;
  const percentiles = calculatePercentiles(data);
  return {
    minMs: Math.min(...data),
    maxMs: Math.max(...data),
    meanMs: Math.round(mean * 1000) / 1000,
    medianMs: percentiles[50],
    stddevMs: Math.round(Math.sqrt(variance) * 1000) / 1000,
    percentiles,
  };
}

const LATENCY_BUCKETS = [
  ['0–50ms', 0, 50],
  ['50–100ms', 50, 100],
  ['100–250ms', 100, 250],
  ['250–500ms', 250, 500],
  ['500ms–1s', 500, 1000],
  ['1–2.5s', 1000, 2500],
  ['2.5s+', 2500, Infinity],
];

function latencyHistogram(times) {
  return LATENCY_BUCKETS.map(([label, min, max]) => ({
    label,
    count: times.filter((time) => time >= min && time < max).length,
  }));
}

function summarizeResults(results) {
  const statusCodes = {};
  const statusClasses = { '1xx': 0, '2xx': 0, '3xx': 0, '4xx': 0, '5xx': 0 };
  const errorsByType = {};
  let bytesReceived = 0;
  let retriedRequests = 0;

  for (const result of results) {
    if (result.status) {
      statusCodes[result.status] = (statusCodes[result.status] || 0) + 1;
      const classKey = `${Math.floor(result.status / 100)}xx`;
      if (classKey in statusClasses) statusClasses[classKey] += 1;
      if (!result.success) errorsByType[`http_${result.status}`] = (errorsByType[`http_${result.status}`] || 0) + 1;
    } else if (result.errorType) {
      errorsByType[result.errorType] = (errorsByType[result.errorType] || 0) + 1;
    }
    bytesReceived += result.bytes || 0;
    if (result.attempt > 1) retriedRequests += 1;
  }

  const failedRequests = results.filter((result) => !result.success).length;
  return { statusCodes, statusClasses, errorsByType, bytesReceived, retriedRequests, failedRequests };
}

function evaluateThresholds({ thresholds: limits, statistics, errorRatePercent, failedRequests, assertionFailures }) {
  const failures = [];
  const checks = [
    ['p50', statistics.percentiles[50]],
    ['p75', statistics.percentiles[75]],
    ['p90', statistics.percentiles[90]],
    ['p95', statistics.percentiles[95]],
    ['p99', statistics.percentiles[99]],
    ['avgMs', statistics.meanMs],
    ['errorRate', errorRatePercent],
    ['failedRequests', failedRequests],
  ];
  for (const [check, actual] of checks) {
    const limit = limits[check];
    if (limit !== undefined && actual > limit) {
      failures.push({
        check,
        limit,
        actual: Math.round(actual * 1000) / 1000,
        message: `${check} ${Math.round(actual * 1000) / 1000} exceeds limit ${limit}${check === 'errorRate' ? '%' : ''}`,
      });
    }
  }
  if (EXPECTED_STATUS !== null && assertionFailures > 0) {
    failures.push({
      check: 'expectedStatus',
      limit: EXPECTED_STATUS,
      actual: assertionFailures,
      message: `${assertionFailures} response(s) did not return status ${EXPECTED_STATUS}`,
    });
  }
  return { limits, passed: failures.length === 0, failures };
}

function buildComparison(current, previous) {
  if (!previous) return null;
  const prevTotalSeconds = previous.totalTimeSeconds || 0;
  const prevCompleted = previous.completedRequests ?? previous.requests ?? 0;
  const prevRps = previous.requestsPerSecond ?? (prevTotalSeconds > 0 ? prevCompleted / prevTotalSeconds : 0);
  const prevErrorRate = previous.errorRatePercent ?? (prevCompleted > 0 ? ((previous.failedRequests || 0) / prevCompleted) * 100 : 0);
  const prevAvgMs = previous.statistics?.meanMs ?? ((previous.averageTimeSeconds || 0) * 1000);
  const prevP95 = previous.percentiles?.[95] ?? previous.percentiles?.p95 ?? 0;

  const metric = (currentValue, previousValue) => ({
    previous: Math.round(previousValue * 1000) / 1000,
    current: Math.round(currentValue * 1000) / 1000,
    changePercent: (() => {
      const change = percentChange(currentValue, previousValue);
      return change === null ? null : Math.round(change * 100) / 100;
    })(),
  });

  return {
    comparedTo: previousReportPath,
    comparedUrl: previous.url,
    metrics: {
      avgMs: metric(current.statistics.meanMs, prevAvgMs),
      p95Ms: metric(current.statistics.percentiles[95], prevP95),
      requestsPerSecond: metric(current.requestsPerSecond, prevRps),
      errorRatePercent: metric(current.errorRatePercent, prevErrorRate),
    },
  };
}

// ---------------------------------------------------------------------------
// Speed test (optional; streams to a temp file and always cleans up)
// ---------------------------------------------------------------------------

async function measureDownloadSpeed(url) {
  const filePath = path.join(os.tmpdir(), `loadstorm-speed-${process.pid}-${Date.now()}.tmp`);
  const startTime = Date.now();
  try {
    const response = await axios({ url, method: 'GET', responseType: 'stream', timeout: 30000 });
    await pipeline(response.data, fs.createWriteStream(filePath));
    const durationSeconds = Math.max((Date.now() - startTime) / 1000, 0.001);
    const fileSize = fs.statSync(filePath).size;
    return (fileSize / durationSeconds / (1024 * 1024)).toFixed(2);
  } finally {
    try {
      fs.unlinkSync(filePath);
    } catch {
      // Temp file may not exist if the download never started.
    }
  }
}

async function runSpeedTest() {
  try {
    const downloadSpeedMbps = await measureDownloadSpeed(SPEED_TEST_URL);
    return `Download Speed: ${downloadSpeedMbps} Mbps`;
  } catch (error) {
    return `Error during speed test: ${error.message}`;
  }
}

// ---------------------------------------------------------------------------
// Report rendering (JSON / CSV / HTML) and terminal summary
// ---------------------------------------------------------------------------

function csvEscape(value) {
  const text = String(value ?? '');
  return /[",\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

function buildCsv(results) {
  const header = 'index,elapsedMs,timeMs,status,success,attempt,bytes,errorType,error';
  const rows = [...results]
    .sort((a, b) => a.index - b.index)
    .map((result) => [
      result.index,
      result.elapsedMs,
      result.timeTaken,
      result.status ?? '',
      result.success,
      result.attempt,
      result.bytes,
      result.errorType ?? '',
      result.error ?? '',
    ].map(csvEscape).join(','));
  return [header, ...rows].join('\n') + '\n';
}

function buildHtmlReport(report, results) {
  const times = results.map((result) => result.timeTaken);
  const histogram = latencyHistogram(times);
  const maxBucket = Math.max(...histogram.map((bucket) => bucket.count), 1);
  const maxPercentile = Math.max(report.statistics.percentiles[99], 1);
  const pctBar = (value) => Math.max(2, Math.min(100, (value / maxPercentile) * 100)).toFixed(1);

  const histogramSvg = histogram.map((bucket, i) => {
    const width = 640;
    const rowHeight = 26;
    const barWidth = Math.max(0, (bucket.count / maxBucket) * 440);
    const y = i * rowHeight;
    return `<g>
      <text x="0" y="${y + 16}" font-size="12" fill="#334155">${escapeHtml(bucket.label)}</text>
      <rect x="110" y="${y + 4}" width="${barWidth.toFixed(1)}" height="16" rx="3" fill="#2563eb"></rect>
      <text x="${(118 + barWidth).toFixed(1)}" y="${y + 16}" font-size="12" fill="#334155">${bucket.count}</text>
    </g>`;
  }).join('\n');

  const statusRows = Object.entries(report.statusCodes)
    .sort(([a], [b]) => Number(a) - Number(b))
    .map(([code, count]) => `<tr><td>${escapeHtml(code)}</td><td>${count} (${formatPercent((count / Math.max(report.completedRequests, 1)) * 100)})</td></tr>`)
    .join('\n') || '<tr><td colspan="2">No HTTP responses received</td></tr>';

  const errorRows = Object.entries(report.errorsByType)
    .map(([type, count]) => `<tr><td>${escapeHtml(type)}</td><td>${count}</td></tr>`)
    .join('\n') || '<tr><td colspan="2">None</td></tr>';

  const thresholdRows = report.thresholds.failures.length
    ? report.thresholds.failures
      .map((failure) => `<tr><td>${escapeHtml(failure.check)}</td><td>${escapeHtml(failure.limit)}</td><td>${escapeHtml(failure.actual)}</td><td>${escapeHtml(failure.message)}</td></tr>`)
      .join('\n')
    : '<tr><td colspan="4">All thresholds passed</td></tr>';

  const comparisonRows = report.comparison
    ? Object.entries(report.comparison.metrics)
      .map(([name, m]) => `<tr><td>${escapeHtml(name)}</td><td>${escapeHtml(m.previous)}</td><td>${escapeHtml(m.current)}</td><td>${m.changePercent === null ? 'n/a' : `${m.changePercent}%`}</td></tr>`)
      .join('\n')
    : '<tr><td colspan="4">No previous report supplied (--compare)</td></tr>';

  const stats = report.statistics;
  const row = (label, value) => `<tr><th>${escapeHtml(label)}</th><td>${escapeHtml(value)}</td></tr>`;

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>LoadStorm Report — ${escapeHtml(report.url)}</title>
<style>
  body{font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif;margin:2rem auto;max-width:900px;padding:0 1rem;color:#0f172a;background:#f8fafc}
  h1{font-size:1.5rem} h2{font-size:1.1rem;margin-top:2rem}
  table{border-collapse:collapse;width:100%;background:#fff}
  th,td{border:1px solid #e2e8f0;padding:.45rem .6rem;text-align:left;font-size:.92rem}
  th{background:#f1f5f9;width:220px}
  .pass{color:#15803d;font-weight:700}.fail{color:#b91c1c;font-weight:700}
  .card{background:#fff;border:1px solid #e2e8f0;border-radius:8px;padding:1rem;margin-top:1rem}
  .bar-row{display:flex;align-items:center;gap:.5rem;font-size:.85rem;margin:.2rem 0}
  .bar{height:12px;background:#2563eb;border-radius:3px}
  code{background:#e2e8f0;padding:.1rem .3rem;border-radius:4px}
</style>
</head>
<body>
<h1>LoadStorm Report</h1>
<p>Generated by LoadStorm ${escapeHtml(report.version)} at ${escapeHtml(report.timestamp)}.
Thresholds: <span class="${report.thresholds.passed ? 'pass' : 'fail'}">${report.thresholds.passed ? 'PASS' : 'FAIL'}</span></p>
<div class="card">
<table>
  ${row('URL', report.url)}
  ${row('Mode', report.mode)}
  ${row('Completed requests', report.completedRequests)}
  ${row('Failed requests', report.failedRequests)}
  ${row('Error rate', `${report.errorRatePercent}%`)}
  ${row('Concurrency', report.concurrency)}
  ${row('Method', report.method)}
  ${row('Total time', `${report.totalTimeSeconds}s`)}
  ${row('Throughput', `${report.requestsPerSecond} req/s`)}
  ${row('Bytes received', report.bytesReceived)}
  ${row('Min / Median (p50) / Mean / Max (ms)', `${stats.minMs} / ${stats.medianMs} / ${stats.meanMs} / ${stats.maxMs}`)}
  ${row('Std deviation (ms)', stats.stddevMs)}
  ${row('Speed report', report.speedReport)}
</table>
</div>

<h2>Percentiles</h2>
<div class="card">
${[50, 75, 90, 95, 99].map((p) => `<div class="bar-row"><span style="width:90px">p${p}: ${stats.percentiles[p]}ms</span><div class="bar" style="width:${pctBar(stats.percentiles[p])}%"></div></div>`).join('\n')}
</div>

<h2>Latency histogram</h2>
<div class="card">
<svg viewBox="0 0 640 ${histogram.length * 26 + 8}" width="100%" role="img" aria-label="Latency histogram">${histogramSvg}</svg>
</div>

<h2>Status codes</h2>
<div class="card"><table><tr><th>Status</th><th>Count</th></tr>${statusRows}</table></div>

<h2>Errors</h2>
<div class="card"><table><tr><th>Type</th><th>Count</th></tr>${errorRows}</table></div>

<h2>Thresholds</h2>
<div class="card"><table><tr><th>Check</th><th>Limit</th><th>Actual</th><th>Message</th></tr>${thresholdRows}</table></div>

<h2>Comparison with previous run</h2>
<div class="card"><table><tr><th>Metric</th><th>Previous</th><th>Current</th><th>Change</th></tr>${comparisonRows}</table></div>

<p>System: ${escapeHtml(report.system.environmentDetails)}</p>
<p>Per-request timings are available in the accompanying CSV report (same timestamp).</p>
</body>
</html>
`;
}

function buildReportFilePaths() {
  const stamp = Date.now();
  const stem = `loadstorm-report-${stamp}`;
  const paths = {};
  for (const format of REPORT_FORMATS) {
    paths[format] = path.join(REPORT_DIR, `${stem}.${format}`);
  }
  return paths;
}

async function writeReports(report, results, filePaths) {
  if (!SAVE_REPORT) return [];
  fs.mkdirSync(REPORT_DIR, { recursive: true });
  const written = [];
  for (const format of REPORT_FORMATS) {
    const filePath = filePaths[format];
    if (format === 'json') {
      fs.writeFileSync(filePath, JSON.stringify(report, null, 2), 'utf-8');
    } else if (format === 'csv') {
      fs.writeFileSync(filePath, buildCsv(results), 'utf-8');
    } else if (format === 'html') {
      fs.writeFileSync(filePath, buildHtmlReport(report, results), 'utf-8');
    }
    written.push(filePath);
    log(`Saved report to ${filePath}`);
  }
  return written;
}

function printTextReport(report) {
  if (QUIET || JSON_ONLY) return;
  const lines = [];
  const add = (label, value) => lines.push(` ${label.padEnd(24)}│ ${value}`);
  const separator = '────────────────────────┬──────────────────────────────────────────────────────';

  add('URL', report.url);
  add('Mode', report.mode === 'duration' ? `duration (${report.durationMs}ms)` : 'fixed requests');
  add('Planned Requests', report.plannedRequests ?? 'until duration ends');
  add('Completed Requests', report.completedRequests);
  add('Concurrency Level', report.concurrency);
  add('Method', report.method);
  add('Timeout (ms)', report.timeoutMs);
  add('Retries', report.retries);
  add('Retry Delay (ms)', report.retryDelayMs);
  add('Failed Requests', report.failedRequests);
  add('Error Rate', `${report.errorRatePercent}%`);
  add('Start Time', new Date(report.startTimeMs).toLocaleString());
  add('End Time', new Date(report.endTimeMs).toLocaleString());
  add('Total Time', `${report.totalTimeSeconds} seconds`);
  add('Throughput', `${report.requestsPerSecond} req/s`);
  add('Average Response Time', `${report.averageTimeSeconds} seconds`);
  add('Min Response Time', `${report.statistics.minMs} ms`);
  add('Median (p50)', `${report.statistics.percentiles[50]} ms`);
  add('90th Percentile', `${report.statistics.percentiles[90]} ms`);
  add('95th Percentile', `${report.statistics.percentiles[95]} ms`);
  add('99th Percentile', `${report.statistics.percentiles[99]} ms`);
  add('Std Deviation', `${report.statistics.stddevMs} ms`);
  const statusSummary = Object.entries(report.statusCodes)
    .sort(([a], [b]) => Number(a) - Number(b))
    .map(([code, count]) => `${code}×${count}`)
    .join(', ') || 'no HTTP responses';
  add('Status Codes', statusSummary);
  add('Bytes Received', report.bytesReceived);
  if (report.speedTest) add('Speed Report', report.speedReport);
  add('Thresholds', report.thresholds.passed ? 'PASS' : `FAIL (${report.thresholds.failures.length} check(s) breached)`);
  if (report.comparison) {
    const p95 = report.comparison.metrics.p95Ms;
    add('p95 vs Previous', p95.changePercent === null ? 'n/a (previous was 0)' : `${p95.previous}ms → ${p95.current}ms (${p95.changePercent}%)`);
  }
  add('System Details', report.system.environmentDetails);

  console.log(separator);
  console.log(' Metric                  │ Value');
  console.log(separator);
  console.log(lines.join('\n'));
  console.log(separator);
}

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------

async function main() {
  log('Welcome to LoadStorm! Starting load testing...');
  const targetLabel = MODE === 'duration'
    ? `Running load test for ${reportDurationLabel(DURATION_MS)} with concurrency ${EFFECTIVE_CONCURRENCY} for ${SITE}`
    : `Running ${NUM_REQUESTS} requests with concurrency ${EFFECTIVE_CONCURRENCY} for ${SITE}`;
  log(chalk.bold(targetLabel));

  const { results, totalTime, startTime, endTime } = await runLoadTest();
  const speedReport = SPEED_TEST ? await runSpeedTest() : 'Speed test disabled';

  const summary = summarizeResults(results);
  const times = results.map((result) => result.timeTaken);
  const statistics = summarizeTimes(times);
  const totalTimeSeconds = totalTime / 1000;
  const completedRequests = results.length;
  const errorRatePercent = completedRequests ? Math.round((summary.failedRequests / completedRequests) * 10000) / 100 : 0;
  const requestsPerSecond = totalTimeSeconds > 0
    ? Math.round((completedRequests / totalTimeSeconds) * 1000) / 1000
    : 0;
  const assertionFailures = EXPECTED_STATUS !== null
    ? results.filter((result) => result.status !== EXPECTED_STATUS).length
    : 0;
  const thresholdResult = evaluateThresholds({
    thresholds,
    statistics,
    errorRatePercent,
    failedRequests: summary.failedRequests,
    assertionFailures,
  });

  const filePaths = buildReportFilePaths();

  const report = {
    tool: 'loadstorm',
    version: VERSION,
    url: SITE,
    mode: MODE,
    requests: NUM_REQUESTS ?? completedRequests,
    plannedRequests: NUM_REQUESTS,
    durationMs: DURATION_MS,
    concurrency: EFFECTIVE_CONCURRENCY,
    requestedConcurrency: CONCURRENCY,
    method: METHOD,
    timeoutMs: TIMEOUT_MS,
    retries: RETRIES,
    retryDelayMs: RETRY_DELAY_MS,
    retriedRequests: summary.retriedRequests,
    detailedLog: DETAILED_LOG,
    speedTest: SPEED_TEST,
    followRedirects: FOLLOW_REDIRECTS,
    insecure: INSECURE,
    thinkTimeMs: THINK_TIME_MS,
    failedRequests: summary.failedRequests,
    successfulRequests: completedRequests - summary.failedRequests,
    completedRequests,
    errorRatePercent,
    statusCodes: summary.statusCodes,
    statusClasses: summary.statusClasses,
    errorsByType: summary.errorsByType,
    bytesReceived: summary.bytesReceived,
    requestsPerSecond,
    totalTimeSeconds: Math.round(totalTimeSeconds * 1000) / 1000,
    totalTimeMs: totalTime,
    startTimeMs: startTime,
    endTimeMs: endTime,
    averageTimeSeconds: Math.round((statistics.meanMs / 1000) * 1000) / 1000,
    statistics,
    percentiles: statistics.percentiles,
    thresholds: thresholdResult,
    expectedStatus: EXPECTED_STATUS,
    assertionFailures,
    comparison: null,
    reportFiles: Object.values(filePaths).map((filePath) => path.basename(filePath)),
    system: getEnvironmentDetails(),
    speedReport,
    timestamp: new Date().toISOString(),
  };
  report.comparison = buildComparison(report, previousReport);

  log('');
  if (!QUIET && !JSON_ONLY) {
    console.log(chalk.bgGreen.bold(thresholdResult.passed ? 'Load test completed successfully!' : 'Load test completed with threshold failures!'));
    console.log(chalk.cyan.bold('\n\n📊 REPORT'));
  }
  printTextReport(report);

  if (!QUIET) {
    console.log('REPORT_JSON_START');
    console.log(JSON.stringify(report));
    console.log('REPORT_JSON_END');
  } else if (JSON_ONLY) {
    console.log('REPORT_JSON_START');
    console.log(JSON.stringify(report));
    console.log('REPORT_JSON_END');
  }

  if (!QUIET && !JSON_ONLY) {
    console.log(`Thanks for using LoadStorm by ${chalk.bold('Mahesh Thorat')}`);
    console.log('If you find LoadStorm useful, consider donating: https://buymeacoffee.com/maheshmthorat');
  }

  await writeReports(report, results, filePaths);

  if (!thresholdResult.passed) {
    if (!QUIET && !JSON_ONLY) {
      console.error(chalk.red.bold('\nThreshold failures:'));
      for (const failure of thresholdResult.failures) console.error(chalk.red(`  ✗ ${failure.message}`));
    } else {
      console.error(chalk.red(`Threshold failures: ${thresholdResult.failures.map((failure) => failure.message).join('; ')}`));
    }
    process.exit(2);
  }

  process.exit(0);
}

function reportDurationLabel(durationMs) {
  if (durationMs % (60 * 1000) === 0) return `${durationMs / (60 * 1000)}m`;
  if (durationMs % 1000 === 0) return `${durationMs / 1000}s`;
  return `${durationMs}ms`;
}

main().catch((error) => {
  console.error(chalk.red(`Load test failed: ${error.message}`));
  process.exit(1);
});
