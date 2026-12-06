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
const file = `data/raw/osm-barriers-${ID}-${ids.join("_")}.json`;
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
