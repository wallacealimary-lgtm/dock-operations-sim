# Dock Operations Sim

**Try it in your browser: https://wallacealimary-lgtm.github.io/dock-operations-sim/**

A day at a distribution centre's dock, in 2D or 3D. Trucks arrive at the gate, wait in the yard, reverse onto dock doors and get unloaded and loaded, while powered pallet trucks (PPTs) and reach trucks move pallets between the doors and the racking.

The building is Northgate Logistics Park, a fictional 192 x 128 m warehouse with 26 dock doors and 58 rack runs, generated from a Revit model.

You can:

- run the day at 1× to 300× speed and watch trucks queue, dock and leave
- hover a truck or forklift to see what it is doing
- watch the **door Gantt** fill up as trucks occupy doors
- change the seed, the number of open doors and the fleet
- run the **fleet map**, which reruns the whole day for 36 combinations of PPTs and reach trucks and colours each one by truck turnaround time, so you can see where adding equipment stops helping

How it works, briefly:

- Trucks are tractor and trailer pairs that steer with dragged-chain (tractrix) kinematics, so they reverse onto doors the way real articulated trucks do.
- Forklift jobs are small step scripts (go, line up, lock, raise mast, wait, do), handed out by a dispatcher.
- Movement uses flow fields on a 0.5 m grid of the floor plan.

Built with [Claude Code](https://claude.com/claude-code), just for fun. The numbers are uncalibrated: it is for exploring ideas, not for operational planning.

The hospital evacuation sim that shares this engine is at https://wallacealimary-lgtm.github.io/hospital-evacuation-sim/.

## Run it locally

It is plain HTML and JavaScript with no build step. Serve the folder with any static web server, for example:

```bash
python3 -m http.server 8000
```

Then open http://localhost:8000. Opening `index.html` straight from disk won't work, because browsers block module imports from `file://`.

The headless test runs a full day in Node:

```bash
node test_dock.mjs
```

## Files

- `index.html`, `dock-app.js`: the viewer (2D canvas, door Gantt, fleet map)
- `dock3d.js`: the 3D view (three.js 0.170, in `vendor/`)
- `engine/`: the simulation (grid and flow fields, trucks and forklifts)
- `buildings/NLP.building.json`: the warehouse, yard and dock layout
