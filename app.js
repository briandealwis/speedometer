'use strict';
const $ = id => document.getElementById(id);
const KEY = 'train-speedometer';
// Devices that report speed do so about every second. Position-only devices update far less often,
// so their readings stay valid for longer.
const STALE = 10e3, STALE_POSITION = 60e3;   // ms before a reading is marked as old
const GAP = 20e3, GAP_POSITION = 120e3;      // ms without a sample before the history line breaks
const COARSE = 200;      // metres; a worse error than this means approximate location, not GPS
const MAX_SPEED = 170;   // m/s; anything faster is a GPS glitch
const STEADY = 0.05;     // m/s²
const BAR_FULL = 1.5;    // m/s² at full deflection (about emergency braking)
const UNITS = { 'km/h': 3.6, mph: 2.236936 };

// Samples are [time ms, speed m/s, lat, lon], plus a fifth value of 1 when the speed is only rough.
let samples = [], unit = 'km/h', range = 5, mapOn = true, backward = false;
let watchId = null, lastFixAt = 0, here = null, anchor = null, estimated = false, hasSpeed = false;
let wakeLock = null, problem = '', lastSave = 0;

/* ---------- storage: this device only ---------- */
try {
  const s = JSON.parse(localStorage.getItem(KEY)) || {};
  if (Array.isArray(s.samples)) samples = s.samples;
  if (s.unit in UNITS) unit = s.unit;
  if ([0, 5, 30].includes(s.range)) range = s.range;
  if (typeof s.backward === 'boolean') backward = s.backward;
  if (typeof s.mapOn === 'boolean') mapOn = s.mapOn;
} catch { /* start fresh */ }

function save() {
  lastSave = Date.now();
  try { localStorage.setItem(KEY, JSON.stringify({ samples, unit, range, mapOn, backward })); } catch { /* storage full or blocked */ }
}

/* ---------- measuring ---------- */
function metres(a, b) {
  const r = Math.PI / 180, dLat = (b.lat - a.lat) * r, dLon = (b.lon - a.lon) * r;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * r) * Math.cos(b.lat * r) * Math.sin(dLon / 2) ** 2;
  return 12742000 * Math.asin(Math.min(1, Math.sqrt(h)));
}

// Fallback for devices that report position but not speed: distance over time,
// measured only once the move clearly exceeds the position error.
function speedFromPositions(fix) {
  if (!anchor || fix.t - anchor.t > 180e3) { anchor = fix; return null; }
  const dt = (fix.t - anchor.t) / 1000, d = metres(anchor, fix);
  const error = 2 * Math.max(fix.acc, anchor.acc), moved = d > error;
  // Only call it standing still once the position error can't be hiding real movement.
  const still = !moved && dt >= 15 && error / dt < 1.5;
  if (dt < 3 || !(moved || still)) {
    if (fix.acc < anchor.acc / 3) anchor = fix;   // first fixes are often rough
    return null;
  }
  anchor = fix;
  return moved ? d / dt : 0;
}

// Wi-Fi or mast positions can be kilometres off, so average the movement over up to
// three minutes: fit a straight line through the positions and take its speed.
let coarse = [];
function roughSpeed(fix) {
  coarse = coarse.filter(f => fix.t - f.t < 180e3 && f.t < fix.t);
  coarse.push(fix);
  const last = samples.at(-1);
  if (last && !last[4] && fix.t - last[0] < 30e3) return null;   // a proper reading is recent enough
  if (fix.t - coarse[0].t < 60e3 || new Set(coarse.map(f => `${f.lat},${f.lon}`)).size < 3) return null;
  const mean = k => coarse.reduce((a, f) => a + (f[k] - fix[k]), 0) / coarse.length;
  const mt = mean('t'), mLat = mean('lat'), mLon = mean('lon');
  let tt = 0, tLat = 0, tLon = 0;
  for (const f of coarse) {
    const dt = f.t - fix.t - mt;
    tt += dt * dt; tLat += dt * (f.lat - fix.lat - mLat); tLon += dt * (f.lon - fix.lon - mLon);
  }
  const perDeg = 111195 * 1000;   // metres per degree, and ms to s
  return Math.hypot(tLat / tt, tLon / tt * Math.cos(fix.lat * Math.PI / 180)) * perDeg;
}

function onFix({ coords: c, timestamp }) {
  const fix = { t: timestamp, lat: c.latitude, lon: c.longitude, acc: c.accuracy };
  problem = '';
  lastFixAt = Date.now();
  here = fix;
  const native = Number.isFinite(c.speed) && c.speed >= 0;
  const rough = !native && fix.acc > COARSE;
  const v = native ? c.speed : rough ? roughSpeed(fix) : speedFromPositions(fix);
  hasSpeed = native;
  if (native) anchor = null;
  const last = samples.at(-1);
  if (v !== null && v <= MAX_SPEED && (!last || fix.t > last[0])) {
    estimated = !native;
    samples.push([fix.t, +v.toFixed(2), +fix.lat.toFixed(5), +fix.lon.toFixed(5), ...(rough ? [1] : [])]);
    if (Date.now() - lastSave > 10e3) save();
  }
  render();
  updateMap();
}

function onError(e) {
  if (e.code === 1) {
    stop();
    problem = 'Location access is blocked. Allow it for this site in your browser settings, then press Start.';
  } else if (!lastFixAt) problem = 'No position yet. Try sitting closer to a window.';
  // Once positions have arrived, brief errors are normal; render() reports a real loss by its age.
  render();
}

// Slope of a straight-line fit through the last few seconds, which evens out GPS noise.
function acceleration() {
  const last = samples.at(-1);
  if (!last || last[4]) return null;
  let s = samples.slice(-30).filter(p => last[0] - p[0] <= 6000);
  if (s.length < 3) s = samples.slice(-2);   // slow, position-only devices
  const span = last[0] - s[0][0];
  if (s.length < 2 || s.some(p => p[4]) || span < 2000 || span > 35e3) return null;
  const n = s.length;
  const mt = s.reduce((a, p) => a + (p[0] - last[0]) / 1000, 0) / n;
  const mv = s.reduce((a, p) => a + p[1], 0) / n;
  let num = 0, den = 0;
  for (const p of s) { const x = (p[0] - last[0]) / 1000 - mt; num += x * (p[1] - mv); den += x * x; }
  return num / den;
}

/* ---------- motion sensor: acceleration without GPS ---------- */
// 'off' | 'waiting' | 'on' | 'denied' | 'none'
let motion = 'off', motionA = null, motionAt = 0;

function onMotion(e) {
  const a = e.acceleration, g = e.accelerationIncludingGravity;
  if (!a || !g || a.x === null || g.x === null) return;
  // What gravity adds points up on Android and down on iPhone, and there every axis is negated.
  let up = [g.x - a.x, g.y - a.y, g.z - a.z];
  const size = Math.hypot(...up);
  if (size < 5) return;
  up = up.map(n => n / size);
  // "Ahead" is where the top edge points when flat and where the back points when upright.
  const turn = (screen.orientation?.angle ?? window.orientation ?? 0) * Math.PI / 180;
  const top = [Math.sin(turn), Math.cos(turn), 0];
  // The screen faces the user, so its top and front point upwards overall. That reveals the sign.
  const sign = up[0] * top[0] + up[1] * top[1] + up[2] >= 0 ? 1 : -1;
  const ahead = [top[0], top[1], -1];
  const tilt = ahead[0] * up[0] + ahead[1] * up[1] + ahead[2] * up[2];
  const level = ahead.map((n, i) => n - tilt * up[i]), len = Math.hypot(...level);
  if (len < .2) return;
  const forward = sign * (a.x * level[0] + a.y * level[1] + a.z * level[2]) / len;
  if (Math.abs(forward) > 4) return;   // the phone was moved, not the train
  // Smooth over about 1.5 s to remove vibration.
  const now = Date.now(), dt = now - motionAt;
  motionA = motionA === null || dt > 3000 ? forward : motionA + (forward - motionA) * (1 - Math.exp(-dt / 1500));
  motionAt = now;
  motion = 'on';
}
// Must be called straight from a tap: iPhones only then allow the permission question.
async function startMotion() {
  if (!window.DeviceMotionEvent) { motion = 'none'; return; }
  motion = 'waiting'; motionA = null;
  try {
    if (DeviceMotionEvent.requestPermission && await DeviceMotionEvent.requestPermission() !== 'granted') motion = 'denied';
  } catch { motion = 'denied'; }
  if (watchId === null) motion = 'off';
  if (motion === 'waiting') {
    addEventListener('devicemotion', onMotion);
    setTimeout(() => { if (motion === 'waiting') motion = 'none'; }, 3000);
  }
}
function stopMotion() { removeEventListener('devicemotion', onMotion); motion = 'off'; motionA = null; }

/* ---------- start / pause ---------- */
async function keepAwake() {
  if (watchId === null || wakeLock || document.visibilityState !== 'visible' || !navigator.wakeLock) return;
  try {
    const lock = await navigator.wakeLock.request('screen');
    if (watchId === null) return void lock.release();
    wakeLock = lock;
    lock.addEventListener('release', () => { if (wakeLock === lock) wakeLock = null; });
  } catch { /* e.g. battery saver */ }
}
function start() {
  if (!navigator.geolocation || !window.isSecureContext) {
    problem = 'Location needs a modern browser and an https:// page.';
    return render();
  }
  problem = ''; anchor = null; here = null; lastFixAt = 0; coarse = [];
  watchId = navigator.geolocation.watchPosition(onFix, onError, { enableHighAccuracy: true, maximumAge: 0 });
  startMotion();
  keepAwake();
  render();
}
function stop() {
  if (watchId !== null) navigator.geolocation.clearWatch(watchId);
  watchId = null;
  stopMotion();
  wakeLock?.release();
  save();
  render();
}

/* ---------- display ---------- */
const shown = v => (v * UNITS[unit]).toFixed(0);
const clock = (t, sec) => new Date(t).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: sec ? '2-digit' : undefined });

const distance = m => m < 1000 ? `${Math.round(m)} m` : `${(m / 1000).toFixed(1)} km`;

function render() {
  const running = watchId !== null, last = samples.at(-1), now = Date.now();
  const live = running && lastFixAt && now - lastFixAt < (hasSpeed ? STALE : STALE_POSITION);
  const current = live && last && now - last[0] < (estimated ? STALE_POSITION : STALE);

  $('speed').textContent = running && last && lastFixAt ? shown(last[1]) : '–';
  $('about').hidden = !(running && lastFixAt && last?.[4]);
  document.body.classList.toggle('stale', running && !current);
  document.querySelectorAll('.u').forEach(e => { e.textContent = unit; });
  $('unit').textContent = unit;
  $('run').textContent = running ? 'Pause' : samples.length ? 'Resume' : 'Start';

  let msg;
  if (problem) msg = problem;
  else if (!running) msg = samples.length ? 'Paused. Your session is kept on this device.' : 'Press Start and allow location access.';
  else if (!lastFixAt) msg = 'Waiting for GPS…';
  else if (!live) msg = `No position update for ${Math.round((now - lastFixAt) / 1000)} s. Showing the last reading.`;
  else if (!current) msg = here.acc > COARSE
    ? `Working out a rough speed. Your position is only within ${distance(here.acc)}, so this takes a minute or so…`
    : 'Your device reports position but not speed. Estimating it as you move…';
  else if (last[4]) msg = `Very rough speed: no GPS, position only within ${distance(here.acc)}. Try holding your phone against a window.`;
  else msg = `Live, position within ${Math.round(here.acc)} m${estimated ? ', speed estimated' : ''}`;
  if ($('status').textContent !== msg) $('status').textContent = msg;

  // Rough speeds only count towards min and max until there is a proper reading.
  const good = samples.filter(p => !p[4]), pool = good.length ? good : samples;
  let lo = pool[0], hi = pool[0];
  for (const p of pool) { if (p[1] < lo[1]) lo = p; if (p[1] > hi[1]) hi = p; }
  for (const [id, p] of [['min', lo], ['max', hi]]) {
    $(id).textContent = p ? (p[4] ? '≈' : '') + shown(p[1]) : '–';
    $(id + 'At').textContent = p ? `at ${clock(p[0])}` : '';
  }

  renderAccel(current);
  const place = here || (last && { lat: last[2], lon: last[3] });
  $('coords').textContent = place ? `${place.lat.toFixed(5)}, ${place.lon.toFixed(5)}` : 'No position yet';
  drawChart();
}

let gpsCurrent = false;
function renderAccel(current = gpsCurrent) {
  gpsCurrent = current;
  const fromGps = current ? acceleration() : null;
  const sensor = motion === 'on' && Date.now() - motionAt < 2000 ? motionA * (backward ? -1 : 1) : null;
  const a = fromGps ?? sensor, bar = $('accelBar');
  const steady = a !== null && Math.abs(a) < STEADY;
  $('accel').textContent = a === null ? '–' : steady ? '0.00' : (a > 0 ? '+' : '−') + Math.abs(a).toFixed(2);
  $('accelWord').textContent = a === null ? 'Acceleration' : steady ? 'Steady speed' : a > 0 ? 'Accelerating' : 'Decelerating';
  const w = a === null || steady ? 0 : Math.min(1, Math.abs(a) / BAR_FULL) * 50;
  bar.style.width = w + '%';
  bar.style.left = (a < 0 ? 50 - w : 50) + '%';
  bar.style.background = a < 0 ? 'var(--red)' : 'var(--blue)';

  $('facing').hidden = fromGps !== null || sensor === null;
  const note = fromGps !== null ? 'Measured from GPS speed.'
    : sensor !== null ? 'Measured by the motion sensor. Hold the phone still in front of you.'
    : watchId === null ? ''
    : motion === 'denied' ? 'Motion access is off. Close this tab, open the page again, press Start and allow motion.'
    : motion === 'none' ? 'No motion sensor found, so this needs GPS speed.' : 'Waiting for the motion sensor…';
  if ($('accelNote').textContent !== note) $('accelNote').textContent = note;
}

/* ---------- history chart ---------- */
let hoverX = null;

function drawChart() {
  const box = $('chart'), svg = box.firstElementChild, W = box.clientWidth, H = box.clientHeight;
  $('empty').hidden = samples.length > 1;
  if (samples.length < 2) { svg.innerHTML = ''; $('tip').hidden = true; return; }

  const t1 = watchId !== null ? Math.max(Date.now(), samples.at(-1)[0]) : samples.at(-1)[0];
  const t0 = range ? t1 - range * 60e3 : samples[0][0];
  const pts = samples.filter(p => p[0] >= t0);
  const L = 34, R = 8, T = 26, B = 22, k = UNITS[unit];
  const top = Math.max(20, pts.reduce((m, p) => Math.max(m, p[1]), 0) * k);
  const step = [10, 20, 25, 50, 100, 200].find(s => top / s <= 4);
  const yMax = Math.ceil(top / step) * step;
  const x = t => L + (t - t0) / Math.max(1, t1 - t0) * (W - L - R);
  const y = v => H - B - v * k / yMax * (H - T - B);

  let out = '';
  for (let g = 0; g <= yMax; g += step) {
    out += `<line class="grid" x1="${L}" x2="${W - R}" y1="${y(g / k)}" y2="${y(g / k)}"/><text x="${L - 6}" y="${y(g / k) + 4}" text-anchor="end">${g}</text>`;
  }
  [['start', t0], ['middle', (t0 + t1) / 2], ['end', t1]].forEach(([at, t]) => {
    out += `<text x="${x(t)}" y="${H - 4}" text-anchor="${at}">${clock(t, t1 - t0 < 120e3)}</text>`;
  });

  // Keep the lowest and highest sample per 2px column so long sessions stay fast and peaks survive.
  const gap = estimated ? GAP_POSITION : GAP;
  let d = '', prev = null, col = [], colId = null;
  const flush = () => {
    if (!col.length) return;
    const lo = col.reduce((a, b) => b[1] < a[1] ? b : a), hi = col.reduce((a, b) => b[1] > a[1] ? b : a);
    for (const p of [...new Set([col[0], lo, hi, col.at(-1)])].sort((a, b) => a[0] - b[0])) {
      d += `${!prev || p[0] - prev[0] > gap ? 'M' : 'L'}${x(p[0]).toFixed(1)} ${y(p[1]).toFixed(1)}`;
      prev = p;
    }
    col = [];
  };
  for (const p of pts) {
    const id = Math.floor(x(p[0]) / 2);
    if (id !== colId || (col.length && p[0] - col.at(-1)[0] > gap)) flush();
    colId = id;
    col.push(p);
  }
  flush();
  out += `<path class="trace" d="${d}"/>`;

  const tip = $('tip');
  tip.hidden = hoverX === null || !pts.length;
  if (!tip.hidden) {
    const p = pts.reduce((a, b) => Math.abs(x(b[0]) - hoverX) < Math.abs(x(a[0]) - hoverX) ? b : a);
    const px = x(p[0]);
    out += `<line class="cross" x1="${px}" x2="${px}" y1="${T}" y2="${H - B}"/><circle class="dot" cx="${px}" cy="${y(p[1])}" r="5"/>`;
    tip.textContent = `${p[4] ? '≈' : ''}${shown(p[1])} ${unit} at ${clock(p[0], true)}`;
    tip.style.left = Math.min(W - tip.offsetWidth / 2, Math.max(tip.offsetWidth / 2, px)) + 'px';
  }
  svg.innerHTML = out;
}
const hover = e => { hoverX = e.clientX - $('chart').getBoundingClientRect().left; drawChart(); };
$('chart').addEventListener('pointermove', hover);
$('chart').addEventListener('pointerdown', hover);
$('chart').addEventListener('pointerleave', () => { hoverX = null; drawChart(); });

/* ---------- map: Leaflet and tiles load only while the map is shown ---------- */
let map = null, leaflet = null, marker, circle, trail, follow = true, trailAt = 0;

function loadLeaflet() {
  return leaflet ??= new Promise((ok, fail) => {
    const css = document.createElement('link');
    css.rel = 'stylesheet'; css.href = 'vendor/leaflet/leaflet.css';
    const js = document.createElement('script');
    js.src = 'vendor/leaflet/leaflet.js'; js.onload = ok; js.onerror = fail;
    // The stylesheet must be in place before the map measures itself.
    css.onload = () => document.head.append(js); css.onerror = fail;
    document.head.append(css);
  }).catch(e => { leaflet = null; throw e; });
}

async function showMap() {
  $('mapOn').checked = mapOn;
  $('mapWrap').hidden = !mapOn;
  if (!mapOn) { map?.remove(); map = null; return; }
  try { await loadLeaflet(); } catch {
    $('mapWrap').hidden = true; mapOn = false; $('mapOn').checked = false;
    $('coords').textContent = 'The map could not load. Check your connection and turn it on again.';
    return;
  }
  if (!mapOn || map) return;
  map = L.map('map').setView([20, 0], 1);
  L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
    maxZoom: 19, attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors',
  }).addTo(map);
  trail = L.polyline([], { color: '#1d5fae', weight: 4, opacity: .8 }).addTo(map);
  marker = circle = null; trailAt = 0;
  setFollow(true);
  map.on('dragstart', () => setFollow(false));
  updateMap(true);
}
function setFollow(on) { follow = on; $('recenter').hidden = on; }

function updateMap(first) {
  if (!map) return;
  const last = samples.at(-1), p = here || (last && { lat: last[2], lon: last[3], acc: 0 });
  if (!p) return;
  const at = [p.lat, p.lon];
  if (!marker) {
    circle = L.circle(at, { radius: p.acc, weight: 1, color: '#2a78d6', fillOpacity: .12, interactive: false }).addTo(map);
    marker = L.circleMarker(at, { radius: 8, color: '#fff', weight: 3, fillColor: '#1d5fae', fillOpacity: 1, interactive: false }).addTo(map);
    first = true;
  }
  marker.setLatLng(at); circle.setLatLng(at).setRadius(p.acc);
  if (first || Date.now() - trailAt > 5000) {
    trailAt = Date.now();
    const parts = [];
    samples.forEach((s, i) => {
      if (!i || s[0] - samples[i - 1][0] > 120e3) parts.push([]);
      parts.at(-1).push([s[2], s[3]]);
    });
    trail.setLatLngs(parts);
  }
  if (follow) map.setView(at, first ? 14 : map.getZoom(), { animate: !first });
}

/* ---------- controls ---------- */
function markRange() {
  document.querySelectorAll('#ranges button').forEach(b => b.setAttribute('aria-pressed', +b.dataset.min === range));
}
$('run').onclick = () => { problem = ''; watchId === null ? start() : stop(); };
$('reset').onclick = () => {
  if (samples.length && !confirm('Clear the speed history, min and max for this session?')) return;
  samples = []; anchor = null; coarse = [];
  if (watchId === null) here = null;
  save(); render();
  if (map) { marker?.remove(); circle?.remove(); marker = circle = null; trail.setLatLngs([]); updateMap(true); }
};
$('unit').onclick = () => { unit = unit === 'km/h' ? 'mph' : 'km/h'; save(); render(); };
$('ranges').onclick = e => { if (e.target.dataset.min) { range = +e.target.dataset.min; markRange(); save(); render(); } };
$('mapOn').onchange = e => { mapOn = e.target.checked; save(); render(); showMap(); };
$('backward').checked = backward;
$('backward').onchange = e => { backward = e.target.checked; save(); renderAccel(); };
$('recenter').onclick = () => { setFollow(true); updateMap(); };
document.addEventListener('visibilitychange', () => { if (document.hidden) save(); else keepAwake(); });
addEventListener('pagehide', save);
addEventListener('resize', drawChart);
setInterval(() => { if (watchId !== null && !document.hidden) render(); }, 1000);
setInterval(() => { if (motion === 'on' && !document.hidden) renderAccel(); }, 250);

markRange();
render();
showMap();
