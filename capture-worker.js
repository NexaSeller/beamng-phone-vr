'use strict';

const { parentPort } = require('worker_threads');
const sharp = require('sharp');
const { Monitor, Window } = require('node-screenshots');

const pose = { yaw: 0, pitch: 0, roll: 0 };
let clients = 0;
let stopped = false;

parentPort.on('message', (msg) => {
  if (!msg) return;
  if (msg.t === 'clients') clients = msg.n || 0;
  if (msg.t === 'pose') {
    pose.yaw = msg.yaw || 0;
    pose.pitch = msg.pitch || 0;
    pose.roll = msg.roll || 0;
  }
  if (msg.t === 'stop') stopped = true;
});

let cachedWindow = null;
let cachedAt = 0;

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function findGameWindow() {
  const now = Date.now();
  if (now - cachedAt < 500) return cachedWindow;
  cachedAt = now;
  let best = null;
  let bestArea = 0;
  for (const win of Window.all()) {
    let title = '';
    try {
      title = `${win.title()} ${win.appName()}`;
    } catch (err) {
      continue;
    }
    if (!/beamng/i.test(title)) continue;
    try {
      if (win.isMinimized()) continue;
    } catch (err) {
      continue;
    }
    const area = Math.max(0, win.width()) * Math.max(0, win.height());
    if (area > bestArea) {
      best = win;
      bestArea = area;
    }
  }
  cachedWindow = best;
  return best;
}

function cropSafe(image, x, y, w, h) {
  const iw = image.width;
  const ih = image.height;
  const cx = Math.max(0, Math.min(iw - 1, Math.round(x)));
  const cy = Math.max(0, Math.min(ih - 1, Math.round(y)));
  const cw = Math.max(1, Math.min(iw - cx, Math.round(w)));
  const ch = Math.max(1, Math.min(ih - cy, Math.round(h)));
  if (cw < 32 || ch < 32) return image;
  if (cx === 0 && cy === 0 && cw === iw && ch === ih) return image;
  return image.cropSync(cx, cy, cw, ch);
}

function captureImage() {
  const win = findGameWindow();
  if (win) {
    let monitor = null;
    try {
      monitor = win.currentMonitor();
    } catch (err) {
      monitor = null;
    }
    if (!monitor) {
      const cx = win.x() + win.width() / 2;
      const cy = win.y() + win.height() / 2;
      monitor = Monitor.fromPoint(Math.round(cx), Math.round(cy));
    }
    if (monitor) {
      const shot = monitor.captureImageSync();
      const image = cropSafe(shot, win.x() - monitor.x(), win.y() - monitor.y(), win.width(), win.height());
      return { image, game: true };
    }
  }

  const monitors = Monitor.all();
  const primary = monitors.find((monitor) => monitor.isPrimary()) || monitors[0];
  if (!primary) throw new Error('Nessuno schermo da catturare');
  return { image: primary.captureImageSync(), game: false };
}

async function grabFrame() {
  const { image, game } = captureImage();
  if (!image || image.width < 16 || image.height < 16) {
    throw new Error('Cattura vuota');
  }
  const raw = image.toRawSync();
  const jpeg = await sharp(raw, {
    raw: { width: image.width, height: image.height, channels: 4 }
  })
    .resize({ width: Math.min(1280, image.width), withoutEnlargement: true })
    .jpeg({ quality: 50 })
    .toBuffer();
  return { jpeg, game };
}

async function loop() {
  while (!stopped) {
    if (clients <= 0) {
      await delay(150);
      continue;
    }
    const yaw = pose.yaw;
    const pitch = pose.pitch;
    const roll = pose.roll;
    const started = Date.now();
    try {
      const frame = await grabFrame();
      parentPort.postMessage({
        jpeg: frame.jpeg,
        yaw,
        pitch,
        roll,
        ms: Date.now() - started,
        game: frame.game
      });
    } catch (err) {
      parentPort.postMessage({ error: err && err.message ? err.message : String(err) });
      await delay(400);
    }
  }
}

loop();
