# LoadStorm

LoadStorm is a powerful command-line interface (CLI) tool crafted to stress-test web pages by executing concurrent requests. It empowers developers and QA teams to evaluate website performance under heavy loads, pinpointing potential bottlenecks and ensuring optimal user experience.

[![npm version](https://img.shields.io/badge/npm-v2.0.0-blue?logo=nodedotjs&logoColor=white)](https://www.npmjs.com/package/loadstorm)
[![github](https://img.shields.io/badge/-Repository-black?logo=github)](https://github.com/maheshmthorat/loadstorm)
[![install size](https://img.shields.io/badge/install%20size-17%20kB-green?logo=files&logoColor=white)](https://www.npmjs.com/package/loadstorm)
[![author](https://img.shields.io/badge/author-Mahesh%20Thorat-purple)](https://maheshthorat.web.app/)

## 🚀 Live Playground

Explore LoadStorm instantly without installing anything!

[![Open LoadStorm Playground](https://img.shields.io/badge/Try%20Now-Playground-blueviolet?style=for-the-badge&logo=vercel&logoColor=white)](https://loadstorm.vercel.app)

> 🔍 Run stress tests right in your browser. Perfect for demos, quick experiments, or getting a feel for LoadStorm’s power.

## Description

LoadStorm is designed to simulate high traffic scenarios on websites, allowing users to measure response times, evaluate performance metrics, and analyze system details under load conditions.

## Features

- **Concurrent Requests**: Simulate multiple requests to a website concurrently.
- **Performance Metrics**: Measure response times and provide performance statistics.
- **Customizable**: Configure the number of requests and the level of concurrency.
- **Internet Speed**: Measure download speed during testing.
- **System Details**: Display host information, operating system, CPU model, and memory.

## Installation

Install the project dependencies locally before running LoadStorm:

```bash
npm install
```

Then run LoadStorm directly from the repository:

```bash
node index.js --site=https://your-domain.com --requests=20 --concurrency=5 --detailed-log=true
```

If you prefer `npx` and have the package available, this also works:

```bash
npx loadstorm --site=https://your-domain.com --requests=20 --concurrency=5 --detailed-log=true
```

## Usage

LoadStorm can be run from the command line with various options.

```bash
node index.js --site=https://your-domain.com --requests=20 --concurrency=5 --detailed-log=true
```

### Options

#### `--site` (required): The URL of the site to test.

```bash
--site=https://your-domain.com
```

#### `--requests` (required): The number of requests to generate.

```bash
--requests=50
```

#### `--concurrency` (required): The number of concurrent requests to make.

```bash
--concurrency=10
```

#### `--detailed-log` (optional): Enable detailed logging of request times. Default is `false`.

```bash
--detailed-log=true
```

#### `--headers` (optional): Custom headers in JSON format for the requests.

```bash
--headers='{\"Authorization\":\"Bearer token\"}'
```

#### `--method` (optional): HTTP method for the requests. Default is `GET`.

```bash
--method=POST
```

#### `--payload` (optional): Payload data for POST, PUT, and DELETE requests.

```bash
--payload='{\"key\":\"value\"}'
```

## Example Command

```bash
node index.js --site=https://your-domain.com --requests=50 --concurrency=10 --headers='{"Authorization":"Bearer token"}' --method=POST --payload='{"key":"value"}'
```

## Example Output

```plaintext
Welcome to LoadStorm! Starting load testing...
Running 50 requests with concurrency 10 for https://your-domain.com

Load test completed successfully!
📊 REPORT
───────────────────────┬──────────────────────────────────────────────────────
 Metric                │ Value
───────────────────────┼──────────────────────────────────────────────────────
 URL                   │ https://your-domain.com
 Number of Requests    │ 50
 Concurrency Level     │ 10
 Method                │ POST
 Retries               │ 0
 Retry Delay (ms)      │ 1000
 Failed Requests       │ 0
 Start Time            │ 5/27/2026, 3:45:12 PM
 End Time              │ 5/27/2026, 3:45:15 PM
 Total Time            │ 3.02 seconds
 Average Response Time │ 0.071 seconds
 90th Percentile       │ 120 ms
 95th Percentile       │ 130 ms
 99th Percentile       │ 150 ms
 Speed Report          │ Download Speed: 23.45 Mbps
───────────────────────┼──────────────────────────────────────────────────────
 System Details        │ Hostname: your-hostname | Operating System: ... | CPU Model: ... | Memory: ...
───────────────────────┴──────────────────────────────────────────────────────
REPORT_JSON_START
{"url":"https://your-domain.com","requests":50,...}
REPORT_JSON_END
Thanks for using LoadStorm by Mahesh Thorat
If you find LoadStorm useful, consider donating: https://buymeacoffee.com/maheshmthorat
Saved report to reports/loadstorm-report-<timestamp>.json
```

## Donate

Would you like to support the advancement of this plugin?
[Donate to this plugin](https://buymeacoffee.com/maheshmthorat)

## Contributing

Contributions are welcome! Please open an issue or submit a pull request for any bugs or enhancements.

## License

[MIT](LICENSE)

## Author

Mahesh Thorat

#### If you find LoadStorm useful, consider donating: https://buymeacoffee.com/maheshmthorat
