// dock3d.js — a three.js view of the dock sim. It only draws; the engine never knows about 3D.
// Axes: building x → three X, building y (north) → three -Z, height → three Y (absolute metres).

import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { TRUCK, LANE_SLOTS, RACK_LEVELS } from './engine/dock.js';

const MAX_TRUCKS = 90, MAX_MHE = 40;

export class DockView3D {
  constructor(container, sim, css) {
    this.sim = sim; this.b = sim.b; this.L = sim.L; this.css = css;
    this.opts = { wallH: 2.5, rack: 1 };
    const y = this.L.yard;
    this.cx = (y.x0 + y.x1) / 2 - 30; this.cy = 20;
    this.zYard = this.b.levels.find(l => l.code === this.L.yardLevel).elevation;
    this.zDock = this.b.levels.find(l => l.code === this.L.dockLevel).elevation;

    this.renderer = new THREE.WebGLRenderer({ antialias: true });
    this.renderer.setPixelRatio(Math.min(2, devicePixelRatio || 1));
    container.appendChild(this.renderer.domElement);
    this.el = this.renderer.domElement;
    this.scene = new THREE.Scene();
    this.camera = new THREE.PerspectiveCamera(38, 1, 0.5, 3000);
    this.controls = new OrbitControls(this.camera, this.el);
    this.controls.enableDamping = true; this.controls.maxPolarAngle = Math.PI * 0.48;
    this.camera.position.set(this.X(60), 150, this.Z(-170));
    this.controls.target.set(this.X(80), 0, this.Z(-5));
    this.scene.add(new THREE.HemisphereLight(0xffffff, 0x777777, 2.0));
    const sun = new THREE.DirectionalLight(0xffffff, 1.5); sun.position.set(-60, 120, 80); this.scene.add(sun);

    this.static = new THREE.Group(); this.scene.add(this.static);
    const box = () => new THREE.BoxGeometry(1, 1, 1);
    const inst = (n, mat) => { const m = new THREE.InstancedMesh(box(), mat, n); m.instanceMatrix.setUsage(THREE.DynamicDrawUsage); m.frustumCulled = false; m.count = 0; this.scene.add(m); return m; };
    const lam = o => new THREE.MeshLambertMaterial(o);
    this.cabs = inst(MAX_TRUCKS, lam({}));
    this.chassis = inst(MAX_TRUCKS * 2, lam({ color: 0x2b2d31 }));
    this.trailers = inst(MAX_TRUCKS, lam({ color: 0xffffff, transparent: true, opacity: 0.3, depthWrite: false }));
    this.beds = inst(MAX_TRUCKS, lam({ color: 0x8d8f94 }));
    this.cargo = inst(MAX_TRUCKS * 26, lam({}));
    this.lane = inst(this.sim.doors.length * LANE_SLOTS, lam({}));
    this.mhe = inst(MAX_MHE, lam({}));
    this.masts = inst(MAX_MHE, lam({ color: 0x3a3d42 }));
    this.forks = inst(MAX_MHE, lam({}));
    this.panels = inst(this.sim.doors.length, lam({ color: 0xb8bcc2 }));
    this._m = new THREE.Matrix4(); this._q = new THREE.Quaternion(); this._s = new THREE.Vector3(); this._p = new THREE.Vector3(); this._c = new THREE.Color(); this._up = new THREE.Vector3(0, 1, 0);
  }

  X(x) { return x - this.cx; }
  Z(y) { return -(y - this.cy); }
  resize(w, h) { this.renderer.setSize(w, h); this.camera.aspect = w / h; this.camera.updateProjectionMatrix(); }
  reset() { this.following = null; }

  // put a w(across) × l(along) × h box centred on (x, y), bottom at z, turned to angle a
  put(mesh, k, x, y, z, l, w, h, a, col) {
    this._q.setFromAxisAngle(this._up, a);
    this._m.compose(this._p.set(this.X(x), z + h / 2, this.Z(y)), this._q, this._s.set(l, h, w));
    mesh.setMatrixAt(k, this._m);
    if (col !== undefined) mesh.setColorAt(k, this._c.set(col));
  }

  rebuild() {
    for (const c of [...this.static.children]) { this.static.remove(c); c.geometry?.dispose(); c.material?.dispose(); }
    const css = this.css, L = this.L, y = L.yard, G = L.gate;
    this.renderer.setClearColor(new THREE.Color(css('--bg')));
    const boxes = (list, mat) => {
      const m = new THREE.InstancedMesh(new THREE.BoxGeometry(1, 1, 1), mat, Math.max(1, list.length));
      list.forEach(([x0, y0, x1, y1, z0, z1, col], k) => {
        this._m.compose(this._p.set(this.X((x0 + x1) / 2), (z0 + z1) / 2, this.Z((y0 + y1) / 2)), this._q.identity(), this._s.set(Math.max(0.02, x1 - x0), Math.max(0.02, z1 - z0), Math.max(0.02, y1 - y0)));
        m.setMatrixAt(k, this._m); if (col) m.setColorAt(k, this._c.set(col));
      });
      m.count = list.length; this.static.add(m); return m;
    };
    const zy = this.zYard, zd = this.zDock;
    // ground, roads, yard, bay markings
    const ground = new THREE.Mesh(new THREE.PlaneGeometry(900, 900).rotateX(-Math.PI / 2), new THREE.MeshLambertMaterial({ color: css('--outside') }));
    ground.position.y = zy - 0.06; this.static.add(ground);
    const paved = [[y.x0, y.y0, y.x1, y.y1, zy - 0.05, zy, css('--yard')]];
    if (G) paved.push([y.x0 - 30, G.yRoad - 8, G.xOut + 60, G.yRoad, zy - 0.05, zy, css('--road')], [G.xIn - 2.5, G.yRoad, G.xOut + 2.5, y.y0, zy - 0.05, zy, css('--road')]);
    boxes(paved, new THREE.MeshLambertMaterial());
    const marks = [];
    for (const b of this.sim.bays) marks.push([b.x - 1.9, b.y0, b.x - 1.8, b.y1, zy, zy + 0.02], [b.x + 1.8, b.y0, b.x + 1.9, b.y1, zy, zy + 0.02]);
    for (const d of this.sim.doors) marks.push([d.x - 1.45, d.y - 16, d.x - 1.35, d.y - 0.6, zy, zy + 0.02], [d.x + 1.35, d.y - 16, d.x + 1.45, d.y - 0.6, zy, zy + 0.02]);
    boxes(marks, new THREE.MeshLambertMaterial({ color: 0xf2f2f2 }));
    // warehouse slab: inside cells merged into rectangles, 1.2 m deep so the dock face shows
    const g = this.sim.g, rects = [];
    let open = new Map();
    for (let cy = 0; cy < g.H; cy++) {
      const next = new Map();
      for (let cx = 0; cx < g.W;) {
        if (g.outside[cy * g.W + cx]) { cx++; continue; }
        let e = cx; while (e + 1 < g.W && !g.outside[cy * g.W + e + 1]) e++;
        const id = cx + ',' + e, r = open.get(id);
        if (r) { r[3] = cy; next.set(id, r); open.delete(id); } else { const nr = [cx, cy, e, cy]; rects.push(nr); next.set(id, nr); }
        cx = e + 1;
      }
      open = next;
    }
    boxes(rects.map(([a, c, e, d]) => [g.minX + a * g.cell, g.minY + c * g.cell, g.minX + (e + 1) * g.cell, g.minY + (d + 1) * g.cell, zy, zd, css('--floor')]), new THREE.MeshLambertMaterial());
    // marshalling lanes
    boxes(this.sim.doors.filter(d => d.open).map(d => [d.laneX - 0.65, this.sim.slotY(0) - 0.55, d.laneX + 0.65, this.sim.slotY(LANE_SLOTS - 1) + 0.55, zd, zd + 0.01, css('--line')]), new THREE.MeshLambertMaterial());
    // walls, cut around doors
    this.static.add(this.walls(css('--wall3d')));
    // racking: uprights and beam levels, then stored pallets (a fixed, random-looking fill)
    const top = this.opts.rack < 1 ? 3 : 99, beams = [], ups = [], pal = [];
    const tones = ['#c8a06a', '#e9e4d8', '#9fb7d4', '#b9cf9a', '#d9b98a'];
    let seed = 12345; const rnd = () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff);
    for (const r of L.racks) {
      const levels = RACK_LEVELS.filter(h => h < top);
      const hgt = Math.min(r.h, top);
      for (const h of [...levels.filter(h => h > 0), hgt]) for (const xx of [r.x0, r.x1 - 0.1]) beams.push([xx, r.y0, xx + 0.1, r.y1, zd + h - 0.14, zd + h]);
      for (let yy = r.y0; yy <= r.y1 + 0.01; yy += 2.7) for (const xx of [r.x0, r.x1 - 0.1]) ups.push([xx, yy, xx + 0.1, yy + 0.1, zd, zd + hgt]);
      for (const h of levels) for (let yy = r.y0 + 0.2; yy + 1.0 <= r.y1; yy += 1.35) for (const xx of [r.x0 + 0.05, r.x1 - 1.15]) {
        if (rnd() < 0.85) pal.push([xx, yy, xx + 1.1, yy + 1.0, zd + h + 0.02, zd + h + 1.3, tones[Math.floor(rnd() * tones.length)]]);
      }
    }
    boxes(beams, new THREE.MeshLambertMaterial({ color: 0xe8590c }));
    boxes(ups, new THREE.MeshLambertMaterial({ color: css('--rack') }));
    boxes(pal, new THREE.MeshLambertMaterial());
    // other equipment (shelters, chargers, pick modules, tanks, substation...)
    const eq = this.b.equipment.filter(q => !/^EQ-(RCK|FAN|DL)$/.test(q.type)).map(q => [q.x0, q.y0, q.x1, q.y1, q.z0, q.z1, q.type === 'EQ-DS' ? '#26282c' : q.type === 'EQ-BAR' ? '#ff7043' : '#9aa1aa']);
    boxes(eq, new THREE.MeshLambertMaterial());
    this.fitOnce();
  }

  walls(colour) {
    const pieces = [], L = this.L;
    for (const w of this.b.walls) {
      if (w.level !== L.dockLevel && w.level !== L.yardLevel) continue;
      const base = this.b.levels.find(l => l.code === w.level).elevation;
      const H = w.level === L.yardLevel ? Math.min(this.opts.wallH, 4) : this.opts.wallH;
      const dx = w.x2 - w.x1, dy = w.y2 - w.y1, len = Math.hypot(dx, dy);
      if (len < 0.05) continue;
      const ux = dx / len, uy = dy / len, cuts = [];
      for (const d of this.b.doors) {
        if (d.level !== w.level || (d.axis === 'x') !== (Math.abs(ux) > 0.7)) continue;
        const t = (d.x - w.x1) * ux + (d.y - w.y1) * uy, off = Math.abs(-(d.x - w.x1) * uy + (d.y - w.y1) * ux);
        if (off <= w.t / 2 + 0.5 && t > -d.width / 2 && t < len + d.width / 2) cuts.push([t - d.width / 2, t + d.width / 2, d.width > 2.5 ? (d.width > 3.5 ? 5 : 3) : 2.1]);
      }
      cuts.sort((a, b) => a[0] - b[0]);
      let s = 0;
      for (const [a, b, dh] of cuts) {
        if (a > s) pieces.push([w, ux, uy, s, a, base, base + H]);
        if (H > dh + 0.1) pieces.push([w, ux, uy, Math.max(0, a), Math.min(len, b), base + dh, base + H]);
        s = Math.max(s, b);
      }
      if (s < len) pieces.push([w, ux, uy, s, len, base, base + H]);
    }
    const mesh = new THREE.InstancedMesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshLambertMaterial({ color: colour }), Math.max(1, pieces.length));
    pieces.forEach(([w, ux, uy, a, b, z0, z1], k) => {
      this._q.setFromAxisAngle(this._up, Math.atan2(uy, ux));
      this._m.compose(this._p.set(this.X(w.x1 + ux * (a + b) / 2), (z0 + z1) / 2, this.Z(w.y1 + uy * (a + b) / 2)), this._q, this._s.set(Math.max(0.02, b - a), z1 - z0, Math.max(0.15, w.t)));
      mesh.setMatrixAt(k, this._m);
    });
    mesh.count = pieces.length;
    return mesh;
  }

  fitOnce() {
    if (this.fitted) return; this.fitted = true;
    this.controls.update();
  }

  // ------------------------------------------------------------------ per frame
  render() {
    const sim = this.sim, css = this.css, zy = this.zYard, zd = this.zDock;
    const cin = css('--inb'), cout = css('--outb');
    let nt = 0, nc = 0, nch = 0;
    for (const tr of sim.trucks) {
      if (tr.state === 'gone' || nt >= MAX_TRUCKS) continue;
      const col = tr.dir === 'in' ? cin : cout;
      // trailer: kingpin H (+ overhang forwards) to rear R
      const tx = tr.R[0] - tr.H[0], ty = tr.R[1] - tr.H[1], tl = Math.hypot(tx, ty) || 1, ta = Math.atan2(-ty, -tx);
      const ux = tx / tl, uy = ty / tl, len = TRUCK.trailer + TRUCK.overhang;
      const mx = tr.H[0] - ux * TRUCK.overhang + ux * len / 2, my = tr.H[1] - uy * TRUCK.overhang + uy * len / 2;
      this.put(this.trailers, nt, mx, my, zd + 0.05, len, TRUCK.width, 2.75, ta);
      this.put(this.beds, nt, mx, my, zd - 0.15, len, TRUCK.width, 0.2, ta);
      this.put(this.chassis, nch++, mx, my, zy + 0.45, len - 1, 1.2, zd - zy - 0.6, ta);
      // cargo: pallets from the front of the trailer
      for (let p = 0; p < tr.cargo && nc < MAX_TRUCKS * 26; p++) {
        const along = 0.55 + Math.floor(p / 2) * 1.0 - TRUCK.overhang, side = p % 2 ? 0.62 : -0.62;
        this.put(this.cargo, nc++, tr.H[0] + ux * along - uy * side, tr.H[1] + uy * along + ux * side, zd + 0.06, 0.95, 1.15, 1.35, ta, col);
      }
      // cab: F to just behind H
      const cx = tr.F[0] - tr.H[0], cy = tr.F[1] - tr.H[1], cl = Math.hypot(cx, cy) || 1, ca = Math.atan2(cy, cx);
      const fx = tr.F[0] - cx / cl * 1.25, fy = tr.F[1] - cy / cl * 1.25;
      this.put(this.cabs, nt, fx, fy, zy + 0.7, 2.5, 2.5, 3.1, ca, col);
      this.put(this.chassis, nch++, (tr.F[0] + tr.H[0]) / 2 - cx / cl * 0.3, (tr.F[1] + tr.H[1]) / 2 - cy / cl * 0.3, zy + 0.45, cl + 0.6, 2.3, 0.7, ca);
      nt++;
    }
    this.trailers.count = this.beds.count = this.cabs.count = nt; this.chassis.count = nch; this.cargo.count = nc;

    // pallets in the marshalling lanes
    let nl = 0;
    for (const d of sim.doors) d.lane.forEach((p, j) => {
      if (!p) return;
      this.put(this.lane, nl++, d.laneX, sim.slotY(j), zd + 0.01, 1.1, 0.95, p.ready ? 1.35 : 0.6, 0, p.dir === 'in' ? cin : cout);
    });
    this.lane.count = nl;

    // forklifts: body, mast, and the pallet on the forks
    let nm = 0, nf = 0;
    for (const v of sim.vehicles) {
      const c = Math.cos(v.h), s = Math.sin(v.h), reach = v.role === 'reach';
      this.put(this.mhe, nm, v.x, v.y, zd, v.P.len, v.P.wid, reach ? 2.2 : 1.3, v.h, css(reach ? '--reach' : '--ppt'));
      const mh = reach ? 3.0 + v.mast : 1.4;
      this.put(this.masts, nm, v.x + c * (v.P.len / 2 + 0.1), v.y + s * (v.P.len / 2 + 0.1), zd, 0.25, reach ? 0.9 : 0.6, mh, v.h);
      nm++;
      if (v.load) this.put(this.forks, nf++, v.x + c * (v.P.len / 2 + 0.75), v.y + s * (v.P.len / 2 + 0.75), zd + 0.15 + v.mast, 1.0, 1.15, 1.3, v.h, v.load === 'in' ? cin : cout);
    }
    this.mhe.count = this.masts.count = nm; this.forks.count = nf;

    // dock doors: closed unless a truck is docked against them
    sim.doors.forEach((d, k) => {
      const tr = d.truck, up = tr && ['docking', 'working', 'undocking'].includes(tr.state) && !(tr.state === 'docking' && tr.timer > this.sim.o.dockOnTime * 0.6);
      this.put(this.panels, k, d.x, d.y - 0.05, zd + (up ? 2.6 : 0), d.width, 0.12, up ? 0.4 : 3, 0, d.open ? '#b8bcc2' : '#7d8188');
    });
    this.panels.count = sim.doors.length;

    for (const m of [this.cabs, this.chassis, this.trailers, this.beds, this.cargo, this.lane, this.mhe, this.masts, this.forks, this.panels]) {
      m.instanceMatrix.needsUpdate = true; if (m.instanceColor) m.instanceColor.needsUpdate = true;
    }
    if (this.follow) this.track();
    this.controls.update();
    this.renderer.render(this.scene, this.camera);
  }

  // keep the camera on one moving truck (the next one when it leaves)
  track() {
    let tr = this.following;
    if (!tr || tr.state === 'gone' || tr.state === 'out') tr = this.following = this.sim.trucks.find(t => ['road', 'gate', 'toDock', 'dockRev', 'toBay'].includes(t.state));
    if (!tr) return;
    const x = this.X(tr.H[0]), z = this.Z(tr.H[1]), t = this.controls.target, k = 0.08;
    const dx = (x - t.x) * k, dz = (z - t.z) * k;
    t.x += dx; t.z += dz; this.camera.position.x += dx; this.camera.position.z += dz;
  }
}
