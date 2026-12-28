'use strict';
// Minimal VLESS-over-WebSocket client for local verification only.
// Usage: node test-client.js [ws://localhost:8080/ws] [uuid]
const WebSocket = require('ws');

const url = process.argv[2] || 'ws://localhost:8080/ws';
const uuid = (process.argv[3] || '4907443b-cead-413d-adfd-d5b32e6021fa').replace(/-/g, '');

const targetHost = process.argv[4] || 'example.com';
const targetPort = parseInt(process.argv[5] || '80', 10);
const isIPv4 = /^\d+\.\d+\.\d+\.\d+$/.test(targetHost);

const header = Buffer.concat([
  Buffer.from([0]), // version
  Buffer.from(uuid, 'hex'), // 16-byte UUID
  Buffer.from([0]), // addons length
  Buffer.from([1]), // command: TCP
  (() => { const b = Buffer.alloc(2); b.writeUInt16BE(targetPort); return b; })(),
  isIPv4
    ? Buffer.concat([Buffer.from([1]), Buffer.from(targetHost.split('.').map(Number))])
    : Buffer.concat([Buffer.from([2, targetHost.length]), Buffer.from(targetHost, 'utf8')]),
]);

const ws = new WebSocket(url);
let received = Buffer.alloc(0);
let first = true;

const timer = setTimeout(() => {
  console.error('TIMEOUT waiting for response');
  process.exit(1);
}, 15000);

ws.on('open', () => {
  ws.send(header);
  ws.send(Buffer.from(
    `GET / HTTP/1.1\r\nHost: ${targetHost}\r\nConnection: close\r\n\r\n`, 'utf8'));
});

ws.on('message', (data) => {
  let chunk = Buffer.isBuffer(data) ? data : Buffer.from(data);
  if (first) {
    // Strip VLESS response header: version + addons length
    console.log('vless response header:', Array.from(chunk.subarray(0, 2)));
    chunk = chunk.subarray(2);
    first = false;
  }
  received = Buffer.concat([received, chunk]);
});

ws.on('close', () => {
  clearTimeout(timer);
  const text = received.toString('utf8');
  console.log('--- HTTP response (first 500 chars) ---');
  console.log(text.slice(0, 500));
  if (text.includes('200') || text.includes('Example Domain') || text.includes('hello-target')) {
    console.log('VLESS FORWARD OK');
    process.exit(0);
  }
  console.error('VLESS FORWARD FAILED: unexpected response');
  process.exit(1);
});

ws.on('error', (err) => {
  clearTimeout(timer);
  console.error('WS ERROR:', err.message);
  process.exit(1);
});
