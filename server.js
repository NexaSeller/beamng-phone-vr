'use strict';

const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');
const dgram = require('dgram');
const { execFile } = require('child_process');
const { Worker } = require('worker_threads');
const { WebSocketServer } = require('ws');

const PORT = 9770;
const UDP_PORT = 9771;
const wifi = process.argv.includes('--wifi');
const HOST = wifi ? '0.0.0.0' : '127.0.0.1';
const PUBLIC_DIR = path.join(__dirname, 'docs');
const ADB = path.join(__dirname, 'tools', 'platform-tools', 'adb.exe');

const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon'
};

const clients = new Set();
const udp = dgram.createSocket('udp4');

let usbState = 'avvio';
let gameFound = false;
let captureFps = 0;
let frameCount = 0;
let lastError = '';
let adbBusy = false;

const worker = new Worker(path.join(__dirname, 'capture-worker.js'));

function packFrame(jpeg, yaw, pitch, roll) {
  const image = Buffer.isBuffer(jpeg) ? jpeg : Buffer.from(jpeg);
  const out = Buffer.allocUnsafe(20 + image.length);
  out.write('PVFR', 0, 'ascii');
  out.writeFloatLE(Number.isFinite(yaw) ? yaw : 0, 4);
  out.writeFloatLE(Number.isFinite(pitch) ? pitch : 0, 8);
  out.writeFloatLE(Number.isFinite(roll) ? roll : 0, 12);
  out.writeUInt32LE(image.length, 16);
  image.copy(out, 20);
  return out;
}

function sendUdp(yaw, pitch, roll, active, cal) {
  const line = `pv1,${Number(yaw).toFixed(3)},${Number(pitch).toFixed(3)},${Number(roll).toFixed(3)},${active ? 1 : 0},${cal ? 1 : 0}`;
  udp.send(line, UDP_PORT, '127.0.0.1');
}

function setClientCount() {
  let watching = 0;
  for (const ws of clients) if (ws.video) watching += 1;
  worker.postMessage({ t: 'clients', n: watching });
}

worker.on('message', (msg) => {
  try {
    if (!msg || msg.error) {
      lastError = msg && msg.error ? msg.error : 'cattura interrotta';
      return;
    }
    lastError = '';
    gameFound = !!msg.game;
    frameCount += 1;
    const packet = packFrame(msg.jpeg, msg.yaw, msg.pitch, msg.roll);
    for (const ws of clients) {
      if (ws.readyState === 1 && ws.bufferedAmount < 1500000) ws.send(packet);
    }
  } catch (err) {
    lastError = err.message;
  }
});

worker.on('error', (err) => {
  lastError = err.message;
  console.error('Cattura:', err.message);
});

function serveFile(req, res) {
  let pathname = '/';
  try {
    pathname = decodeURIComponent(new URL(req.url, 'http://127.0.0.1').pathname);
  } catch (err) {
    res.writeHead(400);
    res.end();
    return;
  }
  if (pathname === '/') pathname = '/index.html';
  const file = path.normalize(path.join(PUBLIC_DIR, pathname));
  const root = PUBLIC_DIR.endsWith(path.sep) ? PUBLIC_DIR : PUBLIC_DIR + path.sep;
  if (file !== PUBLIC_DIR && !file.startsWith(root)) {
    res.writeHead(403);
    res.end();
    return;
  }
  fs.readFile(file, (err, data) => {
    if (err) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Non trovato');
      return;
    }
    const type = TYPES[path.extname(file).toLowerCase()] || 'application/octet-stream';
    res.writeHead(200, { 'Content-Type': type, 'Cache-Control': 'no-cache' });
    res.end(data);
  });
}

const server = http.createServer(serveFile);
const wss = new WebSocketServer({ server, path: '/ws' });

wss.on('connection', (ws) => {
  clients.add(ws);
  setClientCount();
  ws.send(JSON.stringify(statusPayload()));
  ws.on('message', (data, isBinary) => {
    if (isBinary) return;
    let msg;
    try {
      msg = JSON.parse(data.toString());
    } catch (err) {
      return;
    }
    if (!msg) return;
    if (msg.t === 'watch') {
      ws.video = !!msg.video;
      setClientCount();
      return;
    }
    if (msg.t !== 'pose') return;
    const yaw = Number(msg.yaw) || 0;
    const pitch = Number(msg.pitch) || 0;
    const roll = Number(msg.roll) || 0;
    worker.postMessage({ t: 'pose', yaw, pitch, roll });
    sendUdp(yaw, pitch, roll, !!msg.active, !!msg.cal);
  });
  const release = () => {
    const wasVideo = !!ws.video;
    clients.delete(ws);
    setClientCount();
    if (!wasVideo) return;
    for (const other of clients) if (other.video) return;
    sendUdp(0, 0, 0, false, false);
  };
  ws.on('close', release);
  ws.on('error', release);
});

function statusPayload() {
  return {
    t: 'status',
    fps: captureFps,
    game: gameFound,
    usb: usbState,
    wifi,
    error: lastError
  };
}

const statusFile = path.join(__dirname, 'status.json');
const commandFile = path.join(__dirname, 'command.txt');

setInterval(() => {
  captureFps = frameCount;
  frameCount = 0;
  const payload = JSON.stringify(statusPayload());
  fs.writeFile(statusFile, payload, () => {});
  for (const ws of clients) {
    if (ws.readyState === 1) ws.send(payload);
  }
}, 1000);

setInterval(() => {
  fs.readFile(commandFile, 'utf8', (err, text) => {
    if (err || !text) return;
    fs.unlink(commandFile, () => {});
    if (text.trim() !== 'recenter') return;
    const note = JSON.stringify({ t: 'recenter' });
    for (const ws of clients) {
      if (ws.readyState === 1) ws.send(note);
    }
  });
}, 200);

function run(file, args, timeout) {
  return new Promise((resolve) => {
    execFile(file, args, { timeout: timeout || 8000, windowsHide: true }, (err, stdout, stderr) => {
      resolve({
        err,
        stdout: String(stdout || ''),
        stderr: String(stderr || '')
      });
    });
  });
}

async function ensureAdb() {
  if (fs.existsSync(ADB)) return true;
  usbState = 'scarico gli strumenti USB';
  const result = await run('powershell.exe', [
    '-NoProfile',
    '-ExecutionPolicy',
    'Bypass',
    '-File',
    path.join(__dirname, 'scarica-adb.ps1')
  ], 180000);
  if (result.err) {
    console.error(result.stderr || result.err.message);
  }
  return fs.existsSync(ADB);
}

async function usbTick() {
  if (adbBusy) return;
  adbBusy = true;
  try {
    if (!fs.existsSync(ADB)) {
      const ok = await ensureAdb();
      usbState = ok ? 'collega il telefono in USB' : 'strumenti USB non scaricati';
      return;
    }
    const listed = await run(ADB, ['devices']);
    const ready = [];
    let unauthorized = false;
    for (const line of listed.stdout.split(/\r?\n/).slice(1)) {
      const parts = line.trim().split(/\s+/);
      if (parts.length < 2 || !parts[0]) continue;
      if (parts[1] === 'device') ready.push(parts[0]);
      if (parts[1] === 'unauthorized') unauthorized = true;
    }
    if (ready.length === 0) {
      usbState = unauthorized ? 'accetta il debug USB sul telefono' : 'collega il telefono in USB';
      return;
    }
    let ok = true;
    for (const serial of ready) {
      const rev = await run(ADB, ['-s', serial, 'reverse', 'tcp:9770', 'tcp:9770']);
      if (rev.err) ok = false;
    }
    usbState = ok ? 'usb pronto' : 'cavo collegato, ponte non pronto';
  } finally {
    adbBusy = false;
  }
}

function lanAddresses() {
  const found = [];
  for (const list of Object.values(os.networkInterfaces())) {
    for (const net of list || []) {
      if (net.family === 'IPv4' && !net.internal) found.push(net.address);
    }
  }
  return found;
}

function printBanner() {
  console.log('');
  console.log('Phone VR per BeamNG');
  console.log('BeamNG puo restare aperto. Nel gioco premi Maiusc+L.');
  console.log('Sul telefono installa l\'APK e tieni il cavo USB.');
  console.log('Pagina: https://nexaseller.github.io/beamng-phone-vr/');
  if (wifi) {
    for (const ip of lanAddresses()) {
      console.log('Wi-Fi: sul telefono apri  http://' + ip + ':' + PORT);
    }
  }
  console.log('Lascia questa finestra aperta. Chiudila per spegnere il visore.');
  console.log('');
}

server.on('error', (err) => {
  if (err.code === 'EADDRINUSE') {
    console.log('Phone VR e gia attivo.');
    process.exit(0);
  }
  console.error(err.message);
  process.exit(1);
});

server.listen(PORT, HOST, () => {
  printBanner();
  usbTick();
  setInterval(usbTick, 2000);
});

function shutdown() {
  worker.postMessage({ t: 'stop' });
  sendUdp(0, 0, 0, false, false);
  worker.terminate();
  server.close();
  process.exit(0);
}

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
