// dock.js — trucks loading and unloading at a distribution centre.
//
// Same building file and grid as the people sim, different "people":
//   trucks   drive through the yard on smooth paths and reverse onto a dock door
//   PPTs     (powered pallet trucks) carry pallets between a trailer and the
//            marshalling lane behind its door
//   reach    reach trucks carry pallets between the lanes and the racking
//
// Every vehicle follows a short script: a list of steps such as "drive to the
// door", "wait for the trailer to be free", "go in", "pick up a pallet". The
// dispatcher (once a second) hands the next job to the best free vehicle.

import { buildGrids, flowField, downhill, cellAt, toCell, idx } from './grid.js';
import { mulberry32 } from './sim.js';

export const DT = 0.2;
export const START_HOUR = 6;                       // the clock starts at 06:00
export const DEFAULTS = {
  trucksPerHour: 8, inboundShare: 0.5, doorsOpen: 10, ppt: 6, reach: 8, pallets: 26,
  hours: 8, gateTime: 90, dockOnTime: 120, dockOffTime: 240, seed: 7,
};

// vehicle sizes (m) and speeds (m/s)
const TRUCK = { cab: 4.6, trailer: 12.4, overhang: 1.2, width: 2.55, fwd: 4.5, rev: 1.0, accel: 0.7 };
const MHE = {
  ppt:   { label: 'Dock PPT',    speed: 2.2, laden: 1.8, len: 2.0, wid: 0.9 },
  reach: { label: 'Reach truck', speed: 2.5, laden: 2.0, len: 2.5, wid: 1.25 },
};
const LANE_SLOTS = 26, SLOT_PITCH = 1.05, LANE_Y0 = 4.0;  // marshalling lane: 26 pallets in a line
const RACK_LEVELS = [0, 2.2, 4.4, 6.6, 8.8, 11.0];
const MAST_SPEED = 0.4, HANDLE = 7, DROP = 6;            // m/s, seconds to pick up / put down

export class DockSim {
  constructor(building) {
    this.b = building;
    this.L = building.logistics;
    this.grid = buildGrids(building, { furniture: false, cell: 0.5, frameLevels: [this.L.dockLevel] });
    this.li = building.levels.findIndex(l => l.code === this.L.dockLevel);
    this.g = this.grid.levels[this.li];
    this.fields = new Map();                                   // flow fields, shared by every run
    this.layout();
  }

  // ------------------------------------------------------------------ layout
  layout() {
    const g = this.g, L = this.L, y = L.yard;
    // racking and floor-standing equipment are obstacles (with clearance for a truck's width)
    const block = (x0, y0, x1, y1, pad) => {
      const [ax, ay] = toCell(g, x0 - pad, y0 - pad), [bx, by] = toCell(g, x1 + pad, y1 + pad);
      for (let cy = Math.max(0, ay); cy <= Math.min(g.H - 1, by); cy++)
        for (let cx = Math.max(0, ax); cx <= Math.min(g.W - 1, bx); cx++) g.blocked[idx(g, cx, cy)] = 1;
    };
    for (const q of this.b.equipment)
      if (q.level === L.dockLevel && q.z0 < 2 && !/^EQ-(DL|DS|VR)$/.test(q.type)) block(q.x0, q.y0, q.x1, q.y1, q.type === 'EQ-RCK' ? 0.3 : 0.1);

    // aisles: the gaps between neighbouring rack runs in the same block
    this.aisles = [];
    const blocks = new Map();
    for (const r of L.racks) { const k = Math.round(r.y0); (blocks.get(k) || blocks.set(k, []).get(k)).push(r); }
    for (const runs of blocks.values()) {
      runs.sort((a, b) => a.x0 - b.x0);
      for (let k = 1; k < runs.length; k++) {
        const a = runs[k - 1], c = runs[k];
        if (c.x0 - a.x1 < 2.4) continue;
        const y0 = Math.max(a.y0, c.y0), y1 = Math.min(a.y1, c.y1);
        this.aisles.push({ i: this.aisles.length, x: (a.x1 + c.x0) / 2, y0, y1, mouth: y0 - 1.5, lock: null, h: Math.min(a.h, c.h) });
      }
    }

    // doors (the docks) and the marshalling lane behind each one
    this.doors = L.docks.map((d, i) => ({
      i, ...d, open: false, truck: null, lane: new Array(LANE_SLOTS).fill(null), trailerLock: null,
      active: { unload: 0, load: 0, pick: 0 }, busy: 0, log: [],
      laneX: d.x + 1.3, stripX: d.x - 0.3, wait: [d.x - 1.6, d.y + 2.6],
    }));
    this.laneMask = new Uint8Array(g.W * g.H);
    for (const d of this.doors)
      for (let j = 0; j < LANE_SLOTS; j++) {
        const i = cellAt(g, d.laneX, this.slotY(j)); if (i >= 0) this.laneMask[i] = 1;
      }

    // yard geometry (docks on the yard's north edge, holding bays on the south edge)
    const len = TRUCK.cab + TRUCK.trailer;
    this.yd = {
      dockY: y.y1 - 0.6,                       // trailer rear against the dock shelter
      laneW: y.y0 + 30, laneE: y.y0 + 36, laneX: y.y0 + 42,
      bayY: y.y0 + 0.5, len,
    };
    this.bays = L.trailerBays.filter(b => b.x - 29 > y.x0 + 1).map((b, i) => ({ i, ...b, truck: null }));
    // forklifts park facing their charger, on whichever side of it is open floor
    const spots = [];
    for (const c of L.chargers) for (const [dx, dy] of [[0, 1.8], [0, -1.8], [1.8, 0], [-1.8, 0]]) {
      const i = cellAt(g, c.x + dx, c.y + dy);
      if (i >= 0 && !g.blocked[i] && !g.outside[i]) { spots.push({ x: c.x + dx, y: c.y + dy, face: Math.atan2(-dy, -dx) }); break; }
    }
    this.homes = spots.length ? spots : [{ x: this.doors.at(-1).x + 20, y: this.doors.at(-1).y + 3, face: 0 }];
  }

  slotY(j) { return this.L.docks[0].y + LANE_Y0 + j * SLOT_PITCH; }

  // a flow field to a set of target points (cached by name)
  field(key) {
    let f = this.fields.get(key);
    if (f) return f;
    const g = this.g, src = new Map(), [kind, a] = key.split(':'), add = (x, y) => { const i = cellAt(g, x, y); if (i >= 0 && !g.blocked[i]) src.set(i, 0); };
    if (kind === 'door') { const d = this.doors[+a]; add(...d.wait); }
    else if (kind === 'strip') { const d = this.doors[+a]; for (let y = this.slotY(0); y <= this.slotY(LANE_SLOTS - 1); y += 0.5) add(d.stripX, y); }
    else if (kind === 'aisle') { const s = this.aisles[+a]; add(s.x, s.mouth); add(s.x, s.mouth - 0.5); }
    else if (kind === 'home') for (const c of this.homes) add(c.x, c.y);
    const lane = this.laneMask;
    f = flowField(g, src, i => (lane[i] ? 4 : 1));
    this.fields.set(key, f);
    return f;
  }

  // ------------------------------------------------------------------ reset
  reset(opts = {}) {
    const o = this.o = { ...DEFAULTS, ...opts };
    this.rand = mulberry32(o.seed);
    this.t = 0; this.done = false; this.events = []; this.series = [];
    this.trucks = []; this.vehicles = [];
    this.stats = { palletsIn: 0, palletsOut: 0, stock: 0, laneFullStops: 0 };
    for (const a of this.aisles) a.lock = null;
    for (const b of this.bays) b.truck = null;
    // open the doors nearest the middle of the dock face
    const docks = this.doors.filter(d => d.kind === 'dock'), mid = (docks[0].x + docks.at(-1).x) / 2;
    const open = new Set([...docks].sort((a, b) => Math.abs(a.x - mid) - Math.abs(b.x - mid)).slice(0, o.doorsOpen));
    for (const d of this.doors) {
      Object.assign(d, { open: open.has(d), truck: null, trailerLock: null, busy: 0, log: [] });
      d.lane.fill(null); d.active = { unload: 0, load: 0, pick: 0 };
    }
    // the day's arrivals (Poisson), inbound or outbound
    this.schedule = [];
    for (let t = this.exp(o.trucksPerHour); t < o.hours * 3600; t += this.exp(o.trucksPerHour))
      this.schedule.push({ t, dir: this.rand() < o.inboundShare ? 'in' : 'out' });
    this.next = 0;
    // forklifts start on charge in the MHE room
    let n = 0;
    for (const role of ['ppt', 'reach'])
      for (let k = 0; k < o[role]; k++) {
        const c = this.homes[n % this.homes.length];
        this.vehicles.push({ id: n++, role, P: MHE[role], x: c.x, y: c.y, h: c.face, vx: 0, vy: 0,
          home: c, plan: [], job: null, load: null, mast: 0, idle: 999, busyT: 0, stuck: 0, ghost: 0, state: 'idle' });
      }
    this.sample();
  }

  exp(perHour) { return -Math.log(1 - this.rand()) * 3600 / perHour; }

  log(msg, kind = '') { this.events.push({ t: this.t, msg, kind }); }

  // ------------------------------------------------------------------ step
  step() {
    const o = this.o;
    this.t += DT;
    while (this.next < this.schedule.length && this.schedule[this.next].t <= this.t) {
      if (!this.spawn(this.schedule[this.next])) break;           // the road is blocked: try again next step
      this.next++;
    }
    for (const tr of this.trucks) this.updateTruck(tr);
    if (Math.floor(this.t) !== Math.floor(this.t - DT)) { this.serveQueue(); this.dispatch(); }
    for (const v of this.vehicles) this.updateVehicle(v);
    for (const d of this.doors) if (d.truck) d.busy += DT;
    if (Math.floor(this.t / 60) !== Math.floor((this.t - DT) / 60)) this.sample();
    const live = this.trucks.some(tr => tr.state !== 'gone');
    if (this.next >= this.schedule.length && !live && this.t > 60) { this.done = true; this.sample(); }
    if (this.t > (o.hours + 4) * 3600) { this.done = true; this.log('Stopped: 4 hours after the last arrival', 'warn'); }
  }

  sample() {
    const tr = this.trucks.filter(t => t.state !== 'gone');
    const lanePallets = this.doors.reduce((n, d) => n + d.lane.filter(Boolean).length, 0);
    this.series.push({
      t: this.t,
      yard: tr.filter(t => !['working', 'docking', 'undocking'].includes(t.state)).length,
      waiting: tr.filter(t => ['holding', 'gateWait'].includes(t.state)).length,
      docked: tr.filter(t => ['working', 'docking', 'undocking'].includes(t.state)).length,
      lane: lanePallets,
      ppt: this.vehicles.filter(v => v.role === 'ppt' && v.job).length,
      reach: this.vehicles.filter(v => v.role === 'reach' && v.job).length,
    });
  }

  // ================================================================== trucks
  spawn(s) {
    const G = this.L.gate;
    const roadY = (G ? G.yRoad : this.L.yard.y0 - 20) - 4;
    const x0 = (G ? G.xIn : this.L.yard.x1) - 70;
    for (const t of this.trucks) if (t.state !== 'gone' && Math.hypot(t.F[0] - x0, t.F[1] - roadY) < 22) return false;
    const tr = {
      id: this.trucks.length + 1, dir: s.dir, pallets: this.o.pallets, arrive: s.t, spawnT: this.t,
      cargo: s.dir === 'in' ? this.o.pallets : 0, unclaimed: s.dir === 'in' ? this.o.pallets : 0, loadClaimed: 0,
      order: 0, door: null, bay: null, state: 'road', timer: 0, move: null, blocked: 0, ghost: 0,
      F: [x0, roadY], H: [x0 - TRUCK.cab, roadY], R: [x0 - TRUCK.cab - TRUCK.trailer, roadY], v: 0,
      times: { arrive: s.t },
    };
    this.trucks.push(tr);
    this.drive(tr, [tr.F, [G.xIn, roadY], [G.xIn, G.yBarrier - 1.5]], 'fwd', () => { tr.state = 'gate'; tr.timer = this.o.gateTime; });
    return true;
  }

  // follow a path: the cab front (forwards) or the trailer rear (reversing) runs along it
  drive(tr, pts, mode, onDone) {
    tr.move = { path: makePath(pts, mode === 'rev' ? 9 : 10), s: 0, mode, onDone };
    tr.v = 0;
  }

  updateTruck(tr) {
    if (tr.state === 'gone') return;
    if (tr.timer > 0) {                                  // a stop: gate, docking, paperwork
      tr.timer -= DT;
      if (tr.state === 'docking') {                      // settle square to the door
        const d = tr.door, k = 0.05, H = [d.x, this.yd.dockY - TRUCK.trailer], F = [d.x, H[1] - TRUCK.cab];
        tr.H = [tr.H[0] + (H[0] - tr.H[0]) * k, tr.H[1] + (H[1] - tr.H[1]) * k];
        tr.F = [tr.F[0] + (F[0] - tr.F[0]) * k, tr.F[1] + (F[1] - tr.F[1]) * k];
      }
      if (tr.timer <= 0) this.timerDone(tr);
      return;
    }
    const m = tr.move;
    if (!m) return;
    const left = m.path.len - m.s, vmax = m.mode === 'rev' ? TRUCK.rev : TRUCK.fwd;
    let v = Math.min(vmax, tr.v + TRUCK.accel * DT, Math.sqrt(2 * TRUCK.accel * Math.max(0, left)) + 0.15);
    if (tr.ghost > 0) tr.ghost -= DT;
    else if (this.truckAhead(tr, m)) {
      v = 0; tr.blocked += DT;
      if (tr.blocked > 30) { tr.ghost = 12; tr.blocked = 0; }
    } else tr.blocked = 0;
    tr.v = v;
    m.s = Math.min(m.path.len, m.s + v * DT);
    const p = m.path.at(m.s);
    if (m.mode === 'fwd') { tr.F = p; tr.H = drag(tr.H, tr.F, TRUCK.cab); tr.R = drag(tr.R, tr.H, TRUCK.trailer); }
    else { tr.R = p; tr.H = drag(tr.H, tr.R, TRUCK.trailer); tr.F = drag(tr.F, tr.H, TRUCK.cab); }
    if (m.s >= m.path.len - 0.01) { tr.move = null; tr.v = 0; m.onDone?.(); }
  }

  // is another truck in the way of the point that leads this one?
  truckAhead(tr, m) {
    const lead = m.mode === 'fwd' ? tr.F : tr.R;
    const k = Math.min(m.path.len, m.s + 1), q = m.path.at(k);
    let dx = q[0] - lead[0], dy = q[1] - lead[1]; const n = Math.hypot(dx, dy) || 1; dx /= n; dy /= n;
    for (const o of this.trucks) {
      if (o === tr || o.state === 'gone') continue;
      if (Math.abs(o.F[0] - lead[0]) > 40 || Math.abs(o.F[1] - lead[1]) > 40) continue;
      for (const a of [2.5, 5, 7 + tr.v * 1.5]) {
        const px = lead[0] + dx * a, py = lead[1] + dy * a;
        if (segDist(px, py, o.F, o.H) < 2.4 || segDist(px, py, o.H, o.R) < 2.4) return true;
      }
    }
    return false;
  }

  timerDone(tr) {
    const st = tr.state;
    if (st === 'gate') { tr.times.gateIn = this.t; this.log(`Truck ${tr.id} (${tr.dir === 'in' ? 'inbound' : 'outbound'}) checked in at the gate`); this.allocate(tr); }
    else if (st === 'docking') { tr.state = 'working'; tr.times.docked = this.t; this.log(`Truck ${tr.id} on ${tr.door.name}: ${tr.dir === 'in' ? 'unloading' : 'loading'} starts`); }
    else if (st === 'undocking') this.leave(tr);
    else if (st === 'exitGate') {
      tr.state = 'out';
      const G = this.L.gate, roadY = G.yRoad - 4;
      this.drive(tr, [tr.F, [G.xOut, roadY], [G.xOut + 80, roadY]], 'fwd', () => { tr.state = 'gone'; tr.times.gone = this.t; });
    }
  }

  // give a truck a door, or a holding bay, or keep it at the gate
  allocate(tr) {
    const door = this.freeDoor(tr);
    if (door) return this.toDoor(tr, door);
    const bay = this.bays.filter(b => !b.truck).sort((a, b) => b.x - a.x)[0];
    if (!bay) { tr.state = 'gateWait'; this.log(`Yard full: truck ${tr.id} waits at the gate`, 'warn'); return; }
    bay.truck = tr; tr.bay = bay; tr.state = 'toBay';
    const yd = this.yd, G = this.L.gate;
    this.drive(tr, [tr.F, [G.xIn, yd.laneW - 26], [G.xIn - 48, yd.laneW - 26], [G.xIn - 63, yd.laneW], [bay.x - 29, yd.laneW]], 'fwd', () => {
      this.drive(tr, [tr.R, [bay.x, yd.laneW], [bay.x, yd.bayY]], 'rev', () => { tr.state = 'holding'; tr.times.held = this.t; });
    });
  }

  freeDoor() {
    const free = this.doors.filter(d => d.open && !d.truck);
    if (!free.length) return null;
    const fill = d => d.lane.filter(Boolean).length;
    return free.sort((a, b) => fill(a) - fill(b) || a.i - b.i)[0];
  }

  toDoor(tr, door) {
    door.truck = tr; tr.door = door; tr.times.door = this.t;
    door.log.push({ t0: this.t, dir: tr.dir, id: tr.id });
    if (tr.dir === 'out') tr.order = tr.pallets;                  // picking starts as soon as the door is booked
    const yd = this.yd, G = this.L.gate;
    const reverse = lane => () => { tr.state = 'dockRev'; this.drive(tr, [tr.R, [door.x, lane], [door.x, yd.dockY]], 'rev', () => { tr.state = 'docking'; tr.timer = this.o.dockOnTime; }); };
    tr.state = 'toDock';
    if (tr.bay) {                                                  // pull out of the holding bay
      const b = tr.bay; b.truck = null; tr.bay = null;
      if (door.x - 29 < b.x - 25) this.drive(tr, [tr.F, [b.x, yd.laneW], [door.x - 29, yd.laneW]], 'fwd', reverse(yd.laneW));
      else this.drive(tr, [tr.F, [b.x, yd.laneE], [door.x + 29, yd.laneE]], 'fwd', reverse(yd.laneE));
    } else this.drive(tr, [tr.F, [G.xIn, yd.laneW - 26], [G.xIn - 48, yd.laneW - 26], [G.xIn - 63, yd.laneW], [door.x - 29, yd.laneW]], 'fwd', reverse(yd.laneW));
  }

  // when a door frees up, the truck that has waited longest gets it
  serveQueue() {
    const waiting = this.trucks.filter(t => (t.state === 'holding' || t.state === 'gateWait') && !t.move).sort((a, b) => a.times.gateIn - b.times.gateIn);
    for (const tr of waiting) {
      const door = this.freeDoor();
      if (door) this.toDoor(tr, door);
      else if (tr.state === 'gateWait') { if (this.bays.some(b => !b.truck)) this.allocate(tr); }
      else break;
    }
    // a working truck is finished when every pallet is off (inbound) or on (outbound)
    for (const tr of this.trucks) {
      if (tr.state !== 'working') continue;
      const finished = tr.dir === 'in' ? tr.cargo === 0 && tr.unclaimed === 0 : tr.cargo === tr.pallets;
      if (finished && tr.door.trailerLock === null) { tr.state = 'undocking'; tr.timer = this.o.dockOffTime; tr.times.workDone = this.t; }
    }
  }

  leave(tr) {
    const d = tr.door, yd = this.yd, G = this.L.gate;
    d.truck = null; d.log.at(-1).t1 = this.t;
    tr.state = 'leaving'; tr.times.undocked = this.t;
    this.log(`Truck ${tr.id} leaves ${d.name} (${tr.dir === 'in' ? 'unloaded' : 'loaded'} ${tr.pallets} pallets)`);
    this.drive(tr, [tr.F, [d.x, yd.laneX], [G.xIn - 40, yd.laneX], [G.xIn - 28, yd.laneW - 16], [G.xOut, yd.laneW - 18], [G.xOut, G.yBarrier - 1.5]], 'fwd',
      () => { tr.state = 'exitGate'; tr.timer = 20; });
  }

  // ================================================================== forklifts
  // The dispatcher: every free vehicle takes the best job it can do right now.
  dispatch() {
    for (const v of this.vehicles) {
      if (v.job || (v.plan.length && !v.homing)) continue;
      const job = v.role === 'ppt' ? this.pptJob(v) : this.reachJob(v);
      if (!job) continue;
      v.plan = []; v.homing = false; v.job = job.kind; v.idle = 0;
      job.start();
    }
  }

  freeSlot(d) { for (let j = 0; j < LANE_SLOTS; j++) if (!d.lane[j]) return j; return -1; }

  pptJob(v) {
    let best = null;
    for (const d of this.doors) {
      const tr = d.truck;
      if (!tr || tr.state !== 'working') continue;
      const wait = (this.t - tr.times.docked) / 20, dist = Math.hypot(v.x - d.x, v.y - d.y);
      if (tr.dir === 'in' && tr.unclaimed > 0 && d.active.unload < 2) {
        const j = this.freeSlot(d);
        if (j < 0) { if (!tr.laneFull) { tr.laneFull = true; this.stats.laneFullStops++; this.log(`${d.name}: lane full, unloading paused`, 'warn'); } continue; }
        const sc = dist - wait;
        if (!best || sc < best.sc) best = { sc, kind: 'unload', start: () => this.unload(v, d, tr, j) };
      }
      if (tr.dir === 'out' && tr.loadClaimed < tr.pallets && d.active.load < 2) {
        const j = d.lane.findIndex(s => s && s.dir === 'out' && s.ready && !s.claimed);
        if (j < 0) continue;
        const sc = dist - wait;
        if (!best || sc < best.sc) best = { sc, kind: 'load', start: () => this.load(v, d, tr, j) };
      }
    }
    return best;
  }

  reachJob(v) {
    let best = null;
    for (const d of this.doors) {
      const dist = Math.hypot(v.x - d.laneX, v.y - (d.y + 18)), fill = d.lane.filter(Boolean).length / LANE_SLOTS;
      const j = d.lane.findIndex(s => s && s.dir === 'in' && s.ready && !s.claimed);
      if (j >= 0) { const sc = dist - fill * 60; if (!best || sc < best.sc) best = { sc, kind: 'putaway', start: () => this.putaway(v, d, j) }; }
      const tr = d.truck;
      if (tr && tr.dir === 'out' && tr.order > 0 && d.active.pick < 3) {
        const k = this.freeSlot(d);
        if (k >= 0) { const sc = dist + (tr.state === 'working' ? -40 : 0); if (!best || sc < best.sc) best = { sc, kind: 'pick', start: () => this.pick(v, d, tr, k) }; }
      }
    }
    return best;
  }

  // ---- the four jobs, written as scripts
  unload(v, d, tr, j) {
    const p = --tr.unclaimed;                                     // the rear-most pallet still on board
    d.lane[j] = { dir: 'in', ready: false, claimed: false };
    d.active.unload++;
    const [px, py] = this.trailerSpot(d, p);
    v.plan = [
      { k: 'go', key: 'door:' + d.i }, { k: 'line', to: d.wait },
      { k: 'lock', on: d, f: 'trailerLock' },
      { k: 'line', to: [d.x, d.y + 1.2] }, { k: 'line', to: [px, py], slow: true },
      { k: 'wait', s: HANDLE, face: -Math.PI / 2 },
      { k: 'do', fn: () => { tr.cargo--; v.load = 'in'; } },
      { k: 'line', to: [d.x, d.y + 1.2], slow: true },
      { k: 'do', fn: () => { d.trailerLock = null; } },
      { k: 'go', key: 'strip:' + d.i }, { k: 'line', to: [d.stripX, this.slotY(j)] },
      { k: 'wait', s: DROP, face: 0 },
      { k: 'do', fn: () => { v.load = null; d.lane[j].ready = true; d.active.unload--; this.stats.palletsIn++; this.finish(v); } },
    ];
  }

  load(v, d, tr, j) {
    const p = tr.loadClaimed++;
    d.lane[j].claimed = true; d.active.load++;
    const [px, py] = this.trailerSpot(d, p);
    v.plan = [
      { k: 'go', key: 'strip:' + d.i }, { k: 'line', to: [d.stripX, this.slotY(j)] },
      { k: 'wait', s: HANDLE, face: 0 },
      { k: 'do', fn: () => { d.lane[j] = null; v.load = 'out'; } },
      { k: 'go', key: 'door:' + d.i }, { k: 'line', to: d.wait },
      { k: 'lock', on: d, f: 'trailerLock' },
      { k: 'line', to: [d.x, d.y + 1.2] }, { k: 'line', to: [px, py], slow: true },
      { k: 'wait', s: DROP, face: -Math.PI / 2 },
      { k: 'do', fn: () => { tr.cargo++; v.load = null; this.stats.palletsOut++; } },
      { k: 'line', to: [d.x, d.y + 1.2], slow: true },
      { k: 'do', fn: () => { d.trailerLock = null; d.active.load--; this.finish(v); } },
    ];
  }

  putaway(v, d, j) {
    d.lane[j].claimed = true;
    const [a, y, h] = this.rackSlot(d);
    v.plan = [
      { k: 'go', key: 'strip:' + d.i }, { k: 'line', to: [d.stripX, this.slotY(j)] },
      { k: 'wait', s: HANDLE, face: 0 },
      { k: 'do', fn: () => { d.lane[j] = null; v.load = 'in'; } },
      ...this.rackTrip(v, a, y, h, () => { v.load = null; this.stats.stock++; }),
      { k: 'do', fn: () => this.finish(v) },
    ];
  }

  pick(v, d, tr, j) {
    tr.order--;
    d.lane[j] = { dir: 'out', ready: false, claimed: false };
    d.active.pick++;
    const [a, y, h] = this.rackSlot(d);
    v.plan = [
      ...this.rackTrip(v, a, y, h, () => { v.load = 'out'; this.stats.stock--; }),
      { k: 'go', key: 'strip:' + d.i }, { k: 'line', to: [d.stripX, this.slotY(j)] },
      { k: 'wait', s: DROP, face: 0 },
      { k: 'do', fn: () => { v.load = null; d.lane[j].ready = true; d.active.pick--; this.finish(v); } },
    ];
  }

  // into an aisle (one truck per aisle), raise the mast, swap the pallet, back out
  rackTrip(v, a, y, h, swap) {
    return [
      { k: 'go', key: 'aisle:' + a.i }, { k: 'line', to: [a.x, a.mouth] },
      { k: 'lock', on: a, f: 'lock' },
      { k: 'line', to: [a.x, y], aisle: true },
      { k: 'mast', h }, { k: 'wait', s: HANDLE, face: Math.PI }, { k: 'do', fn: swap }, { k: 'mast', h: 0 },
      { k: 'line', to: [a.x, a.mouth], aisle: true },
      { k: 'do', fn: () => { a.lock = null; } },
    ];
  }

  // a random rack location, in one of the three nearest of five random free aisles
  rackSlot(d) {
    const pool = this.aisles.filter(a => !a.lock);
    const picks = [];
    for (let k = 0; k < 5 && pool.length; k++) picks.push(pool[Math.floor(this.rand() * pool.length)]);
    picks.sort((p, q) => Math.abs(p.x - d.x) + p.mouth - (Math.abs(q.x - d.x) + q.mouth));
    const a = picks[0] || this.aisles[0];
    const y = a.y0 + 1 + this.rand() * (a.y1 - a.y0 - 2);
    const h = RACK_LEVELS[Math.floor(this.rand() * RACK_LEVELS.length)];
    return [a, y, h];
  }

  // where pallet p sits in a docked trailer (p = 0 is front-left), and where a PPT stops to reach it
  trailerSpot(d, p) {
    const row = Math.floor(p / 2), col = p % 2 ? 0.6 : -0.6;
    const front = this.yd.dockY - TRUCK.trailer - TRUCK.overhang;
    return [d.x + col * 0.5, front + 0.55 + row * 1.0 + 1.7];
  }

  finish(v) { v.job = null; v.idle = 0; }

  updateVehicle(v) {
    if (v.job) v.busyT += DT;
    if (v.ghost > 0) v.ghost -= DT;
    const s = v.plan[0];
    v.vx = 0; v.vy = 0;
    if (!s) {
      v.state = 'idle'; v.idle += DT;
      if (v.nudge) {                                       // someone needs to get past: step aside
        const [dx, dy, side] = v.nudge, sx = -dy * side, sy = dx * side, i = cellAt(this.g, v.x + sx * 0.4, v.y + sy * 0.4);
        if (i >= 0 && !this.g.blocked[i]) { v.x += sx * 0.8 * DT; v.y += sy * 0.8 * DT; }
        v.nudge = null;
      }
      if (v.idle > 25 && Math.hypot(v.x - v.home.x, v.y - v.home.y) > 1) {   // nothing to do: go back to charge
        v.homing = true; v.plan = [{ k: 'go', key: 'home' }, { k: 'line', to: [v.home.x, v.home.y] }, { k: 'wait', s: 1, face: v.home.face }, { k: 'do', fn: () => { v.homing = false; } }];
      }
      return;
    }
    v.state = v.homing ? 'home' : v.job || 'idle';
    const laden = v.load ? v.P.laden : v.P.speed;
    switch (s.k) {
      case 'go': {
        const f = this.field(s.key), i = cellAt(this.g, v.x, v.y);
        if (i < 0 || f[i] < 0.6 || f[i] >= flowField.INF) { v.plan.shift(); break; }
        const [dx, dy] = downhill(this.g, f, v.x, v.y);
        if (!dx && !dy) { v.plan.shift(); break; }
        const sp = this.clear(v, dx, dy) ? laden : 0;
        this.moveVehicle(v, dx * sp, dy * sp);
        break;
      }
      case 'line': {
        const [tx, ty] = s.to, dx = tx - v.x, dy = ty - v.y, dist = Math.hypot(dx, dy);
        const sp = Math.min(dist / DT, s.slow ? 1.0 : s.aisle ? 1.6 : laden * 0.8);
        if (dist < 0.05) { v.x = tx; v.y = ty; v.plan.shift(); break; }
        const ok = s.slow || s.aisle || this.clear(v, dx / dist, dy / dist);
        this.moveVehicle(v, ok ? dx / dist * sp : 0, ok ? dy / dist * sp : 0, s.slow);
        break;
      }
      case 'wait': {
        s.left ??= s.s;
        if (s.face !== undefined) v.h = turn(v.h, s.face, 4 * DT);
        if ((s.left -= DT) <= 0) v.plan.shift();
        break;
      }
      case 'mast': {
        const d = s.h - v.mast, st = MAST_SPEED * DT;
        if (Math.abs(d) <= st) { v.mast = s.h; v.plan.shift(); } else v.mast += Math.sign(d) * st;
        break;
      }
      case 'lock': {
        if (s.on[s.f] === null || s.on[s.f] === v) { s.on[s.f] = v; v.plan.shift(); }
        break;
      }
      case 'do': v.plan.shift(); s.fn(); break;
    }
  }

  moveVehicle(v, vx, vy, reverse = false) {
    v.vx = vx; v.vy = vy;
    v.x += vx * DT; v.y += vy * DT;
    const sp = Math.hypot(vx, vy);
    if (sp > 0.05) v.h = turn(v.h, Math.atan2(vy, vx) + (reverse && vy > 0 ? Math.PI : 0), 5 * DT);
  }

  // Is the way ahead clear of other vehicles? A vehicle is in the way if it is ahead and
  // overlaps sideways. Parked (idle) vehicles step aside instead. Mutual blocks are broken
  // by id; anything stuck for 8 s squeezes past.
  clear(v, dx, dy) {
    if (v.ghost > 0) return true;
    v.blockedBy = null;
    for (const o of this.vehicles) {
      if (o === v) continue;
      const rx = o.x - v.x, ry = o.y - v.y;
      if (Math.abs(rx) > 3 || Math.abs(ry) > 3) continue;
      const ahead = rx * dx + ry * dy, side = Math.abs(-rx * dy + ry * dx);
      if (ahead <= 0 || ahead > (v.P.len + o.P.len) / 2 + 0.6 || side > (v.P.wid + o.P.wid) / 2 + 0.15) continue;
      if (!o.plan.length) { o.nudge = [dx, dy, side < 0.05 ? 1 : Math.sign(-rx * dy + ry * dx)]; continue; }
      if (o.blockedBy === v && v.id < o.id) continue;
      v.blockedBy = o;
    }
    if (!v.blockedBy) { v.stuck = 0; return true; }
    if ((v.stuck += DT) > 8) { v.ghost = 3; v.stuck = 0; }
    return false;
  }

  // ================================================================== results
  summary() {
    const done = this.trucks.filter(t => t.times.gone);
    const avg = (a, f) => a.length ? a.reduce((s, x) => s + f(x), 0) / a.length : 0;
    const T = Math.max(1, this.t), open = this.doors.filter(d => d.open);
    return {
      arrived: this.trucks.length, served: done.length,
      turnaround: avg(done, t => t.times.gone - t.times.arrive),
      yardWait: avg(done, t => (t.times.door ?? t.times.gateIn) - t.times.gateIn),
      onDoor: avg(done, t => t.times.undocked - t.times.docked),
      maxTurn: done.reduce((m, t) => Math.max(m, t.times.gone - t.times.arrive), 0),
      palletsIn: this.stats.palletsIn, palletsOut: this.stats.palletsOut,
      perHour: (this.stats.palletsIn + this.stats.palletsOut) / (T / 3600),
      doorUse: open.length ? open.reduce((s, d) => s + d.busy, 0) / (open.length * T) : 0,
      pptUse: avg(this.vehicles.filter(v => v.role === 'ppt'), v => v.busyT / T),
      reachUse: avg(this.vehicles.filter(v => v.role === 'reach'), v => v.busyT / T),
      maxWaiting: this.series.reduce((m, s) => Math.max(m, s.waiting), 0),
      laneFullStops: this.stats.laneFullStops,
    };
  }
}

// ---------------------------------------------------------------- geometry helpers
function drag(p, lead, d) {
  const dx = p[0] - lead[0], dy = p[1] - lead[1], n = Math.hypot(dx, dy) || 1;
  return [lead[0] + dx / n * d, lead[1] + dy / n * d];
}

function segDist(px, py, a, b) {
  const dx = b[0] - a[0], dy = b[1] - a[1], L2 = dx * dx + dy * dy || 1;
  const t = Math.max(0, Math.min(1, ((px - a[0]) * dx + (py - a[1]) * dy) / L2));
  return Math.hypot(a[0] + t * dx - px, a[1] + t * dy - py);
}

function turn(h, target, max) {
  let d = target - h;
  while (d > Math.PI) d -= 2 * Math.PI;
  while (d < -Math.PI) d += 2 * Math.PI;
  return h + Math.max(-max, Math.min(max, d));
}

// A polyline with rounded corners, sampled every 0.25 m. at(s) gives the point s metres along.
export function makePath(pts, r = 10) {
  const out = [pts[0]];
  for (let k = 1; k < pts.length - 1; k++) {
    const A = out.at(-1), B = pts[k], C = pts[k + 1];
    const l1 = Math.hypot(B[0] - A[0], B[1] - A[1]), l2 = Math.hypot(C[0] - B[0], C[1] - B[1]);
    if (l1 < 1e-6 || l2 < 1e-6) continue;
    const c = Math.min(r, l1 / 2, l2 / 2);
    const P = [B[0] + (A[0] - B[0]) / l1 * c, B[1] + (A[1] - B[1]) / l1 * c];
    const Q = [B[0] + (C[0] - B[0]) / l2 * c, B[1] + (C[1] - B[1]) / l2 * c];
    for (let i = 0; i <= 12; i++) {
      const t = i / 12, u = 1 - t;
      out.push([u * u * P[0] + 2 * u * t * B[0] + t * t * Q[0], u * u * P[1] + 2 * u * t * B[1] + t * t * Q[1]]);
    }
  }
  out.push(pts.at(-1));
  // resample at a fixed step so at(s) is a quick lookup
  const xs = [out[0][0]], ys = [out[0][1]], STEP = 0.25;
  let len = 0, next = STEP;
  for (let k = 1; k < out.length; k++) {
    const [ax, ay] = out[k - 1], [bx, by] = out[k], L = Math.hypot(bx - ax, by - ay);
    while (next <= len + L) { const t = (next - len) / L; xs.push(ax + (bx - ax) * t); ys.push(ay + (by - ay) * t); next += STEP; }
    len += L;
  }
  xs.push(out.at(-1)[0]); ys.push(out.at(-1)[1]);
  const n = xs.length, tail = Math.max(1e-6, len - (n - 2) * STEP);
  return {
    len, pts: out,
    at(s) {
      s = Math.max(0, Math.min(len, s));
      const i = Math.min(n - 2, Math.floor(s / STEP)), k = i === n - 2 ? (s - i * STEP) / tail : s / STEP - i;
      return [xs[i] + (xs[i + 1] - xs[i]) * k, ys[i] + (ys[i + 1] - ys[i]) * k];
    },
  };
}

export const clock = s => { const m = Math.floor(s / 60) + START_HOUR * 60; return `${String(Math.floor(m / 60) % 24).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`; };
export const mins = s => `${Math.round(s / 60)} min`;
export { MHE, TRUCK, LANE_SLOTS, RACK_LEVELS };
