// Real barrier lines near a circuit (F7, PO #443, EM #447): each confirmed OpenStreetMap barrier way
// (guard rail, wall, ...) baked as its own polyline in the circuit's local frame, its endpoints and gaps
// as mapped. Each way is listed by hand after checking it against the aerial photo (it protects the
// Grand Prix route and stays clear of the racing surface and pit access): a distance filter alone picks
// up walls of other lanes and walls inside the baked pavement (EM #451).
//   bun scripts/bake-barriers.ts spa   -> public/data/spa-barriers.json
//
// Points are densified to at most 2 m and each sits on the baked surface under it: the ribbon where the
// ribbon covers the point, else the baked terrain. The game raises the wall from there (src/barriers.ts).
import proj4 from "proj4";
import { existsSync } from "node:fs";

proj4.defs("EPSG:3812", "+proj=lcc +lat_0=50.797815 +lon_0=4.35921583333333 +lat_1=49.8333333333333 +lat_2=51.1666666666667 +x_0=649328 +y_0=665262 +ellps=GRS80 +towgs84=0,0,0,0,0,0,0 +units=m +no_defs");
proj4.defs("EPSG:25832", "+proj=utm +zone=32 +ellps=GRS80 +towgs84=0,0,0,0,0,0,0 +units=m +no_defs");
proj4.defs("EPSG:6674", "+proj=tmerc +lat_0=36 +lon_0=136 +k=0.9999 +x_0=0 +y_0=0 +ellps=GRS80 +towgs84=0,0,0,0,0,0,0 +units=m +no_defs");

type Way = { id: number; note: string };
const CFG: Record<string, Way[]> = {
  spa: [
    { id: 1512205236, note: "guard rail before the Raidillon access opening, its end 10.7 m from 126871638's (EM #452, #456)" },
    { id: 126871638, note: "guard rail along the left run-off at Raidillon, about 32 m from the centreline; paved access opening at its Eau Rouge end (EM #451, SPW 2023 orthophoto)" },
    // The rest of the GP lap (S7.1): OSM barrier=wall/guard_rail ways within 60 m that run alongside the
    // lap, stay over 1 m clear of the road, have no other road between them and the track and are not
    // closed rings, then checked one by one on the SPW 2023 orthophoto. Left out after that check: the
    // karting circuit's walls by the Bus Stop (175688534, 175688536).
    { id: 126837743, note: "wall 246 m, right at 32-6722 m, 20.7-62 m out" },
    { id: 817339762, note: "wall 187 m, right at 32-186 m, 21.8-31.2 m out" },
    { id: 174893637, note: "wall 169 m, right at 42-198 m, 12.1-24 m out" },
    { id: 1512462804, note: "wall 171 m, right at 42-200 m, 9.9-22.6 m out" },
    { id: 126837749, note: "wall 90 m, left at 58-148 m, 9.6-12 m out" },
    { id: 126837746, note: "wall 525 m, left at 148-622 m, 10.8-53.1 m out" },
    { id: 1512462805, note: "wall 147 m, right at 198-344 m, 11.7-12.1 m out" },
    { id: 1512462803, note: "wall 145 m, right at 200-344 m, 9.6-9.9 m out" },
    { id: 126837735, note: "wall 224 m, right at 350-676 m, 11.7-24.9 m out" },
    { id: 126837738, note: "wall 70 m, right at 502-684 m, 17.9-27 m out" },
    { id: 126871627, note: "wall 160 m, left at 622-718 m, 30.8-63.6 m out" },
    { id: 174893635, note: "wall 202 m, right at 690-894 m, 11.3-18.3 m out" },
    { id: 1134053912, note: "wall 383 m, left at 724-1096 m, 22.4-34.4 m out" },
    { id: 126871628, note: "guard_rail 209 m, left at 1096-1310 m, 16.4-24.7 m out" },
    { id: 126837747, note: "guard_rail 237 m, right at 1282-1523 m, 11-28.4 m out" },
    { id: 1134053907, note: "guard_rail 220 m, left at 1449-1681 m, 13.1-42.8 m out" },
    { id: 126837760, note: "wall 176 m, right at 1523-1695 m, 22.6-29.3 m out" },
    { id: 126871619, note: "wall 1130 m, left at 1681-2841 m, 7.8-74.1 m out" },
    { id: 126837763, note: "wall 48 m, right at 1695-1741 m, 13.7-27.2 m out" },
    { id: 126837758, note: "wall 337 m, right at 1741-2081 m, 8.5-13.7 m out" },
    { id: 126837756, note: "wall 497 m, right at 2081-2577 m, 9-11.4 m out" },
    { id: 126837740, note: "wall 146 m, right at 2585-2735 m, 10-21.9 m out" },
    { id: 126837752, note: "wall 112 m, right at 2735-2831 m, 18.9-22.5 m out" },
    { id: 126837736, note: "wall 90 m, right at 2831-2939 m, 8-19.6 m out" },
    { id: 126871635, note: "wall 167 m, left at 2907-3061 m, 12.1-34.1 m out" },
    { id: 126837761, note: "wall 141 m, right at 2941-3081 m, 10.6-11.3 m out" },
    { id: 126871633, note: "wall 243 m, left at 3061-3271 m, 11.8-47.5 m out" },
    { id: 126837744, note: "wall 265 m, right at 3081-3381 m, 7.8-12.4 m out" },
    { id: 126871621, note: "wall 154 m, left at 3271-3359 m, 31.1-53.7 m out" },
    { id: 720855532, note: "wall 142 m, left at 3357-3486 m, 29.6-37.9 m out" },
    { id: 720855533, note: "wall 141 m, right at 3389-3524 m, 12.2-13.7 m out" },
    { id: 126837739, note: "wall 392 m, right at 3524-3894 m, 8.9-27.8 m out" },
    { id: 126837754, note: "wall 318 m, right at 3898-4166 m, 12.5-46 m out" },
    { id: 175209517, note: "wall 133 m, right at 4176-4276 m, 43.7-56.3 m out" },
    { id: 126837762, note: "wall 411 m, right at 4282-4664 m, 13.2-53.7 m out" },
    { id: 126837742, note: "wall 386 m, right at 4666-5024 m, 10.2-37 m out" },
    { id: 126871647, note: "wall 69 m, left at 4708-4754 m, 17-38.1 m out" },
    { id: 126871622, note: "wall 478 m, left at 4750-5204 m, 13.8-43.8 m out" },
    { id: 126871636, note: "wall 195 m, left at 5192-5360 m, 22.5-33.5 m out" },
    { id: 1306621704, note: "wall 40 m, left at 5202-5228 m, 22.7-29.7 m out" },
    { id: 1134057212, note: "wall 205 m, left at 5360-5522 m, 25-40.8 m out" },
    { id: 126871626, note: "wall 490 m, left at 5530-5996 m, 12.6-39.3 m out" },
    { id: 126837759, note: "wall 558 m, right at 5532-6088 m, 7.6-26.3 m out" },
    { id: 126837745, note: "wall 376 m, right at 6126-6468 m, 25.7-37.4 m out" },
    { id: 126837757, note: "wall 251 m, right at 6470-6722 m, 28.4-39.3 m out" },
  ],
};
// Height above the base by OSM barrier kind (m): typical, not surveyed.
const HEIGHT: Record<string, number> = { guard_rail: 0.8, jersey_barrier: 0.8, wall: 1.0 };

const ID = process.argv[2] ?? "spa";
const ways = CFG[ID];
if (!ways) throw new Error(`no barrier ways listed for ${ID}`);
const lap = await Bun.file(`public/data/${ID}-lap.json`).json();
const terrain = await Bun.file(`public/data/${ID}-terrain.json`).json().catch(() => null);
const o = lap.meta.localOrigin, crs: string = lap.meta.sourceCrs;
const toXZ = (lon: number, lat: number) => { const [e, n] = proj4("EPSG:4326", crs, [lon, lat]) as [number, number]; return [e - o.easting, -(n - o.northing)]; };

// ---- OSM ways (cached) ----
const ids = ways.map((w) => w.id);
const file = `data/raw/osm-barriers-${ID}-${new Bun.CryptoHasher("sha1").update(ids.join(",")).digest("hex").slice(0, 12)}.json`;
if (!existsSync(file)) {
  const q = `[out:json][timeout:60];way(id:${ids.join(",")});out tags geom;`;
  let ok = false;
  for (let attempt = 0; attempt < 4 && !ok; attempt++) {
    if (attempt) await Bun.sleep(5000 * attempt);
    for (const ep of ["https://overpass-api.de/api/interpreter", "https://overpass.private.coffee/api/interpreter"]) {
      const r = await fetch(ep, { method: "POST", body: new URLSearchParams({ data: q }), headers: { "User-Agent": "dryve-bake/0.1" } });
      const t = await r.text();
      if (r.ok && t.trim().startsWith("{")) { await Bun.write(file, t); ok = true; break; }
      console.warn(`overpass ${ep} -> ${r.status} ${t.slice(0, 80).replace(/\s+/g, " ")}, trying next`);
    }
  }
  if (!ok) throw new Error("all Overpass endpoints failed");
}
const osm = await Bun.file(file).json();

// ---- baked surface sampler: the triangle under (x, z), bucketed on a 4 m grid ----
function sampler(pos: number[], idx: number[]) {
  const B = 4, grid = new Map<string, number[]>();
  for (let t = 0; t < idx.length; t += 3) {
    const xs = [0, 1, 2].map((j) => pos[idx[t + j] * 3]), zs = [0, 1, 2].map((j) => pos[idx[t + j] * 3 + 2]);
    for (let i = Math.floor(Math.min(...xs) / B); i <= Math.floor(Math.max(...xs) / B); i++)
      for (let k = Math.floor(Math.min(...zs) / B); k <= Math.floor(Math.max(...zs) / B); k++) {
        const key = `${i},${k}`;
        (grid.get(key) ?? grid.set(key, []).get(key)!).push(t);
      }
  }
  return (x: number, z: number) => {
    let best = NaN;
    for (const t of grid.get(`${Math.floor(x / B)},${Math.floor(z / B)}`) ?? []) {
      const [a, b, c] = [idx[t], idx[t + 1], idx[t + 2]].map((v) => [pos[v * 3], pos[v * 3 + 1], pos[v * 3 + 2]]);
      const d = (b[2] - c[2]) * (a[0] - c[0]) + (c[0] - b[0]) * (a[2] - c[2]);
      if (Math.abs(d) < 1e-9) continue;
      const u = ((b[2] - c[2]) * (x - c[0]) + (c[0] - b[0]) * (z - c[2])) / d;
      const v = ((c[2] - a[2]) * (x - c[0]) + (a[0] - c[0]) * (z - c[2])) / d;
      if (u < -1e-6 || v < -1e-6 || u + v > 1 + 1e-6) continue;
      const y = u * a[1] + v * b[1] + (1 - u - v) * c[1];
      if (Number.isNaN(best) || y > best) best = y; // the upper surface where triangles overlap (EM #458)
    }
    return best;
  };
}
const onRibbon = sampler(lap.positions, lap.indices);
const onTerrain = terrain ? sampler(terrain.positions, terrain.indices) : () => NaN;

const lines = [];
for (const w of ways) {
  const el = osm.elements.find((e: any) => e.id === w.id);
  if (!el) throw new Error(`way ${w.id} not returned`);
  const g: number[][] = el.geometry.map((p: any) => toXZ(p.lon, p.lat));
  const pts: number[][] = [];
  for (let i = 0; i < g.length; i++) {
    if (i > 0) {
      const [ax, az] = g[i - 1], [bx, bz] = g[i], n = Math.ceil(Math.hypot(bx - ax, bz - az) / 2);
      for (let j = 1; j < n; j++) pts.push([ax + ((bx - ax) * j) / n, az + ((bz - az) * j) / n]);
    }
    pts.push(g[i]);
  }
  let fromRibbon = 0, missing = 0;
  const points = pts.map(([x, z]) => {
    let y = onRibbon(x, z);
    if (Number.isNaN(y)) y = onTerrain(x, z); else fromRibbon++;
    if (Number.isNaN(y)) missing++;
    return [+x.toFixed(2), +y.toFixed(2), +z.toFixed(2)];
  });
  if (missing) throw new Error(`way ${w.id}: ${missing} points off the baked surface`);
  const kind: string = el.tags.barrier;
  const height = HEIGHT[kind] ?? 1.0;
  let len = 0; for (let i = 1; i < g.length; i++) len += Math.hypot(g[i][0] - g[i - 1][0], g[i][1] - g[i - 1][1]);
  console.log(`way ${w.id} ${kind}: ${len.toFixed(0)} m, ${points.length} points (${fromRibbon} on the ribbon), ${height} m high`);
  lines.push({ osm: w.id, kind, height, note: w.note, points });
}
const out = {
  meta: {
    source: "OpenStreetMap barrier ways (via Overpass API); © OpenStreetMap contributors, ODbL",
    osmBase: osm.osm3s.timestamp_osm_base,
    notes: [
      "Each line is one OSM way, confirmed by hand against the aerial photo; endpoints and gaps as mapped.",
      "Points densified to at most 2 m; y is the baked surface under the point (ribbon, else terrain), local frame as the lap.",
      `Heights by kind are typical, not surveyed: ${Object.entries(HEIGHT).map(([k, v]) => `${k} ${v} m`).join(", ")}; others 1.0 m.`,
    ],
  },
  lines,
};
await Bun.write(`public/data/${ID}-barriers.json`, JSON.stringify(out));
console.log(`wrote public/data/${ID}-barriers.json: ${lines.length} lines`);
