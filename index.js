#!/usr/bin/env node
import axios from 'axios';
import chalk from 'chalk';
import os from 'os';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

console.log('Welcome to LoadStorm! Starting load testing...');

const args = process.argv.slice(2);
const getArg = (name) => {
  const match = args.find((arg) => arg.startsWith(`${name}=`));
  return match ? match.slice(name.length + 1) : null;
};

const site = getArg('--site');
const requestsArg = getArg('--requests');
const concurrencyArg = getArg('--concurrency');
const headersArg = getArg('--headers');
const methodArg = getArg('--method');
const payloadArg = getArg('--payload');
const detailedLogArg = getArg('--detailed-log');
const authArg = getArg('--auth');
const retriesArg = getArg('--retries');
const retryDelayArg = getArg('--retry-delay');
const speedTestArg = getArg('--speed-test');
const saveReportArg = getArg('--save-report');

const detailedLog = detailedLogArg === 'true';
const speedTest = speedTestArg === 'true';
const saveReport = saveReportArg !== 'false';

if (!site || !requestsArg || !concurrencyArg) {
  console.error(chalk.red('Error: --site, --requests, and --concurrency options are required'));
  process.exit(1);
}

const URL = site;
const NUM_REQUESTS = parseInt(requestsArg, 10);
const CONCURRENCY = parseInt(concurrencyArg, 10);
const RETRIES = retriesArg ? parseInt(retriesArg, 10) : 0;
const RETRY_DELAY_MS = retryDelayArg ? parseInt(retryDelayArg, 10) : 1000;

let HEADERS = {};
let PAYLOAD = null;

try {
  if (headersArg) {
    HEADERS = JSON.parse(headersArg);
    if (typeof HEADERS !== 'object' || Array.isArray(HEADERS)) {
      throw new Error('Headers must be a JSON object');
    }
  }
  if (payloadArg) {
    PAYLOAD = JSON.parse(payloadArg);
  }
} catch (error) {
  console.error(chalk.red(`Error parsing JSON arguments: ${error.message}`));
  process.exit(1);
}

const METHOD = methodArg ? methodArg.toUpperCase() : 'GET';

if (authArg) {
  if (authArg.startsWith('Bearer ') || authArg.startsWith('Basic ')) {
    HEADERS.Authorization = authArg;
  } else if (authArg.includes(':')) {
    HEADERS.Authorization = `Basic ${Buffer.from(authArg).toString('base64')}`;
  } else {
    HEADERS.Authorization = `Bearer ${authArg}`;
  }
}

if (isNaN(NUM_REQUESTS) || isNaN(CONCURRENCY)) {
  console.error(chalk.red('Error: --requests and --concurrency options must be numbers'));
  process.exit(1);
}

if (NUM_REQUESTS < 1 || CONCURRENCY < 1) {
  console.error(chalk.red('Error: requests and concurrency must be at least 1'));
  process.exit(1);
}

if (NUM_REQUESTS > 1000 || CONCURRENCY > 10) {
  console.error(chalk.red('Error: Invalid Request! Request limits are 1000 requests and concurrency 10.'));
  process.exit(1);
}

if (RETRIES < 0 || RETRY_DELAY_MS < 0) {
  console.error(chalk.red('Error: retries and retry-delay must be positive numbers'));
  process.exit(1);
}

const reportFileName = `loadstorm-report-${Date.now()}.json`;
const reportFilePath = path.join(__dirname, 'reports', reportFileName);

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function makeRequest(attempt = 1) {
  const startTime = Date.now();
  try {
    await axios({
      method: METHOD,
      url: URL,
      headers: HEADERS,
      data: PAYLOAD,
      timeout: 30000,
      validateStatus: () => true,
    });
    const endTime = Date.now();
    return { timeTaken: endTime - startTime, success: true, attempt };
  } catch (error) {
    const endTime = Date.now();
    const timeTaken = endTime - startTime;
    const message = `${error.message} (attempt ${attempt})`;
    if (detailedLog) {
      console.error(chalk.red(`Error: ${message}, Time Taken: ${timeTaken} ms`));
    }

    if (attempt <= RETRIES) {
      const delay = RETRY_DELAY_MS * attempt;
      if (detailedLog) {
        console.log(chalk.yellow(`Retrying request ${attempt}/${RETRIES} after ${delay}ms...`));
      }
      await sleep(delay);
      return makeRequest(attempt + 1);
    }

    return { timeTaken, success: false, attempt };
  }
}

async function runLoadTest() {
  const responseTimes = [];
  let failedRequests = 0;
  let completedRequests = 0;
  const startTime = Date.now();

  console.log(chalk.bold(`Running ${NUM_REQUESTS} requests with concurrency ${CONCURRENCY} for ${URL}`));

  const queue = [];

  for (let i = 0; i < NUM_REQUESTS; i += 1) {
    queue.push(
      makeRequest().then(({ timeTaken, success, attempt }) => {
        responseTimes.push(timeTaken);
        completedRequests += 1;
        if (!success) {
          failedRequests += 1;
        }
        if (detailedLog) {
          const progress = ((completedRequests / NUM_REQUESTS) * 100).toFixed(1);
          console.log(`Progress: ${completedRequests}/${NUM_REQUESTS} (${progress}%) | ` + `Request ${completedRequests}: ${timeTaken} ms (attempt ${attempt})`);
        }
      })
    );

    if (queue.length >= CONCURRENCY) {
      await Promise.all(queue);
      queue.length = 0;
    }
  }

  if (queue.length > 0) {
    await Promise.all(queue);
  }

  const endTime = Date.now();
  const totalTime = endTime - startTime;
  console.log('\n');
  console.log(chalk.bgGreen.bold('Load test completed successfully!'));
  console.log(chalk.cyan.bold('\n\n📊 REPORT'));

  return { responseTimes, totalTime, startTime, endTime, failedRequests };
}

function getEnvironmentDetails() {
  const hostname = os.hostname();
  const osType = `${os.type()} ${os.release()}`;
  const cpuInfo = os.cpus()[0].model;
  const memory = `${(os.totalmem() / (1024 * 1024 * 1024)).toFixed(2)} GB`;
  return `Hostname: ${hostname} | Operating System: ${osType} | CPU Model: ${cpuInfo} | Memory: ${memory}`;
}

const environmentDetails = getEnvironmentDetails();

async function measureDownloadSpeed(url) {
  const startTime = Date.now();
  const response = await axios({
    url,
    method: 'GET',
    responseType: 'stream',
    timeout: 30000,
  });

  const filePath = path.join(__dirname, 'download.tmp');
  const writer = fs.createWriteStream(filePath);
  response.data.pipe(writer);

  return new Promise((resolve, reject) => {
    writer.on('finish', () => {
      const endTime = Date.now();
      const duration = endTime - startTime;
      const fileSize = fs.statSync(filePath).size;
      const speedMbps = (fileSize / (duration / 1000) / (1024 * 1024)).toFixed(2);
      fs.unlinkSync(filePath);
      resolve(speedMbps);
    });
    writer.on('error', reject);
  });
}

async function runSpeedTest() {
  try {
    const url = 'https://drive.usercontent.google.com/download?id=14y5fwbMvHiSgiHABPCMx1HC8XHXpChYV&export=download&authuser=0';
    const downloadSpeedMbps = await measureDownloadSpeed(url);
    return `Download Speed: ${downloadSpeedMbps} Mbps`;
  } catch (error) {
    return `Error during speed test: ${error.message}`;
  }
}

function calculatePercentiles(data, percentiles) {
  const sorted = [...data].sort((a, b) => a - b);
  const results = {};
  percentiles.forEach((percentile) => {
    const index = Math.max(0, Math.ceil((percentile / 100) * sorted.length) - 1);
    results[percentile] = sorted[index] ?? 0;
  });
  return results;
}

async function writeReportToFile(report) {
  try {
    if (!fs.existsSync(path.join(__dirname, 'reports'))) {
      fs.mkdirSync(path.join(__dirname, 'reports'), { recursive: true });
    }
    fs.writeFileSync(reportFilePath, JSON.stringify(report, null, 2), 'utf-8');
    console.log(`Saved report to ${reportFilePath}`);
  } catch (error) {
    console.error(chalk.red(`Unable to save report: ${error.message}`));
  }
}

runLoadTest()
  .then(async ({ responseTimes, totalTime, startTime, endTime, failedRequests }) => {
    const speedReport = speedTest ? await runSpeedTest() : 'Speed test disabled';
    const totalTimeSeconds = (totalTime / 1000).toFixed(2);
    const totalTimeMs = responseTimes.reduce((sum, time) => sum + time, 0);
    const averageTime = responseTimes.length ? totalTimeMs / responseTimes.length / 1000 : 0;
    const percentiles = calculatePercentiles(responseTimes, [90, 95, 99]);

    const report = {
      url: URL,
      requests: NUM_REQUESTS,
      concurrency: CONCURRENCY,
      method: METHOD,
      retries: RETRIES,
      retryDelayMs: RETRY_DELAY_MS,
      detailedLog,
      speedTest,
      failedRequests,
      completedRequests: responseTimes.length,
      totalTimeSeconds: parseFloat(totalTimeSeconds),
      averageTimeSeconds: parseFloat(averageTime.toFixed(3)),
      percentiles,
      system: {
        environmentDetails,
      },
      speedReport,
      timestamp: new Date().toISOString(),
    };

    const reportText = `\n───────────────────────┬──────────────────────────────────────────────────────\n Metric                │ Value\n───────────────────────┼──────────────────────────────────────────────────────\n URL                   │ ${URL}\n Number of Requests    │ ${NUM_REQUESTS}\n Concurrency Level     │ ${CONCURRENCY}\n Method                │ ${METHOD}\n Retries              │ ${RETRIES}\n Retry Delay (ms)      │ ${RETRY_DELAY_MS}\n Failed Requests       │ ${failedRequests}\n Start Time            │ ${new Date(startTime).toLocaleString()}\n End Time              │ ${new Date(endTime).toLocaleString()}\n Total Time            │ ${totalTimeSeconds} seconds\n Average Response Time │ ${averageTime.toFixed(3)} seconds\n 90th Percentile       │ ${percentiles[90]} ms\n 95th Percentile       │ ${percentiles[95]} ms\n 99th Percentile       │ ${percentiles[99]} ms\n ${speedReport ? `Speed Report          │ ${speedReport}` : ''}\n───────────────────────┼──────────────────────────────────────────────────────\n System Details        │ ${environmentDetails}\n───────────────────────┴──────────────────────────────────────────────────────\n`;

    console.log(reportText.trim());
    console.log('REPORT_JSON_START');
    console.log(JSON.stringify(report));
    console.log('REPORT_JSON_END');
    console.log(`Thanks for using LoadStorm by ${chalk.bold('Mahesh Thorat')}`);
    console.log('If you find LoadStorm useful, consider donating: https://buymeacoffee.com/maheshmthorat');

    if (saveReport) {
      await writeReportToFile(report);
    }
    process.exit(0);
  })
  .catch((error) => {
    console.error(chalk.red(`Load test failed: ${error.message}`));
    process.exit(1);
  });
