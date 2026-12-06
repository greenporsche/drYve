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
import { TURNS, asset } from './circuit';
import type { Controls } from './controls';

export const PHYSICS_DT = 1 / 120;

export interface WorldMaterials {
  road: THREE.Material;
  shoulder: THREE.Material;
  apron: THREE.Material;
  grid: THREE.Material;
}

const plain = (color: number) => new THREE.MeshStandardMaterial({ color, roughness: 1 });

export class DrivingWorld {
  readonly world: RAPIER.World;
  readonly car: Car;
  readonly lap: LapTracker;
  readonly ribbonMesh: THREE.Mesh;
  readonly terrainMesh: THREE.Mesh | null;
  readonly kerbs: ReturnType<typeof addKerbs>;
  readonly spawn: { pos: THREE.Vector3; yaw: number }; // the pole slot, 1 m up
  tick = 0; // fixed steps since the world was built

  // drawn: the parent the meshes hang from (the browser's scene group; any group headless).
  constructor(drawn: THREE.Object3D, readonly track: Track, readonly terrain: Track | null, controls: Controls, mats?: WorldMaterials) {
    const m = mats ?? { road: plain(0x55585e), shoulder: plain(0x5f7f4a), apron: plain(0x5f7f4a), grid: plain(0x587a45) };
    this.world = new RAPIER.World({ x: 0, y: -9.81, z: 0 });
    this.world.timestep = PHYSICS_DT;
    // Baked LiDAR surface: the same positions/indices for the mesh and the collider. Collider order
    // (ribbon, terrain, kerbs, car) is the same in every build of the world.
    const order = ['road', 'shoulder'];
    const groups = [...track.groups].sort((a, b) => order.indexOf(a.name) - order.indexOf(b.name));
    this.ribbonMesh = addSurface(drawn, this.world, track.positions, track.indices, [m.road, m.shoulder], groups);
    // Surrounding ground: apron continuing the ribbon plus a coarse grid, collided like the road.
    addDeckUnderside(drawn, track);
    addTunnels(drawn, track);
    this.terrainMesh = terrain ? addSurface(drawn, this.world, terrain.positions, terrain.indices, [m.apron, m.grid], terrain.groups) : null;
    this.kerbs = addKerbs(drawn, this.world, track, TURNS.map((t) => [t.in - 10, t.out + 10]));
    // The car starts on pole, 1 m above the first grid box, at rest; it holds still for its settle steps.
    const pole = gridSlot(track, 0);
    this.spawn = { pos: pole.pos.add(new THREE.Vector3(0, 1.0, 0)), yaw: pole.yaw };
    this.car = new Car(drawn, this.world, this.spawn, controls);
    this.car.kerbHandle = this.kerbs.handle;
    // Off-road classification (S1.14): a point on the ribbon is on the road when it lies between the
    // road-edge columns of the nearest baked cross-section ([shoulder, 5 road columns, shoulder]: the road
    // edges are columns 1 and 5, the centreline column 3). Searched near the lap tracker's place.
    this.car.ribbonHandle = this.ribbonMesh.userData.colliderHandle as number;
    this.car.roadAt = (x, z) => roadAt(track, this.lap?.index ?? 0, x, z);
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

// A tunnel's roof and side walls, drawn only (the ribbon stays the driving surface, and nothing here is
// collided with): over the tunnel's cross-sections, a flat roof TUNNEL_HEIGHT above the road's centre
// spanning the full ribbon, shoulders included, and walls along both outer edges from the floor up to
// it, seen from both sides.
const TUNNEL_HEIGHT = 5.5; // m
function addTunnels(drawn: THREE.Object3D, track: Track) {
  const ranges = track.meta.tunnels?.sections ?? [];
  if (!ranges.length) return;
  const p = track.positions, n = p.length / 3 / COLS, pos: number[] = [], idx: number[] = [];
  for (const [a, b] of ranges) {
    const secs: number[] = [];
    for (let k = a; ; k = (k + 1) % n) { secs.push(k); if (k === b) break; }
    // Per section: the roof row (COLS vertices), then the two wall feet (outer edges at floor height).
    const base = pos.length / 3, per = COLS + 2, roof = (s: number, c: number) => base + s * per + c, foot = (s: number, side: number) => base + s * per + COLS + side;
    for (const k of secs) {
      const top = p[(k * COLS + (COLS >> 1)) * 3 + 1] + TUNNEL_HEIGHT;
      for (let c = 0; c < COLS; c++) { const v = (k * COLS + c) * 3; pos.push(p[v], top, p[v + 2]); }
      for (const c of [0, COLS - 1]) { const v = (k * COLS + c) * 3; pos.push(p[v], p[v + 1], p[v + 2]); }
    }
    for (let s = 0; s + 1 < secs.length; s++) {
      for (let c = 0; c + 1 < COLS; c++) idx.push(roof(s, c), roof(s + 1, c), roof(s, c + 1), roof(s, c + 1), roof(s + 1, c), roof(s + 1, c + 1));
      for (const [side, c] of [[0, 0], [1, COLS - 1]]) idx.push(foot(s, side), foot(s + 1, side), roof(s, c), roof(s, c), foot(s + 1, side), roof(s + 1, c));
    }
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geometry.setIndex(idx);
  geometry.computeVertexNormals();
  const mesh = new THREE.Mesh(geometry, new THREE.MeshStandardMaterial({ color: 0x9a968c, roughness: 0.95, side: THREE.DoubleSide }));
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  drawn.add(mesh);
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
