#!/usr/bin/env node
// Receives the telemetry one pipeline stage's Claude Code session sends and
// writes it to a file, one OTLP/JSON export per line -- the format
// harness-telemetry-reporting reads. Started in the background by
// .github/actions/start-telemetry; it ends with the job's runner.
//
// Usage: node scripts/otlp-receiver.js <output.jsonl> [port]

'use strict';

const fs = require('fs');
const http = require('http');
const path = require('path');

function createReceiver(outPath) {
  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  return http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (chunk) => chunks.push(chunk));
    req.on('end', () => {
      if (req.method === 'POST' && req.url === '/v1/logs') {
        try {
          // Re-serialized so an export can never span more than one line.
          fs.appendFileSync(outPath, JSON.stringify(JSON.parse(Buffer.concat(chunks).toString('utf8'))) + '\n');
        } catch (err) {
          console.error(`Dropped an unreadable export: ${err.message}`);
          res.writeHead(400).end();
          return;
        }
      }
      res.writeHead(200, { 'content-type': 'application/json' }).end('{}');
    });
  });
}

if (require.main === module) {
  const [outPath, port = '4318'] = process.argv.slice(2);
  if (!outPath) {
    console.error('Usage: node scripts/otlp-receiver.js <output.jsonl> [port]');
    process.exit(1);
  }
  createReceiver(outPath).listen(Number(port), '127.0.0.1');
}

module.exports = { createReceiver };
