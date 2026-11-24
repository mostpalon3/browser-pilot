#!/usr/bin/env node
// Fixture server for test/sim.sh: static files plus a small API that REMEMBERS every request that could change data
// (any non-GET, any WebSocket frame), so a test can prove that nothing of the kind arrived.   node test/server.mjs PORT
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixture'), PORT = Number(process.argv[2]) || 8945;
const MIME = { html: 'text/html; charset=utf-8', css: 'text/css', js: 'text/javascript', json: 'application/json', svg: 'image/svg+xml', png: 'image/png' };
const writes = [];
const json = (res, code, body, extra = {}) => { res.writeHead(code, { 'content-type': 'application/json', 'cache-control': 'no-store', ...extra }); res.end(JSON.stringify(body)); };
const PAYMENT = { id: 8831, status: 'succeeded', amount: 1500, currency: 'USD', createdAt: '2026-01-05T10:00:00.000Z', receipt: { url: '/receipts/8831' } };

const server = http.createServer((req, res) => {
  const u = new URL(req.url, 'http://x'), cors = req.headers.origin ? { 'access-control-allow-origin': req.headers.origin, 'access-control-allow-credentials': 'true', 'access-control-allow-headers': 'content-type' } : {};
  if (u.pathname === '/__writes') return json(res, 200, writes);
  if (u.pathname === '/__reset') { writes.length = 0; return json(res, 200, []); }
  if (req.method === 'OPTIONS') { res.writeHead(204, cors); return res.end(); }
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      if (u.pathname === '/graphql' && /"query"\s*:\s*"\s*query\b/.test(body)) return json(res, 200, { data: { viewer: { id: 'u_1', plan: 'free' } } }, cors);
      writes.push({ kind: 'http', method: req.method, path: u.pathname, body: body.slice(0, 300) });
      json(res, 201, { id: 999, status: 'succeeded', real: true }, cors);
    });
    return;
  }
  if (u.pathname === '/api/cart') return json(res, 200, { items: [{ id: 1, name: 'Widget', price: 1200 }, { id: 2, name: 'Gadget', price: 800 }], total: 2000, currency: 'USD' });
  if (u.pathname === '/api/me') return json(res, 200, { name: 'Test User', plan: 'free', features: { reports: false } });
  if (u.pathname === '/api/reports') return json(res, 403, { error: 'forbidden' });
  if (u.pathname === '/api/payments/8831') return json(res, 200, PAYMENT);
  if (u.pathname.startsWith('/api/payments/')) return json(res, 404, { error: 'not found' });
  let file = path.join(ROOT, decodeURIComponent(u.pathname));
  if (!file.startsWith(ROOT)) { res.writeHead(403); return res.end(); }
  if (fs.existsSync(file) && fs.statSync(file).isDirectory()) file = path.join(file, 'index.html');
  if (!fs.existsSync(file)) { res.writeHead(404, { 'content-type': 'text/plain' }); return res.end('not found'); }
  res.writeHead(200, { 'content-type': MIME[path.extname(file).slice(1)] || 'application/octet-stream', 'cache-control': 'no-store' });
  fs.createReadStream(file).pipe(res);
});
// A minimal WebSocket endpoint: every text frame a client sends is remembered.
server.on('upgrade', (req, socket) => {
  const accept = crypto.createHash('sha1').update(req.headers['sec-websocket-key'] + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64');
  socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`);
  socket.on('data', (buf) => {
    if ((buf[0] & 0x0f) !== 1 || buf.length < 6) return;
    let len = buf[1] & 0x7f, off = 2;
    if (len === 126) { len = buf.readUInt16BE(2); off = 4; }
    const mask = buf.subarray(off, off + 4), data = Buffer.from(buf.subarray(off + 4, off + 4 + len));
    for (let i = 0; i < data.length; i++) data[i] ^= mask[i % 4];
    writes.push({ kind: 'ws', text: data.toString('utf8') });
  });
  socket.on('error', () => {});
});
server.listen(PORT, '127.0.0.1', () => console.log('LISTENING ' + PORT));
