// The shared fixed-step driving world (S5.2): the colliders, the car and lap timing, advanced in
// fixed 1/120 s steps. The browser and the headless gym build the same world and call the same
// advance(); the browser adds wall-clock accumulation and everything visual around it.
import * as THREE from 'three/webgpu';
import RAPIER from '@dimforge/rapier3d-compat';
import { addSurface, type Track } from './surface';
import { addKerbs } from './kerbs';
import { gridSlot } from './startline';
import { Car } from './car';
import { LapTracker } from './lap';
import { BARRIERS, BARRIER_LINES, PAVED_SHOULDERS, TURNS, asset } from './circuit';
import { ROAD_GROUPS, addBarrierLines, addBarriers, barrierLine } from './barriers';
import type { Controls } from './controls';

export const PHYSICS_DT = 1 / 120;

export interface WorldMaterials {
  road: THREE.Material;
  shoulder: THREE.Material;
  apron: THREE.Material;
  grid: THREE.Material;
  concrete?: THREE.Material;
}
// The Karussells' banked concrete (Nordschleife): lighter and warmer than the asphalt (PO #824). Its
// ribbon faces use material slot 4, after the road, shoulder and the two tunnel slots (2, 3).
export const CONCRETE_SLOT = 4;
export const CONCRETE_COLOR = 0x847a6a;

const plain = (color: number) => new THREE.MeshStandardMaterial({ color, roughness: 1 });

export class DrivingWorld {
  readonly world: RAPIER.World;
  readonly car: Car;
  readonly lap: LapTracker;
  readonly ribbonMesh: THREE.Mesh;
  readonly terrainMesh: THREE.Mesh | null;
  readonly kerbs: ReturnType<typeof addKerbs>;
  readonly spawn: { pos: THREE.Vector3; yaw: number }; // the pole slot, 1 m up
  readonly barrierHandle: number | null = null; // the barriers' collider, where the circuit has them
  tick = 0; // fixed steps since the world was built

  // drawn: the parent the meshes hang from (the browser's scene group; any group headless).
  constructor(drawn: THREE.Object3D, readonly track: Track, readonly terrain: Track | null, controls: Controls, mats?: WorldMaterials) {
    const m = mats ?? { road: plain(0x55585e), shoulder: plain(0x5f7f4a), apron: plain(0x5f7f4a), grid: plain(0x587a45) };
    this.world = new RAPIER.World({ x: 0, y: -9.81, z: 0 });
    this.world.timestep = PHYSICS_DT;
    // Baked LiDAR surface: the same positions/indices for the mesh and the collider. Collider order
    // (ribbon, terrain, kerbs, car) is the same in every build of the world.
    const order = ['road', 'shoulder', 'concrete'];
    const groups = [...track.groups].sort((a, b) => order.indexOf(a.name) - order.indexOf(b.name)).map((g, i) => ({ ...g, materialIndex: g.name === 'concrete' ? CONCRETE_SLOT : i }));
    this.ribbonMesh = addSurface(drawn, this.world, track.positions, track.indices, [m.road, m.shoulder, ...TUNNEL_MATERIALS, m.concrete ?? plain(CONCRETE_COLOR)], groups);
    // Surrounding ground: apron continuing the ribbon plus a coarse grid, collided like the road.
    addDeckUnderside(drawn, track);
    addTunnels(drawn, track, BARRIERS ? barrierLine(track, BARRIERS) : null);
    if (tunnelGroups(this.ribbonMesh, track)) this.ribbonMesh.material = [m.road, m.shoulder, ...TUNNEL_MATERIALS, m.concrete ?? plain(CONCRETE_COLOR)];
    this.terrainMesh = terrain ? addSurface(drawn, this.world, terrain.positions, terrain.indices, [m.apron, m.grid], terrain.groups) : null;
    this.kerbs = addKerbs(drawn, this.world, track, TURNS.map((t) => [t.in - 10, t.out + 10]));
    // Barriers (S6.2, F7): the road colliders are tagged ROAD before the separate barrier/pad pair is
    // added: road-edge barriers (Monaco) or real barrier lines (the others).
    const walled = !!BARRIERS || BARRIER_LINES.length > 0;
    if (walled) {
      for (const h of [this.ribbonMesh.userData.colliderHandle, this.terrainMesh?.userData.colliderHandle, this.kerbs.handle])
        if (h !== undefined) this.world.getCollider(h).setCollisionGroups(ROAD_GROUPS);
      this.barrierHandle = BARRIERS
        ? addBarriers(drawn, this.world, track, BARRIERS, tunnelSections(track)).handle
        : addBarrierLines(drawn, this.world, BARRIER_LINES);
    }
    // The car starts on pole, 1 m above the first grid box, at rest; it holds still for its settle steps.
    const pole = gridSlot(track, 0);
    this.spawn = { pos: pole.pos.add(new THREE.Vector3(0, 1.0, 0)), yaw: pole.yaw };
    this.car = new Car(drawn, this.world, this.spawn, controls);
    this.car.kerbHandle = this.kerbs.handle;
    if (walled) this.car.enableWallContact(this.world);
    // Off-road classification (S1.14): a point on the ribbon is on the road when it lies between the
    // road-edge columns of the nearest baked cross-section ([shoulder, 5 road columns, shoulder]: the road
    // edges are columns 1 and 5, the centreline column 3). Searched near the lap tracker's place.
    this.car.ribbonHandle = this.ribbonMesh.userData.colliderHandle as number;
    // Where the shoulders are street (PO #428, EM #432), every point on the ribbon is road; the surrounding
    // terrain is still off-road (Car.isOffRoad only asks this for ribbon contacts).
    this.car.roadAt = PAVED_SHOULDERS ? () => true : (x, z) => roadAt(track, this.lap?.index ?? 0, x, z);
    this.lap = new LapTracker(track);
    const p = this.car.body.translation();
    this.lap.update(p.x, p.z, 0); // the tracker starts at the car, before any step
  }

  get time() {
    return this.tick * PHYSICS_DT;
  }

  // One fixed step: the controls through the car's steering/pedal dynamics and tyre solve, exactly one
  // world.step, the G-meter, then the car's place on the lap and the lap timing at the new tick.
  advance() {
    this.car.capturePrev();
    this.car.step(PHYSICS_DT);
    this.world.step();
    this.car.sampleG(PHYSICS_DT);
    this.tick++;
    const p = this.car.body.translation();
    this.lap.update(p.x, p.z, this.time);
  }

  free() {
    this.world.free();
  }
}

// A crossing deck's underside and edges, drawn only (the ribbon is one-sided, so from the road below the
// deck would vanish; nothing here is collided with): the deck's cross-sections copied DECK_DEPTH lower,
// joined to the deck along both outer edges, seen from both sides.
const DECK_DEPTH = 0.8; // m
function addDeckUnderside(drawn: THREE.Object3D, track: Track) {
  const ranges = track.meta.crossingDecks?.sections ?? [];
  if (!ranges.length) return;
  const p = track.positions, n = p.length / 3 / COLS, pos: number[] = [], idx: number[] = [];
  for (const [a, b] of ranges) {
    const secs: number[] = [];
    for (let k = a; ; k = (k + 1) % n) { secs.push(k); if (k === b) break; }
    const base = pos.length / 3, at = (s: number, c: number, low: number) => base + (s * COLS + c) * 2 + low;
    for (const k of secs) for (let c = 0; c < COLS; c++) {
      const v = (k * COLS + c) * 3;
      pos.push(p[v], p[v + 1], p[v + 2], p[v], p[v + 1] - DECK_DEPTH, p[v + 2]);
    }
    for (let s = 0; s + 1 < secs.length; s++) {
      for (let c = 0; c + 1 < COLS; c++) idx.push(at(s, c, 1), at(s + 1, c, 1), at(s, c + 1, 1), at(s, c + 1, 1), at(s + 1, c, 1), at(s + 1, c + 1, 1)); // underside
      for (const c of [0, COLS - 1]) idx.push(at(s, c, 0), at(s + 1, c, 0), at(s, c, 1), at(s, c, 1), at(s + 1, c, 0), at(s + 1, c, 1)); // edge faces
    }
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geometry.setIndex(idx);
  geometry.computeVertexNormals();
  const mesh = new THREE.Mesh(geometry, new THREE.MeshStandardMaterial({ color: 0x8c8a84, roughness: 0.9, side: THREE.DoubleSide }));
  mesh.castShadow = true;
  drawn.add(mesh);
}

// A tunnel's inside, drawn only (the ribbon stays the driving surface, and nothing here is collided with):
// a flat roof TUNNEL_HEIGHT above the road's centre spanning the full ribbon, shoulders included, and walls
// along both outer edges from the floor up to it. The tunnel is unlit, in fixed shades (the roof, walls
// and, through tunnelGroups, the ribbon's own faces there): when the sun's shadow reached only about 40 m
// from the car, a sunlit tunnel looked sunny beyond that, a bright patch moving ahead of the car (PO #390,
// EM #394). Shadows now reach SHADOW_FAR (src/main.ts) but fade over the last band, so it stays unlit.
const TUNNEL_HEIGHT = 5.5; // m
const TUNNEL_ROAD = new THREE.Color(0x2e3034), TUNNEL_SHOULDER = new THREE.Color(0x3b3a37);
const TUNNEL_WALL = new THREE.Color(0x56534d), TUNNEL_ROOF = new THREE.Color(0x2a2926);
// The sections inside a tunnel.
function tunnelSections(track: Track) {
  const n = track.positions.length / 3 / COLS, inTunnel = new Set<number>();
  for (const [a, b] of track.meta.tunnels?.sections ?? []) for (let k = a; ; k = (k + 1) % n) { inTunnel.add(k); if (k === b) break; }
  return inTunnel;
}
// line: with barriers, the side walls stand on the barriers' inner faces (and the roof spans between).
function addTunnels(drawn: THREE.Object3D, track: Track, line: ReturnType<typeof barrierLine> | null) {
  const ranges = track.meta.tunnels?.sections ?? [];
  if (!ranges.length) return;
  const p = track.positions, n = p.length / 3 / COLS;
  const shell = { pos: [] as number[], col: [] as number[], idx: [] as number[] };
  const put = (m: typeof shell, x: number, y: number, z: number, c: THREE.Color) => (m.pos.push(x, y, z), m.col.push(c.r, c.g, c.b), m.pos.length / 3 - 1);
  for (const [a, b] of ranges) {
    const secs: number[] = [];
    for (let k = a; ; k = (k + 1) % n) { secs.push(k); if (k === b) break; }
    // Shell per section: the roof row (COLS vertices), then each side's wall top and foot.
    const roof: number[][] = [], wall: number[][] = [];
    for (const k of secs) {
      const top = p[(k * COLS + (COLS >> 1)) * 3 + 1] + TUNNEL_HEIGHT, at = (c: number) => (k * COLS + c) * 3;
      // Each side's wall foot: the ribbon's outer edge, or the barrier's inner face.
      const foot = (i: number) => (line ? line[k][i] : { x: p[at(i ? COLS - 1 : 0)], y: p[at(i ? COLS - 1 : 0) + 1], z: p[at(i ? COLS - 1 : 0) + 2] });
      roof.push(Array.from({ length: COLS }, (_, c) => {
        const q = c === 0 ? foot(0) : c === COLS - 1 ? foot(1) : { x: p[at(c)], z: p[at(c) + 2] };
        return put(shell, q.x, top, q.z, TUNNEL_ROOF);
      }));
      wall.push([0, 1].flatMap((i) => { const q = foot(i); return [put(shell, q.x, top, q.z, TUNNEL_WALL), put(shell, q.x, q.y - 0.6, q.z, TUNNEL_WALL)]; }));
    }
    for (let s = 0; s + 1 < secs.length; s++) {
      for (let c = 0; c + 1 < COLS; c++) shell.idx.push(roof[s][c], roof[s + 1][c], roof[s][c + 1], roof[s][c + 1], roof[s + 1][c], roof[s + 1][c + 1]);
      for (const w of [0, 2]) shell.idx.push(wall[s][w + 1], wall[s + 1][w + 1], wall[s][w], wall[s][w], wall[s + 1][w + 1], wall[s + 1][w]);
    }
  }
  const mesh = (m: typeof shell, mat: THREE.Material) => {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(m.pos, 3));
    g.setAttribute('color', new THREE.Float32BufferAttribute(m.col, 3));
    g.setIndex(m.idx);
    return new THREE.Mesh(g, mat);
  };
  const shellMesh = mesh(shell, new THREE.MeshBasicMaterial({ vertexColors: true, side: THREE.DoubleSide }));
  shellMesh.castShadow = true; // still shades the car near the portals
  drawn.add(shellMesh);
}

// The ribbon's faces inside a tunnel drawn with their own unlit materials: its render groups (road 0,
// shoulder 1) split so those faces use materials 2 (road) and 3 (shoulder). Render only; the collider
// was built from the same indices and is unchanged.
export const TUNNEL_MATERIALS: THREE.Material[] = [new THREE.MeshBasicMaterial({ color: TUNNEL_ROAD }), new THREE.MeshBasicMaterial({ color: TUNNEL_SHOULDER })];
function tunnelGroups(mesh: THREE.Mesh, track: Track) {
  const ranges = track.meta.tunnels?.sections ?? [];
  if (!ranges.length) return false;
  const inTunnel = tunnelSections(track);
  const g = mesh.geometry, idx = g.getIndex()!, old = [...g.groups];
  g.clearGroups();
  for (const grp of old) {
    let start = grp.start, flag: boolean | null = null;
    for (let t = grp.start; t <= grp.start + grp.count; t += 3) {
      const f = t < grp.start + grp.count && [0, 1, 2].every((j) => inTunnel.has(Math.floor(idx.getX(t + j) / COLS)));
      if (flag === null) flag = f;
      if (t === grp.start + grp.count || f !== flag) {
        g.addGroup(start, t - start, grp.materialIndex! + (flag ? 2 : 0));
        start = t;
        flag = f;
      }
    }
  }
  return true;
}

// Whether (x, z) is between the road edges of the ribbon's nearest cross-section, searched within
// SEARCH sections of `hint` (the lap tracker's index; the car's wheels are within a few metres of it).
const COLS = 7, SEARCH = 12;
export function roadAt(track: Track, hint: number, x: number, z: number) {
  const p = track.positions, n = p.length / 3 / COLS, closed = !!track.centerline.closed;
  let best = -1, bestD = Infinity;
  for (let j = -SEARCH; j <= SEARCH; j++) {
    let k = hint + j;
    if (closed) k = ((k % n) + n) % n;
    else if (k < 0 || k >= n) continue;
    const c = (k * COLS + 3) * 3, d = (p[c] - x) ** 2 + (p[c + 2] - z) ** 2;
    if (d < bestD) (bestD = d), (best = k);
  }
  const at = (col: number) => (best * COLS + col) * 3;
  const c = at(3), l = at(1), r = at(5);
  const ux = p[l] - p[r], uz = p[l + 2] - p[r + 2], len = Math.hypot(ux, uz); // across the road, toward the left edge
  const s = ((x - p[c]) * ux + (z - p[c + 2]) * uz) / len;
  const left = ((p[l] - p[c]) * ux + (p[l + 2] - p[c + 2]) * uz) / len;
  const right = ((p[r] - p[c]) * ux + (p[r + 2] - p[c + 2]) * uz) / len;
  return s <= left && s >= right;
}

// The circuit's baked reference racing line offsets, when one exists and matches the lap.
export async function loadReferenceLine(track: Track): Promise<number[] | undefined> {
  const baked: { samples: number; n: number[] } | null = await fetch(asset('line.json')).then((r) => (r.ok ? r.json() : null)).catch(() => null);
  const ok = baked && baked.samples === track.centerline.distance.length;
  if (baked && !ok) console.warn('reference line does not match the lap samples; computing one');
  return ok ? baked.n : undefined;
}
