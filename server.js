'use strict';
const express = require('express');
const http = require('http');
const path = require('path');
const fs = require('fs');
const { WebSocketServer } = require('ws');
const { moderate } = require('./moderation');

const PORT = process.env.PORT || 3000;
const MAX_LEN = 500;
const MAX_STRIKES = 3;
const COOLDOWN_MS = 60 * 1000;
const REPORT_FILE = path.join(__dirname, 'data', 'reports.jsonl');
const REPORT_REASONS = ['harassment', 'sexual', 'spam', 'underage', 'other'];

fs.mkdirSync(path.dirname(REPORT_FILE), { recursive: true });

// ---------- http ----------
const app = express();
app.disable('x-powered-by');
app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('X-Frame-Options', 'DENY');
  next();
});
app.use(express.static(path.join(__dirname, 'public'), { extensions: ['html'] }));
app.get('/healthz', (req, res) => res.json({ ok: true, online: clients.size }));

const server = http.createServer(app);
const wss = new WebSocketServer({ server, path: '/ws', maxPayload: 4096 });

// ---------- state ----------
const clients = new Set();
const waiting = []; // FIFO queue of sockets
let roomSeq = 0;

const send = (ws, obj) => {
  if (ws.readyState === 1) ws.send(JSON.stringify(obj));
};
const broadcastOnline = () => {
  const n = clients.size;
  for (const c of clients) send(c, { t: 'online', n });
};
setInterval(broadcastOnline, 5000);

// ---------- matching ----------
const compatible = (a, b) =>
  a.region === b.region &&
  (a.want === 'any' || a.want === b.gender) &&
  (b.want === 'any' || b.want === a.gender);

function removeFromQueue(ws) {
  const i = waiting.indexOf(ws);
  if (i !== -1) waiting.splice(i, 1);
}

function findMatch(ws) {
  for (let i = 0; i < waiting.length; i++) {
    const other = waiting[i];
    if (other !== ws && compatible(ws.u, other.u)) {
      waiting.splice(i, 1);
      startRoom(other, ws);
      return;
    }
  }
  waiting.push(ws);
  ws.u.state = 'waiting';
  send(ws, { t: 'waiting' });
}

function startRoom(a, b) {
  const room = { id: ++roomSeq, a, b, count: 0, seq: 0, log: [], startedAt: Date.now() };
  a.room = b.room = room;
  a.lastRoom = b.lastRoom = room;
  a.u.state = b.u.state = 'chat';
  send(a, { t: 'matched', partner: { gender: b.u.gender } });
  send(b, { t: 'matched', partner: { gender: a.u.gender } });
}

function leaveRoom(ws, notifyPartner = true) {
  const room = ws.room;
  if (!room) return;
  const other = room.a === ws ? room.b : room.a;
  ws.room = null;
  ws.u.state = 'idle';
  if (other && other.room === room) {
    other.room = null;
    other.u.state = 'idle';
    if (notifyPartner) send(other, { t: 'partner_left' });
  }
}

// ---------- handlers ----------
function onJoin(ws, m) {
  const now = Date.now();
  if (ws.u.banUntil > now) {
    send(ws, { t: 'blocked', seconds: Math.ceil((ws.u.banUntil - now) / 1000) });
    return;
  }
  if (!['male', 'female'].includes(m.gender)) return;
  if (!['male', 'female', 'any'].includes(m.want)) return;
  if (!['bd', 'world'].includes(m.region)) return;

  removeFromQueue(ws);
  leaveRoom(ws);
  ws.lastRoom = null;
  Object.assign(ws.u, { gender: m.gender, want: m.want, region: m.region });
  findMatch(ws);
}

function onMessage(ws, m) {
  const room = ws.room;
  if (!room || typeof m.text !== 'string') return;

  // rate limit: 5 messages / 4 seconds
  const now = Date.now();
  ws.u.stamps = ws.u.stamps.filter((t) => now - t < 4000);
  if (ws.u.stamps.length >= 5) {
    send(ws, { t: 'toast', text: 'Slow down a little.' });
    return;
  }
  ws.u.stamps.push(now);

  const raw = m.text.replace(/\s+/g, ' ').trim().slice(0, MAX_LEN);
  if (!raw) return;

  const result = moderate(raw, room.count);
  room.count++;
  const id = ++room.seq;
  room.log.push({ from: room.a === ws ? 'A' : 'B', text: result.text, ts: now });
  if (room.log.length > 100) room.log.shift();

  const other = room.a === ws ? room.b : room.a;
  send(other, { t: 'msg', id, text: result.text });
  send(ws, { t: 'sent', cid: m.cid, id, text: result.text, changed: result.changed });

  if (result.abusive) {
    ws.u.strikes++;
    if (ws.u.strikes >= MAX_STRIKES) {
      ws.u.strikes = 0;
      ws.u.banUntil = Date.now() + COOLDOWN_MS;
      send(ws, { t: 'kicked', seconds: COOLDOWN_MS / 1000 });
      leaveRoom(ws);
    } else {
      send(ws, { t: 'warn', strikes: ws.u.strikes, max: MAX_STRIKES });
    }
  }
}

function onReport(ws, m) {
  const room = ws.room || ws.lastRoom;
  if (!room) {
    send(ws, { t: 'toast', text: 'Nothing to report.' });
    return;
  }
  const reason = REPORT_REASONS.includes(m.reason) ? m.reason : 'other';
  const entry = {
    ts: new Date().toISOString(),
    reason,
    reporter: room.a === ws ? 'A' : 'B',
    genders: { A: room.a.u.gender, B: room.b.u.gender },
    log: room.log,
  };
  fs.appendFile(REPORT_FILE, JSON.stringify(entry) + '\n', () => {});
  ws.lastRoom = null;
  send(ws, { t: 'reported' });
  leaveRoom(ws);
}

function handle(ws, m) {
  switch (m.t) {
    case 'join': return onJoin(ws, m);
    case 'cancel': removeFromQueue(ws); ws.u.state = 'idle'; return;
    case 'leave': removeFromQueue(ws); leaveRoom(ws); return;
    case 'msg': return onMessage(ws, m);
    case 'typing': {
      const room = ws.room;
      if (room) send(room.a === ws ? room.b : room.a, { t: 'typing', on: !!m.on });
      return;
    }
    case 'seen': {
      const room = ws.room;
      if (room && Number.isInteger(m.id)) send(room.a === ws ? room.b : room.a, { t: 'seen', id: m.id });
      return;
    }
    case 'report': return onReport(ws, m);
    default:
  }
}

// ---------- sockets ----------
wss.on('connection', (ws) => {
  ws.isAlive = true;
  ws.room = null;
  ws.lastRoom = null;
  ws.u = { state: 'idle', gender: null, want: null, region: 'bd', strikes: 0, banUntil: 0, stamps: [] };
  clients.add(ws);
  send(ws, { t: 'online', n: clients.size });
  broadcastOnline();

  ws.on('pong', () => { ws.isAlive = true; });
  ws.on('message', (raw) => {
    let m;
    try { m = JSON.parse(raw); } catch { return; }
    if (m && typeof m.t === 'string') handle(ws, m);
  });
  ws.on('close', () => {
    removeFromQueue(ws);
    leaveRoom(ws);
    clients.delete(ws);
    broadcastOnline();
  });
  ws.on('error', () => {});
});

setInterval(() => {
  for (const ws of clients) {
    if (!ws.isAlive) { ws.terminate(); continue; }
    ws.isAlive = false;
    ws.ping();
  }
}, 30000);

server.listen(PORT, () => console.log(`Two strangers to one running on http://localhost:${PORT}`));
