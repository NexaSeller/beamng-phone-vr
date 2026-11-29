const VFOV = 72;

const view = document.getElementById('view');
const stats = document.getElementById('stats');
const ctx = view.getContext('2d', { alpha: false });

const inv = {
  yaw: localStorage.getItem('phonevr-inv-yaw') === '1',
  pitch: localStorage.getItem('phonevr-inv-pitch') === '1',
  roll: localStorage.getItem('phonevr-inv-roll') === '1'
};
let lenses = localStorage.getItem('phonevr-lens') !== '0';

let socket = null;
let active = false;
let latestQ = null;
let qCal = null;
let bitmap = null;
let framePose = { yaw: 0, pitch: 0, roll: 0 };
let decoding = false;
let queued = null;
let sensorsOn = false;
let sensorKind = 'in attesa';
let sensorCount = 0;
let sensorHz = 0;
let screenFrames = 0;
let screenHz = 0;
let videoCount = 0;
let videoHz = 0;
let link = 'Connessione al PC…';
let usb = '';
let game = false;
let captureFps = 0;
let captureError = '';
let wakeLock = null;

function clamp(value, min, max) {
  return Math.max(min, Math.min(max, value));
}

function quatMul(a, b) {
  return {
    x: a.w * b.x + a.x * b.w + a.y * b.z - a.z * b.y,
    y: a.w * b.y - a.x * b.z + a.y * b.w + a.z * b.x,
    z: a.w * b.z + a.x * b.y - a.y * b.x + a.z * b.w,
    w: a.w * b.w - a.x * b.x - a.y * b.y - a.z * b.z
  };
}

function quatInv(q) {
  return { x: -q.x, y: -q.y, z: -q.z, w: q.w };
}

function quatFromEulerYXZ(x, y, z) {
  const c1 = Math.cos(x / 2);
  const c2 = Math.cos(y / 2);
  const c3 = Math.cos(z / 2);
  const s1 = Math.sin(x / 2);
  const s2 = Math.sin(y / 2);
  const s3 = Math.sin(z / 2);
  return {
    x: s1 * c2 * c3 + c1 * s2 * s3,
    y: c1 * s2 * c3 - s1 * c2 * s3,
    z: c1 * c2 * s3 - s1 * s2 * c3,
    w: c1 * c2 * c3 + s1 * s2 * s3
  };
}

function quatFromAxis(ax, ay, az, angle) {
  const half = angle * 0.5;
  const s = Math.sin(half);
  return { x: ax * s, y: ay * s, z: az * s, w: Math.cos(half) };
}

function quatToYXZ(q) {
  const { x, y, z, w } = q;
  const pitch = Math.asin(clamp(2 * (w * x - y * z), -1, 1));
  const yaw = Math.atan2(2 * (w * y + z * x), 1 - 2 * (x * x + y * y));
  const roll = Math.atan2(2 * (w * z + x * y), 1 - 2 * (x * x + z * z));
  return { yaw, pitch, roll };
}

function deviceQuat(alpha, beta, gamma, orientDeg) {
  const deg = Math.PI / 180;
  const euler = quatFromEulerYXZ(beta * deg, alpha * deg, -gamma * deg);
  const tilt = quatFromAxis(1, 0, 0, -Math.PI / 2);
  const screenTurn = quatFromAxis(0, 0, 1, -orientDeg * deg);
  return quatMul(quatMul(euler, tilt), screenTurn);
}

function currentEuler() {
  if (!latestQ) return { yaw: 0, pitch: 0, roll: 0 };
  const relative = qCal ? quatMul(quatInv(qCal), latestQ) : latestQ;
  const euler = quatToYXZ(relative);
  const deg = 180 / Math.PI;
  let yaw = -euler.yaw * deg;
  let pitch = -euler.pitch * deg;
  let roll = euler.roll * deg;
  if (inv.yaw) yaw = -yaw;
  if (inv.pitch) pitch = -pitch;
  if (inv.roll) roll = -roll;
  return { yaw, pitch, roll };
}

function bridgeUrl() {
  const host = location.hostname;
  const onBridge = location.port === '9770' && (host === '127.0.0.1' || host === 'localhost');
  if (onBridge) return `ws://${location.host}/ws`;
  return 'ws://127.0.0.1:9770/ws';
}

function sendPose(cal) {
  if (!socket || socket.readyState !== 1) return;
  const euler = currentEuler();
  socket.send(JSON.stringify({
    t: 'pose',
    yaw: euler.yaw,
    pitch: euler.pitch,
    roll: euler.roll,
    active: active,
    cal: cal ? 1 : 0
  }));
}

function recenter() {
  if (latestQ) qCal = { x: latestQ.x, y: latestQ.y, z: latestQ.z, w: latestQ.w };
  sendPose(true);
}

function useDeviceOrientation() {
  window.addEventListener('deviceorientation', (event) => {
    if (event.alpha == null && event.beta == null && event.gamma == null) return;
    const orient = (screen.orientation && screen.orientation.angle) || window.orientation || 0;
    latestQ = deviceQuat(event.alpha || 0, event.beta || 0, event.gamma || 0, orient);
    sensorCount += 1;
    sensorKind = 'giroscopio';
  }, true);
}

function startSensors() {
  if (sensorsOn) return;
  sensorsOn = true;
  if (window.RelativeOrientationSensor) {
    try {
      const sensor = new RelativeOrientationSensor({ frequency: 90, referenceFrame: 'screen' });
      sensor.addEventListener('reading', () => {
        const q = sensor.quaternion;
        if (!q) return;
        latestQ = { x: q[0], y: q[1], z: q[2], w: q[3] };
        sensorCount += 1;
        sensorKind = 'sensori 90 Hz';
      });
      sensor.addEventListener('error', () => useDeviceOrientation());
      sensor.start();
      return;
    } catch (err) {
      useDeviceOrientation();
      return;
    }
  }
  useDeviceOrientation();
}

async function armSensors() {
  try {
    if (typeof DeviceOrientationEvent !== 'undefined' && typeof DeviceOrientationEvent.requestPermission === 'function') {
      const result = await DeviceOrientationEvent.requestPermission();
      if (result !== 'granted') {
        sensorKind = 'permesso negato';
        return false;
      }
    }
  } catch (err) {
    sensorKind = 'sensori non disponibili';
  }
  startSensors();
  return true;
}

function connect() {
  if (socket && (socket.readyState === 0 || socket.readyState === 1)) return;
  socket = new WebSocket(bridgeUrl());
  socket.binaryType = 'arraybuffer';
  socket.onopen = () => {
    link = 'PC collegato';
    socket.send(JSON.stringify({ t: 'watch', video: true }));
  };
  socket.onclose = () => {
    link = 'cavo USB non collegato';
    active = false;
    setTimeout(connect, 1500);
  };
  socket.onerror = () => {};
  socket.onmessage = (event) => {
    if (typeof event.data === 'string') {
      try {
        const msg = JSON.parse(event.data);
        if (msg.t === 'recenter') {
          recenter();
          return;
        }
        if (msg.t === 'status') {
          captureFps = msg.fps || 0;
          game = !!msg.game;
          usb = msg.usb || '';
          captureError = msg.error || '';
        }
      } catch (err) {
        return;
      }
      return;
    }
    onBinary(event.data);
  };
}

function onBinary(buffer) {
  if (!(buffer instanceof ArrayBuffer) || buffer.byteLength < 24) return;
  const header = new DataView(buffer);
  if (header.getUint8(0) !== 80 || header.getUint8(1) !== 86 || header.getUint8(2) !== 70 || header.getUint8(3) !== 82) return;
  queued = {
    jpeg: buffer.slice(20),
    meta: {
      yaw: header.getFloat32(4, true),
      pitch: header.getFloat32(8, true),
      roll: header.getFloat32(12, true)
    }
  };
  decodeQueued();
}

async function decodeQueued() {
  if (decoding || !queued) return;
  decoding = true;
  const job = queued;
  queued = null;
  try {
    const next = await createImageBitmap(new Blob([job.jpeg], { type: 'image/jpeg' }));
    if (bitmap) bitmap.close();
    bitmap = next;
    framePose = job.meta;
    videoCount += 1;
  } catch (err) {
    captureError = 'immagine non leggibile';
  } finally {
    decoding = false;
    if (queued) decodeQueued();
  }
}

function resize() {
  const cssW = view.clientWidth || window.innerWidth;
  const cssH = view.clientHeight || window.innerHeight;
  const scale = Math.min(window.devicePixelRatio || 1, document.body.classList.contains('visor') ? 1.5 : 1);
  const width = Math.max(2, Math.floor(cssW * scale));
  const height = Math.max(2, Math.floor(cssH * scale));
  if (view.width !== width || view.height !== height) {
    view.width = width;
    view.height = height;
  }
}

function paintContain(image, dx, dy, dw, dh, shiftX, shiftY) {
  const scale = Math.min(dw / image.width, dh / image.height);
  const sw = image.width * scale;
  const sh = image.height * scale;
  ctx.drawImage(image, dx + (dw - sw) / 2 + shiftX, dy + (dh - sh) / 2 + shiftY, sw, sh);
}

function paintCover(image, dx, dy, dw, dh, shiftX, shiftY) {
  const scale = Math.max(dw / image.width, dh / image.height) * 1.16;
  const sw = image.width * scale;
  const sh = image.height * scale;
  ctx.drawImage(image, dx + (dw - sw) / 2 + shiftX, dy + (dh - sh) / 2 + shiftY, sw, sh);
}

function drawLens(image, cx, cy, radius, shiftX, shiftY) {
  ctx.save();
  ctx.beginPath();
  ctx.arc(cx, cy, radius, 0, Math.PI * 2);
  ctx.clip();
  paintCover(image, cx - radius, cy - radius, radius * 2, radius * 2, shiftX, shiftY);
  ctx.restore();
  const shade = ctx.createRadialGradient(cx, cy, radius * 0.45, cx, cy, radius);
  shade.addColorStop(0, 'rgba(0,0,0,0)');
  shade.addColorStop(1, 'rgba(0,0,0,0.78)');
  ctx.fillStyle = shade;
  ctx.beginPath();
  ctx.arc(cx, cy, radius, 0, Math.PI * 2);
  ctx.fill();
}

function draw(now) {
  resize();
  screenFrames += 1;
  ctx.fillStyle = '#000';
  ctx.fillRect(0, 0, view.width, view.height);

  const euler = currentEuler();
  const hFov = bitmap
    ? (2 * Math.atan(Math.tan((VFOV * Math.PI) / 360) * (bitmap.width / bitmap.height)) * 180) / Math.PI
    : 100;
  const fracX = bitmap && active ? -(clamp(euler.yaw - framePose.yaw, -18, 18) / hFov) : 0;
  const fracY = bitmap && active ? (clamp(euler.pitch - framePose.pitch, -18, 18) / VFOV) : 0;

  if (!bitmap) {
    ctx.fillStyle = '#d9d3c5';
    ctx.font = '24px Segoe UI, sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText('In attesa dell\'immagine di BeamNG', view.width / 2, view.height / 2);
  } else if (document.body.classList.contains('visor') && lenses) {
    const radius = Math.min(view.width * 0.24, view.height * 0.46);
    const cy = view.height * 0.48;
    const shiftX = fracX * radius * 2;
    const shiftY = fracY * radius * 2;
    drawLens(bitmap, view.width * 0.27, cy, radius, shiftX, shiftY);
    drawLens(bitmap, view.width * 0.73, cy, radius, shiftX, shiftY);
  } else if (document.body.classList.contains('visor')) {
    paintCover(bitmap, 0, 0, view.width, view.height, fracX * view.width, fracY * view.height);
  } else {
    paintContain(bitmap, 0, 0, view.width, view.height, fracX * view.width, fracY * view.height);
  }

  if (active) sendPose(false);
  void now;
}

function renderStats() {
  const gameText = game ? 'finestra di BeamNG' : 'schermo intero, finestra di gioco non trovata';
  const bits = [
    link,
    usb,
    `schermo ${screenHz} Hz`,
    sensorKind + (sensorHz ? ` ${sensorHz} Hz` : ''),
    `immagine ${videoHz || captureFps} fps`,
    gameText
  ];
  if (captureError) bits.push(captureError);
  stats.textContent = bits.filter(Boolean).join(' · ');
}

function loop(now) {
  draw(now);
  requestAnimationFrame(loop);
}

setInterval(() => {
  sensorHz = sensorCount;
  sensorCount = 0;
  screenHz = screenFrames;
  screenFrames = 0;
  videoHz = videoCount;
  videoCount = 0;
  renderStats();
}, 1000);

function bindToggle(id, key, label) {
  const button = document.getElementById(id);
  const refresh = () => {
    button.classList.toggle('on', inv[key]);
    button.textContent = label;
  };
  refresh();
  button.addEventListener('click', () => {
    inv[key] = !inv[key];
    localStorage.setItem('phonevr-inv-' + key, inv[key] ? '1' : '0');
    refresh();
  });
}

bindToggle('invYaw', 'yaw', 'Inverti sinistra/destra');
bindToggle('invPitch', 'pitch', 'Inverti alto/basso');
bindToggle('invRoll', 'roll', 'Inverti inclinazione');

const lensButton = document.getElementById('lens');
function refreshLens() {
  lensButton.classList.toggle('on', lenses);
  lensButton.textContent = lenses ? 'Due lenti: sì' : 'Due lenti: no';
}
refreshLens();
lensButton.addEventListener('click', () => {
  lenses = !lenses;
  localStorage.setItem('phonevr-lens', lenses ? '1' : '0');
  refreshLens();
});

const prova = document.getElementById('prova');
prova.addEventListener('click', async () => {
  await armSensors();
  active = !active;
  prova.classList.toggle('on', active);
  prova.textContent = active ? 'Stop prova' : 'Prova il movimento';
  if (active) recenter();
  else sendPose(false);
});

document.getElementById('go').addEventListener('click', async () => {
  await armSensors();
  active = true;
  prova.classList.add('on');
  prova.textContent = 'Stop prova';
  document.body.classList.add('visor');
  resize();
  recenter();
  try { await document.documentElement.requestFullscreen(); } catch (err) {}
  try { await screen.orientation.lock('landscape'); } catch (err) {}
  try { wakeLock = await navigator.wakeLock.request('screen'); } catch (err) {}
});

document.getElementById('exit').addEventListener('click', async (event) => {
  event.stopPropagation();
  active = false;
  prova.classList.remove('on');
  prova.textContent = 'Prova il movimento';
  document.body.classList.remove('visor');
  sendPose(false);
  if (document.fullscreenElement) {
    try { await document.exitFullscreen(); } catch (err) {}
  }
  try { screen.orientation.unlock(); } catch (err) {}
  if (wakeLock) {
    try { await wakeLock.release(); } catch (err) {}
    wakeLock = null;
  }
  resize();
});

view.addEventListener('pointerdown', (event) => {
  if (!document.body.classList.contains('visor')) return;
  if (event.target && event.target.closest && event.target.closest('button')) return;
  recenter();
});

window.addEventListener('resize', resize);
document.addEventListener('fullscreenchange', resize);

if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js');
connect();
resize();
renderStats();
requestAnimationFrame(loop);
