// Headless check of the dock sim: node sim/test_dock.mjs [trucksPerHour]
import { readFileSync } from 'node:fs';
import { DockSim, clock, mins } from './engine/dock.js';

const b = JSON.parse(readFileSync(new URL('./buildings/NLP.building.json', import.meta.url)));
let t0 = Date.now();
const sim = new DockSim(b);
console.log(`grid ${sim.g.W}x${sim.g.H}, ${sim.aisles.length} aisles, ${sim.doors.length} doors, ${sim.bays.length} holding bays (${Date.now() - t0} ms)`);
const cases = process.argv[2] ? [{ trucksPerHour: +process.argv[2] }] : [{}, { reach: 4 }, { ppt: 3 }, { trucksPerHour: 14 }, { doorsOpen: 6 }];
for (const opts of cases) {
  t0 = Date.now();
  sim.reset(opts);
  while (!sim.done) sim.step();
  const s = sim.summary();
  const st = {}; for (const v of sim.vehicles) st[v.state] = (st[v.state] || 0) + 1;
  console.log(`\n${JSON.stringify(opts)} -> done at ${clock(sim.t)} (${Date.now() - t0} ms, ${sim.fields.size} fields)`);
  console.log(`  trucks ${s.served}/${s.arrived}, turnaround avg ${mins(s.turnaround)} max ${mins(s.maxTurn)}, yard wait ${mins(s.yardWait)}, on door ${mins(s.onDoor)}`);
  console.log(`  pallets in ${s.palletsIn} out ${s.palletsOut} (${s.perHour.toFixed(0)}/h), doors ${(s.doorUse * 100).toFixed(0)}%, PPT ${(s.pptUse * 100).toFixed(0)}%, reach ${(s.reachUse * 100).toFixed(0)}%, max waiting ${s.maxWaiting}, lane-full stops ${s.laneFullStops}`);
  const warn = sim.events.filter(e => e.kind === 'warn');
  if (warn.length) console.log(`  ${warn.length} warnings, first: ${clock(warn[0].t)} ${warn[0].msg}`);
  const stuck = sim.trucks.filter(t => t.state !== 'gone').map(t => `${t.id}:${t.state}`);
  if (stuck.length) console.log('  NOT GONE:', stuck.join(' '));
}
