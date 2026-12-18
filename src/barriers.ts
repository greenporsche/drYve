// Solid barriers along both road edges (S6.2, PO #399, EM #402, #403), where the circuit has them
// (Monaco): a 0.4 m thick wall whose inner face stands a set distance outside the baked road edge
// (columns 1 and 5) and rises a set height above it, the whole way round. The same strip is drawn and
// collided (one fixed trimesh, internal edges fixed by Rapier). Inside a tunnel the tunnel's own side
// walls stand on the same line (src/world.ts), so the barrier there is collided but not drawn.
//
// Collision groups (only in a world with barriers): the road colliders are ROAD; the barriers collide
// only with the car's wall pad (a massless rounded box over its tyre envelope, src/car.ts), and the
// chassis and the wheels' ray casts see only ROAD, so road handling is what it was.
import * as THREE from 'three/webgpu';
import RAPIER from '@dimforge/rapier3d-compat';
import type { BarrierLine, Barriers } from './circuit';
import type { Track } from './surface';

const COLS = 7; // baked cross-section: [left shoulder, 5 road columns, right shoulder]
const THICK = 0.4; // m
const SINK = 0.6; // m: the wall's foot below the road edge height, so no gap opens where the ground dips
const G_ROAD = 0x0001, G_WALL = 0x0002, G_PAD = 0x0004, G_CHASSIS = 0x0008;
// Pad-on-barrier contact (both colliders carry them, so Rapier's average combine gives these): EM #404;
// friction raised from 0.34 so scraping and hits cost more (PO #435, EM #437; by 0.55 a 35-degree hit
// at 120 km/h nearly stops the car in Accessible).
export const WALL_FRICTION = 0.45, WALL_RESTITUTION = 0.03;
const groups = (member: number, filter: number) => (member << 16) | filter;
export const ROAD_GROUPS = groups(G_ROAD, 0xffff);
export const CHASSIS_GROUPS = groups(G_CHASSIS, G_ROAD);
export const PAD_GROUPS = groups(G_PAD, G_WALL);
export const WHEEL_RAY_GROUPS = groups(G_ROAD, G_ROAD);
const WALL_GROUPS = groups(G_WALL, G_PAD);
// Every wall's top is red, the street-wall look Monaco started (PO #880).
const WALL_TOP = 0x9b2a2a;

// Offset of one side's inner face outside the road edge at a station: the base offset (or, on a circuit
// whose walls were measured per section from its photo (Miami), that section's), raised to a widened
// stretch's offset between from + taper and to - taper and eased (cosine) over the tapers.
function offsetAt(cfg: Barriers, side: 'left' | 'right', s: number, k: number) {
  let off = cfg.profile?.[side][k] ?? cfg.offset;
  for (const w of cfg.widen ?? []) {
    if (w.side !== side || s <= w.from || s >= w.to) continue;
    const t = Math.min(1, (s - w.from) / w.taper, (w.to - s) / w.taper);
    off = Math.max(off, cfg.offset + (w.offset - cfg.offset) * (0.5 - 0.5 * Math.cos(Math.PI * t)));
  }
  return off;
}

// Whether a station lies in one of the side's openings (Marina Bay's pit entry and exit and the FIA's
// drive-in refuges); a gap whose from > to runs through the line.
function inGap(cfg: Barriers, side: 'left' | 'right', s: number) {
  return (cfg.gaps ?? []).some((g) => g.side === side && (g.from <= g.to ? s >= g.from && s <= g.to : s >= g.from || s <= g.to));
}

// Per section and side (0 left, 1 right): the inner face's foot point at the road edge's height (so the
// wall runs level with the road, PO #408, EM #410), and the outward unit vector (from the road edge
// toward that side's shoulder).
export function barrierLine(track: Track, cfg: Barriers) {
  const p = track.positions, n = p.length / 3 / COLS, d = track.centerline.distance;
  const line: { x: number; y: number; z: number; ox: number; oz: number }[][] = [];
  for (let k = 0; k < n; k++) {
    line.push((['left', 'right'] as const).map((side, i) => {
      const e = (k * COLS + (i ? COLS - 2 : 1)) * 3, o = (k * COLS + (i ? COLS - 1 : 0)) * 3;
      const dx = p[o] - p[e], dz = p[o + 2] - p[e + 2], len = Math.hypot(dx, dz);
      const off = offsetAt(cfg, side, d[k], k);
      return { x: p[e] + (dx / len) * off, y: p[e + 1], z: p[e + 2] + (dz / len) * off, ox: dx / len, oz: dz / len };
    }));
  }
  return line;
}

export function addBarriers(drawn: THREE.Object3D, world: RAPIER.World, track: Track, cfg: Barriers, tunnels: Set<number>) {
  const line = barrierLine(track, cfg), n = line.length;
  // Collider: per section and side four corners (inner foot, inner top, outer top, outer foot); the
  // inner face, top and outer face between consecutive sections, wound so normals point out of the wall.
  const cPos: number[] = [], cIdx: number[] = [];
  const corner = (k: number, i: number) => {
    const q = line[k][i];
    return [[q.x, q.y - SINK, q.z], [q.x, q.y + cfg.height, q.z], [q.x + q.ox * THICK, q.y + cfg.height, q.z + q.oz * THICK], [q.x + q.ox * THICK, q.y - SINK, q.z + q.oz * THICK]];
  };
  for (let k = 0; k < n; k++) for (let i = 0; i < 2; i++) for (const c of corner(k, i)) cPos.push(...c);
  const vi = (k: number, i: number, c: number) => ((k % n) * 2 + i) * 4 + c;
  const tri = (a: number, b: number, c: number, out: THREE.Vector3) => {
    const A = new THREE.Vector3().fromArray(cPos, a * 3), B = new THREE.Vector3().fromArray(cPos, b * 3), C = new THREE.Vector3().fromArray(cPos, c * 3);
    const nrm = B.sub(A).cross(C.sub(A));
    return nrm.dot(out) >= 0 ? [a, b, c] : [a, c, b];
  };
  // Drawn: separate vertices per face (flat-shaded faces), outside tunnels only.
  const dPos: number[] = [], dCol: number[] = [], dIdx: number[] = [];
  const FACE = new THREE.Color(0xd2d3cf), TOP = new THREE.Color(WALL_TOP);
  const d = track.centerline.distance, L = track.centerline.length ?? 2 * d[n - 1] - d[n - 2];
  // A segment (k to k+1) is open where its middle station is in a gap on that side.
  const open = (k: number, i: number) => {
    const s0 = d[k], s1 = k + 1 < n ? d[k + 1] : L;
    return inGap(cfg, i ? 'right' : 'left', ((s0 + s1) / 2) % L);
  };
  const addQuad = (v: number[][], out: THREE.Vector3, col: THREE.Color) => {
    const base = cPos.length / 3;
    for (const p of v) cPos.push(...p);
    cIdx.push(...tri(base, base + 1, base + 2, out), ...tri(base, base + 2, base + 3, out));
    const db = dPos.length / 3;
    for (const p of v) { dPos.push(...p); dCol.push(col.r, col.g, col.b); }
    const A = new THREE.Vector3(...v[0]), B = new THREE.Vector3(...v[1]), C = new THREE.Vector3(...v[2]);
    dIdx.push(...(B.sub(A).cross(C.sub(A)).dot(out) >= 0 ? [db, db + 1, db + 2, db, db + 2, db + 3] : [db, db + 2, db + 1, db, db + 3, db + 2]));
  };
  for (let k = 0; k < n; k++) for (let i = 0; i < 2; i++) {
    const a = corner(k, i), b = corner((k + 1) % n, i), q = line[k][i];
    if (open(k, i)) {
      // The wall's end beside an opening: a cap across its section, facing into the opening.
      const fwd = new THREE.Vector3(b[0][0] - a[0][0], 0, b[0][2] - a[0][2]).normalize();
      if (!open((k - 1 + n) % n, i)) addQuad(a, fwd, FACE);
      if (!open((k + 1) % n, i)) addQuad(b, fwd.clone().negate(), FACE);
      continue;
    }
    const outward = new THREE.Vector3(q.ox, 0, q.oz);
    // [corner pair, normal direction out of the solid]: inner face (toward the road), top, outer face.
    const faces: [number, number, THREE.Vector3, THREE.Color][] = [[0, 1, outward.clone().negate(), FACE], [1, 2, new THREE.Vector3(0, 1, 0), TOP], [2, 3, outward, FACE]];
    for (const [c0, c1, out, col] of faces) {
      cIdx.push(...tri(vi(k, i, c0), vi(k + 1, i, c0), vi(k + 1, i, c1), out), ...tri(vi(k, i, c0), vi(k + 1, i, c1), vi(k, i, c1), out));
      if (tunnels.has(k) && tunnels.has((k + 1) % n)) continue;
      const base = dPos.length / 3;
      for (const v of [a[c0], b[c0], b[c1], a[c1]]) { dPos.push(...v); dCol.push(col.r, col.g, col.b); }
      const A = new THREE.Vector3(...a[c0]), B = new THREE.Vector3(...b[c0]), C = new THREE.Vector3(...b[c1]);
      const up = B.sub(A).cross(C.sub(A)).dot(out) >= 0;
      dIdx.push(...(up ? [base, base + 1, base + 2, base, base + 2, base + 3] : [base, base + 2, base + 1, base, base + 3, base + 2]));
    }
  }
  const collider = world.createCollider(
    RAPIER.ColliderDesc.trimesh(new Float32Array(cPos), new Uint32Array(cIdx), RAPIER.TriMeshFlags.FIX_INTERNAL_EDGES)
      .setFriction(WALL_FRICTION)
      .setRestitution(WALL_RESTITUTION)
      .setCollisionGroups(WALL_GROUPS),
  );
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(dPos, 3));
  g.setAttribute('color', new THREE.Float32BufferAttribute(dCol, 3));
  g.setIndex(dIdx);
  g.computeVertexNormals();
  const mesh = new THREE.Mesh(g, new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.8 }));
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  drawn.add(mesh);
  return { line, handle: collider.handle };
}

// Real barrier lines (F7, EM #447): each line a free-standing strip THICK wide centred on its mapped
// polyline, from SINK below the baked surface to its top (topOf below), with both ends closed. One fixed
// trimesh for all lines, drawn and collided alike, with the same contact as the road-edge barriers.
// A mapped wall's top (PO #491): its height above the road beside it (the bake's 4th value per point,
// EM #495), kept between OUT_MIN and OUT_MAX above the ground it stands on, so a wall on a bank higher
// than the road still shows and one in a dip below the road doesn't tower.
const OUT_MIN = 0.5, OUT_MAX = 2; // m
const topOf = (q: number[], h: number) => Math.min(Math.max(q[3] + h, q[1] + OUT_MIN), q[1] + OUT_MAX);
export function addBarrierLines(drawn: THREE.Object3D, world: RAPIER.World, lines: BarrierLine[]) {
  const cPos: number[] = [], cIdx: number[] = [], dPos: number[] = [], dCol: number[] = [], dIdx: number[] = [];
  const FACE = new THREE.Color(0xb9bcbf), TOP = new THREE.Color(WALL_TOP); // galvanised steel / concrete grey faces
  const quad = (q: number[][], out: THREE.Vector3, col: THREE.Color) => {
    const A = new THREE.Vector3(...q[0]), B = new THREE.Vector3(...q[1]), C = new THREE.Vector3(...q[2]);
    const order = B.sub(A).cross(C.sub(A)).dot(out) >= 0 ? [0, 1, 2, 0, 2, 3] : [0, 2, 1, 0, 3, 2];
    let base = cPos.length / 3;
    for (const v of q) cPos.push(...v);
    cIdx.push(...order.map((j) => base + j));
    base = dPos.length / 3;
    for (const v of q) { dPos.push(...v); dCol.push(col.r, col.g, col.b); }
    dIdx.push(...order.map((j) => base + j));
  };
  const tri = (q: number[][], col: THREE.Color) => { // a top triangle, wound to face up
    const A = new THREE.Vector3(...q[0]), B = new THREE.Vector3(...q[1]), C = new THREE.Vector3(...q[2]);
    const order = B.sub(A).cross(C.sub(A)).y >= 0 ? [0, 1, 2] : [0, 2, 1];
    let base = cPos.length / 3;
    for (const v of q) cPos.push(...v);
    cIdx.push(...order.map((j) => base + j));
    base = dPos.length / 3;
    for (const v of q) { dPos.push(...v); dCol.push(col.r, col.g, col.b); }
    dIdx.push(...order.map((j) => base + j));
  };
  // A footprint (an area=yes ring, EM #452): a solid block over it, its sides on the mapped outline from
  // SINK below each point to the height above it, and a flat-shaded top. Gaps between footprints are the
  // real openings, so none are cut here.
  const footprint = (line: BarrierLine) => {
    const p = line.points.slice(0, -1), n = p.length; // the ring's closing point repeats its first
    let area2 = 0; // twice the signed area in (x, z)
    for (let k = 0; k < n; k++) { const a = p[k], b = p[(k + 1) % n]; area2 += a[0] * b[2] - b[0] * a[2]; }
    for (let k = 0; k < n; k++) {
      const a = p[k], b = p[(k + 1) % n], tx = b[0] - a[0], tz = b[2] - a[2], tl = Math.hypot(tx, tz) || 1;
      // (tz, -tx) points out of a ring whose signed area in (x, z) is positive.
      const out = new THREE.Vector3(tz / tl, 0, -tx / tl).multiplyScalar(area2 > 0 ? 1 : -1);
      quad([[a[0], a[1] - SINK, a[2]], [b[0], b[1] - SINK, b[2]], [b[0], topOf(b, line.height), b[2]], [a[0], topOf(a, line.height), a[2]]], out, FACE);
    }
    const tris = THREE.ShapeUtils.triangulateShape(p.map((q) => new THREE.Vector2(q[0], q[2])), []);
    for (const [i, j, k] of tris) {
      const v = [p[i], p[j], p[k]].map((q) => [q[0], topOf(q, line.height), q[2]]);
      tri(v, TOP);
    }
  };
  for (const line of lines) {
    if (line.area) { footprint(line); continue; }
    const p = line.points, n = p.length;
    // Per point: the unit normal to the left of the line (mitred at joints), and its four corners
    // (left foot, left top, right top, right foot).
    const corners = p.map((q, k) => {
      const a = p[Math.max(0, k - 1)], b = p[Math.min(n - 1, k + 1)];
      const tx = b[0] - a[0], tz = b[2] - a[2], tl = Math.hypot(tx, tz) || 1;
      const lx = tz / tl, lz = -tx / tl, h = THICK / 2;
      const top = topOf(q, line.height);
      return [[q[0] + lx * h, q[1] - SINK, q[2] + lz * h], [q[0] + lx * h, top, q[2] + lz * h],
        [q[0] - lx * h, top, q[2] - lz * h], [q[0] - lx * h, q[1] - SINK, q[2] - lz * h]];
    });
    for (let k = 0; k + 1 < n; k++) {
      const a = corners[k], b = corners[k + 1];
      const tx = p[k + 1][0] - p[k][0], tz = p[k + 1][2] - p[k][2], tl = Math.hypot(tx, tz) || 1;
      const left = new THREE.Vector3(tz / tl, 0, -tx / tl);
      quad([a[0], b[0], b[1], a[1]], left, FACE);
      quad([a[1], b[1], b[2], a[2]], new THREE.Vector3(0, 1, 0), TOP);
      quad([a[2], b[2], b[3], a[3]], left.clone().negate(), FACE);
    }
    const dir = (k: number, j: number) => new THREE.Vector3(p[j][0] - p[k][0], 0, p[j][2] - p[k][2]).normalize();
    quad(corners[0], dir(1, 0), FACE); // the ends, facing away along the line
    quad(corners[n - 1], dir(n - 2, n - 1), FACE);
  }
  const collider = world.createCollider(
    RAPIER.ColliderDesc.trimesh(new Float32Array(cPos), new Uint32Array(cIdx), RAPIER.TriMeshFlags.FIX_INTERNAL_EDGES)
      .setFriction(WALL_FRICTION)
      .setRestitution(WALL_RESTITUTION)
      .setCollisionGroups(WALL_GROUPS),
  );
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(dPos, 3));
  g.setAttribute('color', new THREE.Float32BufferAttribute(dCol, 3));
  g.setIndex(dIdx);
  g.computeVertexNormals();
  const mesh = new THREE.Mesh(g, new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.6 }));
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  drawn.add(mesh);
  return collider.handle;
}
