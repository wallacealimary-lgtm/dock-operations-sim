// dock-app.js — the dock operations viewer: settings, a 2D site plan, charts and the fleet map.
// Open with ?b=<path to a sim.building.v1 file that has a `logistics` block>.

import { DockSim, DEFAULTS, DT, clock, mins, LANE_SLOTS, TRUCK } from './engine/dock.js';

const $ = id => document.getElementById(id);
const css = n => getComputedStyle(document.documentElement).getPropertyValue(n).trim();
const SRC = new URLSearchParams(location.search).get('b') || './buildings/NLP.building.json';
const KEYS = ['trucksPerHour', 'inboundShare', 'pallets', 'hours', 'doorsOpen', 'ppt', 'reach', 'gateTime', 'dockOnTime', 'dockOffTime'];
const UNITS = {
  trucksPerHour: v => `${v}/h`, inboundShare: v => `${Math.round(v * 100)}% in`, pallets: v => `${v}`, hours: v => `${v} h`,
  doorsOpen: v => `${v}`, ppt: v => `${v}`, reach: v => `${v}`,
  gateTime: v => secs(v), dockOnTime: v => secs(v), dockOffTime: v => secs(v),
};
const secs = v => (v < 60 ? `${v} s` : `${Math.round(v / 6) / 10} min`.replace('.0 ', ' '));

const state = { opts: { ...DEFAULTS }, speed: 10, running: false, mode: '2d', heat: null };
let b, sim, v3 = null, view = null, img = null, lastUi = 0;

init();

async function init() {
  b = await (await fetch(SRC)).json();
  $('proj').textContent = b.project.name;
  sim = new DockSim(b);
  for (const k of KEYS) {
    const el = $(k), out = document.querySelector(`b[data-for=${k}]`);
    el.value = state.opts[k];
    out.textContent = UNITS[k](+el.value);
    el.oninput = () => { out.textContent = UNITS[k](+el.value); };
    el.onchange = () => { state.opts[k] = +el.value; reset(); };
  }
  $('doorsOpen').max = sim.doors.filter(d => d.kind === 'dock').length;
  $('seed').onchange = reset;
  $('play').onclick = () => { if (sim.done) reset(); state.running = !state.running; $('play').textContent = state.running ? 'Pause' : 'Run'; };
  $('reset').onclick = reset;
  seg('speed', v => { state.speed = +v; });
  seg('mode', v => setMode(v));
  seg('wallH', v => { if (v3) { v3.opts.wallH = +v; v3.rebuild(); } });
  seg('rackH', v => { if (v3) { v3.opts.rack = +v; v3.rebuild(); } });
  $('orbit').onchange = e => { if (v3) { v3.controls.autoRotate = e.target.checked; v3.controls.autoRotateSpeed = 0.5; } };
  $('follow').onchange = e => { if (v3) v3.follow = e.target.checked; };
  $('sweep').onclick = sweep;
  const L = [['--inb', 'Inbound truck / pallet'], ['--outb', 'Outbound truck / pallet'], ['--ppt', 'Dock PPT'], ['--reach', 'Reach truck'],
    ['--free', 'Door open, free'], ['--closed', 'Door closed'], ['--rack', 'Racking'], ['--warn', 'Aisle in use']];
  $('legend').innerHTML = L.map(([c, t]) => `<div><i style="background:var(${c})"></i>${t}</div>`).join('');

  const cv = $('view');
  setupPanZoom(cv);
  cv.addEventListener('mousemove', hover);
  cv.addEventListener('mouseleave', () => { $('tip').style.display = 'none'; });
  addEventListener('resize', layout);
  matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => { img = null; v3?.rebuild(); });
  reset();
  layout();
  window.dockSim = { get sim() { return sim; }, get view3d() { return v3; }, state };
  requestAnimationFrame(frame);
}

function seg(id, fn) {
  const el = $(id);
  el.addEventListener('click', e => {
    const btn = e.target.closest('button'); if (!btn) return;
    for (const x of el.querySelectorAll('button')) x.classList.toggle('on', x === btn);
    fn(btn.dataset.v);
  });
}

function reset() {
  state.opts.seed = +$('seed').value || 7;
  sim.reset(state.opts);
  state.running = false; $('play').textContent = 'Run';
  $('log').innerHTML = ''; state.logged = 0;
  v3?.reset();
  ui(true);
}

async function setMode(m) {
  state.mode = m;
  $('view').hidden = m !== '2d'; $('view3d').hidden = m !== '3d';
  for (const el of document.querySelectorAll('.only3d')) el.hidden = m !== '3d';
  $('hint').textContent = m === '3d' ? 'Drag to orbit · right-drag to pan · scroll to zoom' : 'Scroll to zoom · drag to pan · hover a truck or forklift';
  if (m === '3d' && !v3) {
    const { DockView3D } = await import('./dock3d.js');
    v3 = new DockView3D($('view3d'), sim, css);
    v3.rebuild();
  }
  layout();
}

function layout() {
  const wrap = $('viewWrap'), w = wrap.clientWidth, h = Math.max(420, Math.min(innerHeight - 140, w * 0.78));
  const cv = $('view'), dpr = devicePixelRatio || 1;
  cv.style.height = h + 'px'; cv.width = w * dpr; cv.height = h * dpr;
  if (!view) fit(w, h);
  v3?.resize(w, h);
  for (const id of ['chart', 'gantt', 'heat']) { const c = $(id); c.width = c.clientWidth * dpr; c.height = c.clientHeight * dpr; }
  drawHeat();
}

// world (metres, y north) <-> screen (css px)
function fit(w, h) {
  const y = b.logistics.yard, G = b.logistics.gate;
  const x0 = y.x0 - 12, x1 = (G ? G.xOut : y.x1) + 14, y0 = (G ? G.yRoad : y.y0) - 12;
  let y1 = y.y1; for (const wl of b.walls) if (wl.level === b.logistics.dockLevel) y1 = Math.max(y1, wl.y1, wl.y2);
  y1 += 6;
  const s = Math.min(w / (x1 - x0), h / (y1 - y0));
  view = { s, ox: (w - (x1 - x0) * s) / 2 - x0 * s, oy: (h - (y1 - y0) * s) / 2 + y1 * s };
}
const SX = x => view.ox + x * view.s, SY = y => view.oy - y * view.s;
const WX = px => (px - view.ox) / view.s, WY = py => (view.oy - py) / view.s;

function setupPanZoom(cv) {
  let drag = null;
  cv.addEventListener('wheel', e => {
    e.preventDefault();
    const r = cv.getBoundingClientRect(), px = e.clientX - r.left, py = e.clientY - r.top, x = WX(px), y = WY(py);
    view.s = Math.max(1, Math.min(60, view.s * Math.exp(-e.deltaY * 0.0015)));
    view.ox = px - x * view.s; view.oy = py + y * view.s;
  }, { passive: false });
  cv.addEventListener('pointerdown', e => { drag = [e.clientX, e.clientY, view.ox, view.oy]; cv.setPointerCapture(e.pointerId); cv.style.cursor = 'grabbing'; });
  cv.addEventListener('pointermove', e => { if (drag) { view.ox = drag[2] + e.clientX - drag[0]; view.oy = drag[3] + e.clientY - drag[1]; } });
  cv.addEventListener('pointerup', () => { drag = null; cv.style.cursor = 'grab'; });
  cv.addEventListener('dblclick', () => { view = null; layout(); });
}

// ------------------------------------------------------------------ loop
let last = performance.now();
function frame(now) {
  const dt = Math.min(0.5, (now - last) / 1000); last = now;
  if (state.running && !sim.done) {
    const steps = Math.round(state.speed * dt / DT), t0 = performance.now();
    for (let k = 0; k < steps && !sim.done && performance.now() - t0 < 14; k++) sim.step();
    if (sim.done) { state.running = false; $('play').textContent = 'Run'; }
  }
  if (state.mode === '2d') draw(); else v3?.render(now);
  if (now - lastUi > 250) { ui(); lastUi = now; }
  requestAnimationFrame(frame);
}

// ------------------------------------------------------------------ 2D drawing
// The warehouse floor, once, as a small image (one pixel per grid cell).
function floorImage() {
  const g = sim.g, c = document.createElement('canvas'); c.width = g.W; c.height = g.H;
  const x = c.getContext('2d'), im = x.createImageData(g.W, g.H), floor = rgb(css('--floor'));
  for (let cy = 0; cy < g.H; cy++) for (let cx = 0; cx < g.W; cx++) {
    const i = cy * g.W + cx, o = ((g.H - 1 - cy) * g.W + cx) * 4;
    if (g.outside[i]) continue;
    im.data.set([...floor, 255], o);
  }
  x.putImageData(im, 0, 0);
  return c;
}
function rgb(hex) { const n = parseInt(hex.replace('#', ''), 16); return [n >> 16 & 255, n >> 8 & 255, n & 255]; }

function draw() {
  const cv = $('view'), x = cv.getContext('2d'), dpr = devicePixelRatio || 1, s = view.s, L = b.logistics, g = sim.g;
  x.setTransform(dpr, 0, 0, dpr, 0, 0);
  x.fillStyle = css('--outside'); x.fillRect(0, 0, cv.width, cv.height);
  const rect = (x0, y0, x1, y1) => x.fillRect(SX(x0), SY(y1), (x1 - x0) * s, (y1 - y0) * s);
  // road, gate and yard
  x.fillStyle = css('--road');
  if (L.gate) { rect(L.yard.x0 - 30, L.gate.yRoad - 8, L.gate.xOut + 60, L.gate.yRoad); rect(L.gate.xIn - 2.5, L.gate.yRoad, L.gate.xOut + 2.5, L.yard.y0); }
  x.fillStyle = css('--yard'); rect(L.yard.x0, L.yard.y0, L.yard.x1, L.yard.y1);
  x.strokeStyle = css('--bg'); x.lineWidth = Math.max(0.5, s * 0.12);
  for (const bay of sim.bays) x.strokeRect(SX(bay.x - 1.875), SY(bay.y1), 3.75 * s, (bay.y1 - bay.y0) * s);
  for (const d of sim.doors) x.strokeRect(SX(d.x - 1.4), SY(d.y - 0.6), 2.8 * s, 16 * s);
  if (L.gate) { x.fillStyle = css('--warn'); rect(L.gate.xIn - 2, L.gate.yBarrier, L.gate.xOut + 2, L.gate.yBarrier + 0.6); }
  // warehouse floor
  img ||= floorImage();
  x.imageSmoothingEnabled = false;
  x.drawImage(img, SX(g.minX), SY(g.minY + g.H * g.cell), g.W * g.cell * s, g.H * g.cell * s);
  // lanes
  x.fillStyle = css('--line');
  for (const d of sim.doors) if (d.open) rect(d.laneX - 0.6, sim.slotY(0) - 0.5, d.laneX + 0.6, sim.slotY(LANE_SLOTS - 1) + 0.5);
  // racking (an aisle with a reach truck in it is highlighted)
  x.fillStyle = css('--rack');
  for (const r of L.racks) rect(r.x0, r.y0, r.x1, r.y1);
  x.fillStyle = css('--warn'); x.globalAlpha = 0.35;
  for (const a of sim.aisles) if (a.lock) rect(a.x - 1.2, a.y0, a.x + 1.2, a.y1);
  x.globalAlpha = 1;
  // equipment (yard and floor) as outlines
  x.strokeStyle = css('--muted'); x.lineWidth = 1;
  for (const q of b.equipment) if (q.type !== 'EQ-RCK' && (q.x1 - q.x0) * s > 2) x.strokeRect(SX(q.x0), SY(q.y1), (q.x1 - q.x0) * s, (q.y1 - q.y0) * s);
  // walls
  x.strokeStyle = css('--wall'); x.lineCap = 'square';
  for (const w of b.walls) {
    if (w.level !== L.dockLevel && w.level !== L.yardLevel) continue;
    x.lineWidth = Math.max(1, w.t * s); x.beginPath(); x.moveTo(SX(w.x1), SY(w.y1)); x.lineTo(SX(w.x2), SY(w.y2)); x.stroke();
  }
  // dock doors
  for (const d of sim.doors) {
    x.fillStyle = !d.open ? css('--closed') : d.truck ? css(d.truck.dir === 'in' ? '--inb' : '--outb') : css('--free');
    rect(d.x - d.width / 2, d.y - 0.5, d.x + d.width / 2, d.y + 0.5);
    if (s > 3.2) { x.fillStyle = css('--muted'); x.font = `${Math.min(12, s * 1.6)}px system-ui`; x.textAlign = 'center'; x.fillText(d.name.replace('Dock ', '').replace('Level access ', 'LA'), SX(d.x), SY(d.y + 2.4)); }
  }
  // pallets waiting in the lanes
  const pw = Math.max(1.5, s * 0.95);
  for (const d of sim.doors) d.lane.forEach((p, j) => {
    if (!p) return;
    x.fillStyle = css(p.dir === 'in' ? '--inb' : '--outb'); x.globalAlpha = p.ready ? 0.9 : 0.35;
    x.fillRect(SX(d.laneX) - pw * 0.55, SY(sim.slotY(j)) - pw / 2, pw * 1.1, pw);
  });
  x.globalAlpha = 1;
  // trucks
  for (const tr of sim.trucks) if (tr.state !== 'gone') drawTruck(x, tr);
  // forklifts
  for (const v of sim.vehicles) drawVehicle(x, v);
}

function body(x, [ax, ay], [bx, by], w, extendFront = 0, extendBack = 0) {
  const dx = ax - bx, dy = ay - by, n = Math.hypot(dx, dy) || 1, ux = dx / n, uy = dy / n, px = -uy * w / 2, py = ux * w / 2;
  const f = [ax + ux * extendFront, ay + uy * extendFront], r = [bx - ux * extendBack, by - uy * extendBack];
  x.beginPath();
  x.moveTo(SX(f[0] + px), SY(f[1] + py)); x.lineTo(SX(f[0] - px), SY(f[1] - py));
  x.lineTo(SX(r[0] - px), SY(r[1] - py)); x.lineTo(SX(r[0] + px), SY(r[1] + py)); x.closePath();
}

function drawTruck(x, tr) {
  const col = css(tr.dir === 'in' ? '--inb' : '--outb');
  // trailer: from the kingpin (plus overhang) to the rear
  body(x, tr.H, tr.R, TRUCK.width, TRUCK.overhang, 0);
  x.fillStyle = css('--panel'); x.fill(); x.strokeStyle = col; x.lineWidth = Math.max(1, view.s * 0.25); x.stroke();
  // load: filled from the front of the trailer
  if (tr.cargo > 0) {
    const k = Math.min(1, tr.cargo / 26) * (TRUCK.trailer + TRUCK.overhang - 0.4);
    const dx = tr.R[0] - tr.H[0], dy = tr.R[1] - tr.H[1], n = Math.hypot(dx, dy) || 1;
    const front = [tr.H[0] - dx / n * (TRUCK.overhang - 0.2), tr.H[1] - dy / n * (TRUCK.overhang - 0.2)];
    body(x, front, [front[0] + dx / n * k, front[1] + dy / n * k], TRUCK.width - 0.7);
    x.fillStyle = col; x.globalAlpha = 0.55; x.fill(); x.globalAlpha = 1;
  }
  // cab
  body(x, tr.F, tr.H, 2.5, 0, 0.6); x.fillStyle = col; x.fill();
}

function drawVehicle(x, v) {
  const c = Math.cos(v.h), sn = Math.sin(v.h), half = v.P.len / 2;
  const front = [v.x + c * half, v.y + sn * half], back = [v.x - c * half, v.y - sn * half];
  body(x, front, back, v.P.wid);
  x.fillStyle = css(v.role === 'ppt' ? '--ppt' : '--reach'); x.fill();
  x.strokeStyle = css('--ink'); x.lineWidth = 0.8; x.stroke();
  if (v.load) {
    const p = [v.x + c * (half + 0.6), v.y + sn * (half + 0.6)];
    body(x, [p[0] + c * 0.5, p[1] + sn * 0.5], [p[0] - c * 0.5, p[1] - sn * 0.5], 1.1);
    x.fillStyle = css(v.load === 'in' ? '--inb' : '--outb'); x.fill();
  }
}

function hover(e) {
  const r = $('view').getBoundingClientRect(), px = e.clientX - r.left, py = e.clientY - r.top, wx = WX(px), wy = WY(py);
  let best = null, bd = 4;
  for (const tr of sim.trucks) {
    if (tr.state === 'gone') continue;
    for (const p of [tr.F, tr.H, tr.R]) { const d = Math.hypot(p[0] - wx, p[1] - wy); if (d < bd) { bd = d; best = ['truck', tr]; } }
  }
  for (const v of sim.vehicles) { const d = Math.hypot(v.x - wx, v.y - wy); if (d < Math.min(bd, 2.5)) { bd = d; best = ['mhe', v]; } }
  const tip = $('tip');
  if (!best) {
    const d = sim.doors.find(d => Math.abs(d.x - wx) < 1.8 && wy > d.y - 1 && wy < d.y + 31);
    if (!d) { tip.style.display = 'none'; return; }
    const n = d.lane.filter(Boolean).length;
    tip.innerHTML = `<b>${d.name}</b><br>${d.open ? (d.truck ? `Truck ${d.truck.id} (${d.truck.dir === 'in' ? 'inbound' : 'outbound'})` : 'Open, free') : 'Closed'}<br>Lane: ${n} of ${LANE_SLOTS} pallets`;
  } else if (best[0] === 'truck') {
    const tr = best[1], t = tr.times;
    const what = { road: 'arriving', gate: 'checking in at the gate', gateWait: 'waiting at the gate (yard full)', toBay: 'going to a holding bay', holding: 'waiting for a door',
      toDock: `driving to ${tr.door?.name}`, dockRev: `reversing onto ${tr.door?.name}`, docking: 'docking (restraint, leveller, door)', working: tr.dir === 'in' ? 'being unloaded' : 'being loaded',
      undocking: 'paperwork & seal', leaving: 'leaving', exitGate: 'checking out', out: 'gone' }[tr.state] || tr.state;
    tip.innerHTML = `<b>Truck ${tr.id}</b> · ${tr.dir === 'in' ? 'inbound' : 'outbound'}<br>${what}<br>${tr.cargo} of ${tr.pallets} pallets on board<br>On site ${mins(sim.t - t.arrive)}`;
  } else {
    const v = best[1];
    tip.innerHTML = `<b>${v.P.label} ${v.id + 1}</b><br>${v.job ? { unload: 'unloading a trailer', load: 'loading a trailer', putaway: 'putting a pallet away', pick: 'picking a pallet for a load' }[v.job] : v.homing ? 'going back to charge' : 'idle'}<br>Busy ${Math.round(v.busyT / Math.max(1, sim.t) * 100)}% of the day`;
  }
  tip.style.display = 'block';
  tip.style.left = Math.min(px + 14, r.width - 200) + 'px'; tip.style.top = (py + 60) + 'px';
}

// ------------------------------------------------------------------ side panel
function ui(force) {
  const s = sim.summary(), live = sim.trucks.filter(t => t.state !== 'gone');
  const waiting = live.filter(t => t.state === 'holding' || t.state === 'gateWait').length;
  $('hTime').textContent = clock(sim.t);
  $('hLine').textContent = `${live.length} trucks on site · ${waiting} waiting for a door`;
  $('hSub').textContent = `${state.opts.trucksPerHour} trucks/h · ${state.opts.doorsOpen} doors · ${state.opts.ppt} PPTs · ${state.opts.reach} reach trucks${sim.done ? ' · day done' : ''}`;
  $('sOnSite').textContent = live.length; $('sWait').textContent = waiting;
  $('sTurn').textContent = s.served ? mins(s.turnaround) : '–';
  $('sRate').textContent = sim.t > 600 ? Math.round(s.perHour) : '–';
  const pct = v => `${Math.round(v * 100)}%`;
  const rows = [
    ['Trucks served / arrived', `${s.served} / ${s.arrived}`], ['Average turnaround (gate to gate)', s.served ? mins(s.turnaround) : '–'],
    ['Longest turnaround', s.served ? mins(s.maxTurn) : '–'], ['Average wait for a door', s.served ? mins(s.yardWait) : '–'],
    ['Average time on the door', s.served ? mins(s.onDoor) : '–'], ['Pallets unloaded / loaded', `${s.palletsIn} / ${s.palletsOut}`],
    ['Pallets per hour', sim.t > 600 ? Math.round(s.perHour) : '–'], ['Door utilisation', pct(s.doorUse)],
    ['Dock PPTs busy', pct(s.pptUse)], ['Reach trucks busy', pct(s.reachUse)],
    ['Most trucks waiting at once', s.maxWaiting], ['Lane-full stoppages', s.laneFullStops],
  ];
  $('kpi').innerHTML = rows.map(([k, v]) => `<tr><td>${k}</td><td>${v}</td></tr>`).join('');
  const log = $('log');
  for (; state.logged < sim.events.length; state.logged++) {
    const e = sim.events[state.logged];
    log.insertAdjacentHTML('afterbegin', `<li class="${e.kind}"><time>${clock(e.t)}</time>${e.msg}</li>`);
  }
  while (log.children.length > 200) log.lastChild.remove();
  drawChart(); drawGantt();
}

function axes(x, w, h, pad, T) {
  x.strokeStyle = css('--line'); x.fillStyle = css('--muted'); x.font = '11px system-ui'; x.lineWidth = 1; x.textAlign = 'center';
  const step = T > 6 * 3600 ? 7200 : 3600;
  for (let t = 0; t <= T; t += step) {
    const px = pad.l + (w - pad.l - pad.r) * t / T;
    x.beginPath(); x.moveTo(px, pad.t); x.lineTo(px, h - pad.b); x.stroke();
    x.textAlign = px > w - 20 ? 'right' : px < pad.l + 14 ? 'left' : 'center';
    x.fillText(clock(t), px, h - 4);
  }
}

function drawChart() {
  const c = $('chart'), x = c.getContext('2d'), dpr = devicePixelRatio || 1, w = c.width / dpr, h = c.height / dpr;
  x.setTransform(dpr, 0, 0, dpr, 0, 0); x.clearRect(0, 0, w, h);
  const pad = { l: 26, r: 8, t: 8, b: 18 }, T = Math.max(state.opts.hours * 3600, sim.t), S = sim.series;
  const max = Math.max(4, ...S.map(s => Math.max(s.yard, s.docked)));
  axes(x, w, h, pad, T);
  x.textAlign = 'right'; x.fillStyle = css('--muted');
  for (const v of [0, Math.round(max / 2), max]) x.fillText(v, pad.l - 4, h - pad.b - (h - pad.t - pad.b) * v / max + 4);
  const line = (key, col) => {
    x.strokeStyle = col; x.lineWidth = 2; x.beginPath();
    S.forEach((s, k) => { const px = pad.l + (w - pad.l - pad.r) * s.t / T, py = h - pad.b - (h - pad.t - pad.b) * s[key] / max; k ? x.lineTo(px, py) : x.moveTo(px, py); });
    x.stroke();
  };
  line('docked', css('--accent')); line('waiting', css('--warn'));
  x.font = '11px system-ui'; x.textAlign = 'left';
  x.fillStyle = css('--accent'); x.fillText('on a door', pad.l + 6, pad.t + 10);
  x.fillStyle = css('--warn'); x.fillText('waiting for a door', pad.l + 70, pad.t + 10);
}

function drawGantt() {
  const c = $('gantt'), x = c.getContext('2d'), dpr = devicePixelRatio || 1, w = c.width / dpr, h = c.height / dpr;
  x.setTransform(dpr, 0, 0, dpr, 0, 0); x.clearRect(0, 0, w, h);
  const doors = sim.doors.filter(d => d.open), pad = { l: 26, r: 8, t: 4, b: 18 }, T = Math.max(state.opts.hours * 3600, sim.t);
  axes(x, w, h, pad, T);
  const rh = (h - pad.t - pad.b) / Math.max(1, doors.length);
  x.font = `${Math.min(10, rh)}px system-ui`; x.textAlign = 'right';
  doors.forEach((d, k) => {
    const y = pad.t + k * rh;
    x.fillStyle = css('--muted'); if (rh >= 7) x.fillText(d.name.replace('Dock ', ''), pad.l - 4, y + rh * 0.8);
    for (const seg of d.log) {
      const t1 = seg.t1 ?? sim.t, a = pad.l + (w - pad.l - pad.r) * seg.t0 / T, bb = pad.l + (w - pad.l - pad.r) * t1 / T;
      x.fillStyle = css(seg.dir === 'in' ? '--inb' : '--outb');
      x.fillRect(a, y + 1, Math.max(1, bb - a - 1), Math.max(1, rh - 2));
    }
  });
}

// ------------------------------------------------------------------ fleet map
const PPTS = [2, 3, 4, 6, 8, 10], REACHES = [2, 4, 6, 8, 10, 12];
async function sweep() {
  const btn = $('sweep'); btn.disabled = true;
  const runner = new DockSim(b); runner.fields = sim.fields;          // share the cached flow fields
  const res = [];
  state.heat = { res, opts: { ...state.opts } };
  for (const ppt of PPTS) for (const reach of REACHES) {
    runner.reset({ ...state.opts, seed: +$('seed').value || 7, ppt, reach });
    while (!runner.done) runner.step();
    const s = runner.summary();
    res.push({ ppt, reach, turn: s.turnaround, done: s.served === s.arrived, served: s.served, arrived: s.arrived, wait: s.maxWaiting });
    $('sweepStatus').textContent = `${res.length} / ${PPTS.length * REACHES.length}`;
    drawHeat();
    await new Promise(r => setTimeout(r, 0));
  }
  $('sweepStatus').textContent = 'done';
  btn.disabled = false;
}

function drawHeat() {
  const c = $('heat'), x = c.getContext('2d'), dpr = devicePixelRatio || 1, w = c.width / dpr, h = c.height / dpr;
  x.setTransform(dpr, 0, 0, dpr, 0, 0); x.clearRect(0, 0, w, h);
  if (!state.heat) return;
  const pad = { l: 44, r: 6, t: 6, b: 34 }, cw = (w - pad.l - pad.r) / REACHES.length, ch = (h - pad.t - pad.b) / PPTS.length;
  const lo = 25 * 60, hi = 120 * 60;
  x.font = '11px system-ui'; x.textAlign = 'center';
  for (const r of state.heat.res) {
    const i = REACHES.indexOf(r.reach), j = PPTS.indexOf(r.ppt), px = pad.l + i * cw, py = h - pad.b - (j + 1) * ch;
    const k = r.done ? Math.max(0, Math.min(1, (r.turn - lo) / (hi - lo))) : 1;
    x.fillStyle = heatColour(k); x.fillRect(px + 1, py + 1, cw - 2, ch - 2);
    x.fillStyle = k > 0.55 ? '#fff' : '#1d1f23';
    x.fillText(r.done ? Math.round(r.turn / 60) : '✕', px + cw / 2, py + ch / 2 + 4);
    if (r.ppt === state.opts.ppt && r.reach === state.opts.reach) { x.strokeStyle = css('--ink'); x.lineWidth = 2; x.strokeRect(px + 2, py + 2, cw - 4, ch - 4); }
  }
  x.fillStyle = css('--muted');
  REACHES.forEach((v, i) => x.fillText(v, pad.l + (i + 0.5) * cw, h - pad.b + 14));
  x.fillText('reach trucks', pad.l + (w - pad.l - pad.r) / 2, h - 3);
  x.textAlign = 'right';
  PPTS.forEach((v, j) => x.fillText(v, pad.l - 6, h - pad.b - (j + 0.5) * ch + 4));
  x.save(); x.translate(11, pad.t + (h - pad.t - pad.b) / 2); x.rotate(-Math.PI / 2); x.textAlign = 'center'; x.fillText('dock PPTs', 0, 0); x.restore();
}
// green (quick turnaround) to red (slow); ✕ = trucks still on site 4 h after the last arrival
function heatColour(k) {
  const stops = [[47, 158, 68], [252, 196, 25], [232, 89, 12], [201, 42, 42]];
  const f = k * (stops.length - 1), i = Math.min(stops.length - 2, Math.floor(f)), t = f - i;
  const c = stops[i].map((v, n) => Math.round(v + (stops[i + 1][n] - v) * t));
  return `rgb(${c})`;
}
