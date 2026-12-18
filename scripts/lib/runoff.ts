// Wall offsets measured from the circuit's aerial photo (Miami, S13.3): where the photo shows a painted
// run-off (Miami's blue) beside the road, the wall stands at its outer edge; elsewhere at the circuit's
// assumed base offset. Per lap section and side, the inner face's distance outside the road edge.
//
// For each section and side the photo is read outward along the road normal from the road edge, 0.5 m
// at a time, up to MAX m: blue pixels must start within START m of the edge and the run ends after GAP m
// without blue. The scan also stops CLEAR m short of any other road: another part of the lap (more than
// SKIP m away along it) or a listed side road (the pit lane), so a wall never cuts across them. The
// result is median-filtered and smoothed along the lap, and on the inside of a bend held to INNER of the
// distance from the road edge to the bend's centre, so the wall line does not fold over itself.
import jpeg from "jpeg-js";

const STEP = 0.5, MAX = 60, START = 4, GAP = 3, CLEAR = 1.5, SKIP = 40, INNER = 0.6;
const MEDIAN = 5, MEAN = 4; // samples each side (2 m apart)
// Miami's run-off paint: clearly bluer and greener than red (asphalt, concrete and grass are not).
const isBlue = (r: number, g: number, b: number) => b - r > 45 && g - r > 25;

type Lap = { centerline: { points: number[]; distance: number[]; length: number } };
type Photo = { bounds: { minX: number; maxX: number; minZ: number; maxZ: number }; metresPerPixel: number };

export async function photoWallOffsets(id: string, lap: Lap, halfWidth: number, base: number, sideRoads: { polyline: [number, number][]; halfWidth: number }[]) {
  const meta: Photo = JSON.parse(await Bun.file(`public/data/${id}-ortho.json`).text());
  const img = jpeg.decode(new Uint8Array(await Bun.file(`public/data/${id}-ortho.jpg`).arrayBuffer()), { useTArray: true });
  const P = lap.centerline.points, D = lap.centerline.distance, L = lap.centerline.length, N = D.length;
  const b = meta.bounds, mpp = meta.metresPerPixel;
  const blueAt = (x: number, z: number) => {
    const c = Math.floor((x - b.minX) / mpp), r = Math.floor((z - b.minZ) / mpp);
    if (c < 0 || r < 0 || c >= img.width || r >= img.height) return false;
    const i = (r * img.width + c) * 4;
    return isBlue(img.data[i], img.data[i + 1], img.data[i + 2]);
  };
  // Lap samples and side-road points in 20 m buckets, for "is this point on another road".
  const BK = 20, buckets = new Map<string, number[]>();
  for (let k = 0; k < N; k++) {
    const key = `${Math.floor(P[k * 3] / BK)},${Math.floor(P[k * 3 + 2] / BK)}`;
    (buckets.get(key) ?? buckets.set(key, []).get(key)!).push(k);
  }
  const side: { x: number; z: number; hw: number }[] = [];
  for (const r of sideRoads)
    for (let i = 1; i < r.polyline.length; i++) {
      const [ax, az] = r.polyline[i - 1], [bx, bz] = r.polyline[i], l = Math.hypot(bx - ax, bz - az);
      for (let t = 0; t < l; t += 1) side.push({ x: ax + ((bx - ax) * t) / l, z: az + ((bz - az) * t) / l, hw: r.halfWidth });
    }
  const onOtherRoad = (x: number, z: number, k: number) => {
    const bx = Math.floor(x / BK), bz = Math.floor(z / BK);
    for (let i = bx - 1; i <= bx + 1; i++) for (let j = bz - 1; j <= bz + 1; j++)
      for (const q of buckets.get(`${i},${j}`) ?? []) {
        const ds = Math.abs(D[q] - D[k]);
        if (Math.min(ds, L - ds) > SKIP && Math.hypot(P[q * 3] - x, P[q * 3 + 2] - z) < halfWidth + CLEAR) return true;
      }
    return side.some((s) => Math.hypot(s.x - x, s.z - z) < s.hw + CLEAR);
  };

  const raw: number[][] = [[], []], limit: number[][] = [[], []], inner: number[][] = [[], []];
  for (let k = 0; k < N; k++) {
    const a = (k - 2 + N) % N, c = (k + 2) % N;
    let tx = P[c * 3] - P[a * 3], tz = P[c * 3 + 2] - P[a * 3 + 2];
    const l = Math.hypot(tx, tz);
    tx /= l; tz /= l;
    // Heading change over the 8 m window: positive turns left (x east, z south, y up).
    const h0 = Math.atan2(P[k * 3 + 2] - P[a * 3 + 2], P[k * 3] - P[a * 3]), h1 = Math.atan2(P[c * 3 + 2] - P[k * 3 + 2], P[c * 3] - P[k * 3]);
    let dh = h1 - h0;
    while (dh > Math.PI) dh -= 2 * Math.PI;
    while (dh < -Math.PI) dh += 2 * Math.PI;
    const radius = Math.abs(dh) > 1e-6 ? (D[c] - D[a] + (c < a ? L : 0)) / Math.abs(dh) : Infinity;
    const normals = [[tz, -tx], [-tz, tx]]; // left, right
    for (let s = 0; s < 2; s++) {
      const [nx, nz] = normals[s];
      let last = 0, miss = 0, stop = MAX;
      for (let d = 0; d <= MAX; d += STEP) {
        const x = P[k * 3] + nx * (halfWidth + d), z = P[k * 3 + 2] + nz * (halfWidth + d);
        if (onOtherRoad(x, z, k)) { stop = Math.max(0, d - CLEAR); break; }
        if (blueAt(x, z)) { last = d; miss = 0; }
        else if ((miss += STEP) > GAP && (last > 0 || d > START)) break;
      }
      raw[s].push(Math.min(last, stop));
      limit[s].push(stop);
      // Inside of the bend: this side when the road turns toward it (dh < 0 turns right in this frame).
      const insideBend = s === 0 ? dh < 0 : dh > 0;
      inner[s].push(insideBend ? Math.max(base, INNER * (radius - halfWidth)) : MAX);
    }
  }
  const at = (arr: number[], k: number) => arr[((k % N) + N) % N];
  const out = [0, 1].map((s) => {
    const want = raw[s].map((r) => Math.max(base, r));
    const med = want.map((_, k) => {
      const w = Array.from({ length: 2 * MEDIAN + 1 }, (_, j) => at(want, k + j - MEDIAN)).sort((p, q) => p - q);
      return w[MEDIAN];
    });
    const mean = med.map((_, k) => Array.from({ length: 2 * MEAN + 1 }, (_, j) => at(med, k + j - MEAN)).reduce((p, q) => p + q, 0) / (2 * MEAN + 1));
    return mean.map((v, k) => Math.round(Math.max(0.3, Math.min(v, limit[s][k], inner[s][k])) * 10) / 10);
  });
  const atBase = out.map((o) => o.filter((v) => v <= base + 0.05).length);
  return {
    left: out[0],
    right: out[1],
    note: `Wall offsets from the aerial photo: the inner face at the outer edge of the painted run-off where the photo shows one (blue within ${START} m of the road edge, ending after ${GAP} m without blue, read every ${STEP} m up to ${MAX} m), elsewhere ${base} m (assumed); never within ${CLEAR} m of another road (another part of the lap or the pit lane), median-filtered over ±${MEDIAN} and averaged over ±${MEAN} sections, and on the inside of a bend held to ${INNER} of the distance from the road edge to its centre. ${N - atBase[0]} of ${N} left and ${N - atBase[1]} right sections stand beyond the base offset.`,
  };
}
