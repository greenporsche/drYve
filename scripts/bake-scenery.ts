// Offline bake of the trees and buildings around the lap (scenery stage 3). Run after the terrain bake:
//   bun scripts/bake-scenery.ts [spa|nurburgring-gp|suzuka]   -> public/data/<circuit>-scenery.json
// Suzuka (GSI): there is no open surface model (tree tops, roofs) like SPW's MNS or RLP's DOM1, so it
// has no trees, and buildings take 3 m per OSM building:levels, else 6 m, on the DEM5A ground.
//
// Heights come from the same SPW LiDAR survey as the ground: the surface model (MNS 2021-2022, 0.5 m:
// tree tops and roofs) minus the terrain model (MNT 2021-2022: bare ground) gives what stands on the
// ground at a point. Both are sampled through the MapServer identify endpoints and cached in data/raw/.
//   - Trees: on the terrain's 10 m grid, within RANGE m of the lap and more than ROAD_CLEAR m from
//     its centreline (bridges, barriers, stands and cars near the road are left out), a point with
//     MIN_TREE..MAX_TREE m standing on it, outside every building footprint, is a tree that tall.
//   - Buildings: OpenStreetMap footprints (Overpass) in the terrain bounds, projected to EPSG:3812.
//     Height = median standing height sampled inside the footprint, else 3 m per building:levels,
//     else 6 m; base = lowest ground under its corners. Footprints reaching within ROAD_CLEAR m of
//     the centreline are dropped: over the road they are bridges or roofs the cars pass under, and an
//     extruded block there would wall off the track (PO #20734).
// Visual only: nothing here is collided with.
import { existsSync } from "node:fs";
import proj4 from "proj4";
import jpeg from "jpeg-js";
import { rlpRaster } from "./lib/rlp";
import { gsiDem } from "./lib/gsi";
import { ignDem, IGN_WMS, IGN_DEM_LAYER, IGN_DSM_LAYER } from "./lib/ign";
import { ukRaster, UK_CATALOGUE, UK_LICENCE, UK_YEAR, UK_DSM_YEAR } from "./lib/uk";
import { usgsDem, USGS_TILES, USGS_ATTRIBUTION } from "./lib/usgs";
import { chmRaster, CHM_REGISTRY, CHM_LICENCE, CHM_CITATION } from "./lib/chm";

const RANGE = 220, ROAD_CLEAR = 14, STEP = 10; // m
const MIN_TREE = 3, MAX_TREE = 45; // m
const MNS = "https://geoservices.wallonie.be/arcgis/rest/services/RELIEF/WALLONIE_MNS_2021_2022/MapServer";
const MNT = "https://geoservices.wallonie.be/arcgis/rest/services/RELIEF/WALLONIE_MNT_2021_2022/MapServer";
const OVERPASS = ["https://overpass-api.de/api/interpreter", "https://overpass.private.coffee/api/interpreter"];
const CELL = 0.5;

proj4.defs(
  "EPSG:3812",
  "+proj=lcc +lat_0=50.797815 +lon_0=4.35921583333333 +lat_1=49.8333333333333 +lat_2=51.1666666666667 " +
    "+x_0=649328 +y_0=665262 +ellps=GRS80 +towgs84=0,0,0,0,0,0,0 +units=m +no_defs",
);

proj4.defs("EPSG:25832", "+proj=utm +zone=32 +ellps=GRS80 +towgs84=0,0,0,0,0,0,0 +units=m +no_defs");
const CIRCUIT = process.argv[2] ?? "spa";
const lap = JSON.parse(await Bun.file(`public/data/${CIRCUIT}-lap.json`).text());
const terrain = JSON.parse(await Bun.file(`public/data/${CIRCUIT}-terrain.json`).text());
const CRS: string = terrain.meta.sourceCrs;
const RLP = CRS === "EPSG:25832"; // Rhineland-Palatinate: DOM1 - DGM1 from 1 km tiles (scripts/lib/rlp.ts)
const GSI = CRS === "EPSG:6674"; // Japan: GSI DEM5A ground only (scripts/lib/gsi.ts)
const IGN = CRS === "EPSG:2154"; // Monaco: IGN RGE ALTI ground and its surface model (scripts/lib/ign.ts)
const UK = CRS === "EPSG:27700"; // Silverstone: Environment Agency LIDAR Composite DTM and first-return DSM (scripts/lib/uk.ts)
// Marina Bay (SVY21): no open terrain or surface model, so the ground is level (as the lap and terrain
// bakes made it) and there are no trees; buildings take OSM's measured `height` where it is tagged,
// else estimates (3 m per building:levels, else 6 m), counted and labelled as such (EM #864).
const FLAT = CRS === "EPSG:3414";
// Miami: USGS 3DEP bare-earth ground, but no open surface model; trees from CHMv2 as at Suzuka, and
// buildings from OSM's measured `height` where tagged, else estimates, labelled as such.
const US = CRS === "EPSG:26917";
proj4.defs("EPSG:3414", "+proj=tmerc +lat_0=1.36666666666667 +lon_0=103.833333333333 +k=1 +x_0=28001.642 +y_0=38744.572 +ellps=WGS84 +units=m +no_defs");
let ukTiles: string[] = [];
const o = terrain.meta.localOrigin;
const cl: number[] = lap.centerline.points;
const N = cl.length / 3;
const tp: number[] = terrain.positions;
let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
for (let i = 0; i < tp.length; i += 3) {
  minX = Math.min(minX, tp[i]); maxX = Math.max(maxX, tp[i]);
  minZ = Math.min(minZ, tp[i + 2]); maxZ = Math.max(maxZ, tp[i + 2]);
}

// ---------- LiDAR cells (cached; MNT cache shared with the road and terrain bakes) ----------
const keyOf = (x: number, z: number) => `${Math.floor((x + o.easting) / CELL)},${Math.floor((-z + o.northing) / CELL)}`;
type Cache = { path: string; service: string; cells: Record<string, number> };
const load = (path: string, service: string): Cache => ({ path, service, cells: existsSync(path) ? JSON.parse(require("node:fs").readFileSync(path, "utf8")) : {} });
const mnt = load("data/raw/mnt-2021-2022-cells.json", MNT);
const mns = load("data/raw/mns-2021-2022-cells.json", MNS);
async function identify(service: string, k: string): Promise<number> {
  const [i, j] = k.split(",").map(Number);
  const cx = (i + 0.5) * CELL, cy = (j + 0.5) * CELL;
  const ext = [cx - 1.5 * CELL, cy - 1.5 * CELL, cx + 1.5 * CELL, cy + 1.5 * CELL].join(",");
  const url = `${service}/identify?geometry=${cx},${cy}&geometryType=esriGeometryPoint&sr=3812&layers=all:0` +
    `&tolerance=0&mapExtent=${ext}&imageDisplay=3,3,96&returnGeometry=false&f=json`;
  for (let attempt = 0; ; attempt++) {
    try {
      const r: any = await (await fetch(url)).json();
      return parseFloat(r.results[0].attributes["Stretch.Pixel Value"]);
    } catch (e) {
      if (attempt >= 4) return NaN;
      await Bun.sleep(500 * (attempt + 1));
    }
  }
}
async function fill(c: Cache, keys: string[]) {
  const todo = [...new Set(keys)].filter((k) => !(k in c.cells));
  console.log(`${c.path}: ${todo.length} cells to fetch (${Object.keys(c.cells).length} cached)`);
  let next = 0, done = 0;
  const worker = async () => {
    while (next < todo.length) {
      const k = todo[next++];
      c.cells[k] = await identify(c.service, k);
      if (++done % 2000 === 0) (console.log(`  ${done}/${todo.length}`), await Bun.write(c.path, JSON.stringify(c.cells)));
    }
  };
  await Promise.all(Array.from({ length: 32 }, worker));
  await Bun.write(c.path, JSON.stringify(c.cells));
}
let rlpMeta: { dgm: { name: string; acquired: string | null; heightDatum: string | null }[]; dom: { name: string; acquired: string | null; heightDatum: string | null }[] } | null = null;
let ground = (x: number, z: number) => mnt.cells[keyOf(x, z)] - o.height;
let standing = (x: number, z: number) => mns.cells[keyOf(x, z)] - mnt.cells[keyOf(x, z)];
// Tree height at a grid point: the surface model's standing height, except at Suzuka (below).
let treeHeight = (x: number, z: number) => standing(x, z);
// The CHMv2 tile (zoom-10 quadkey) covering each circuit that uses it: Suzuka (EM #772), Miami.
const CHM_TILE = ({ suzuka: "1330020320", miami: "0320231033" } as Record<string, string>)[CIRCUIT];
let chmMeta: { url: string; window: number[] } | null = null;
// Suzuka: the renderer nudges each tree up to 3.5 m on each axis off its grid point (src/scenery.ts
// JITTER), so a grid point needs 3.5 * sqrt(2) ~ 5 m from a footprint for the trunk to stay out of it
// (EM #776). Plus one area drawn by hand from the GSI photo: the large building south of the Hairpin
// and its forecourt, not in OSM, where CHMv2's 2016 imagery still shows woods.
const TREE_CLEAR = 5; // m
const NO_TREE_RINGS: [number, number][][] = CIRCUIT === "suzuka" ? [[[-575, 403], [-401, 403], [-401, 560], [-575, 560]]] : [];

// ---------- distance to the lap centreline (bucketed) ----------
const BK = 50;
const buckets = new Map<string, number[]>();
for (let k = 0; k < N; k++) {
  const key = `${Math.floor(cl[k * 3] / BK)},${Math.floor(cl[k * 3 + 2] / BK)}`;
  if (!buckets.has(key)) buckets.set(key, []);
  buckets.get(key)!.push(k);
}
function distToLap(x: number, z: number) {
  const bx = Math.floor(x / BK), bz = Math.floor(z / BK), r = Math.ceil(RANGE / BK);
  let best = Infinity;
  for (let i = bx - r; i <= bx + r; i++) for (let j = bz - r; j <= bz + r; j++)
    for (const k of buckets.get(`${i},${j}`) ?? []) {
      const n = (k + 1) % N;
      const ax = cl[k * 3], az = cl[k * 3 + 2], dx = cl[n * 3] - ax, dz = cl[n * 3 + 2] - az;
      const t = Math.max(0, Math.min(1, ((x - ax) * dx + (z - az) * dz) / (dx * dx + dz * dz || 1)));
      best = Math.min(best, Math.hypot(x - ax - t * dx, z - az - t * dz));
    }
  return best;
}

// ---------- buildings (OSM) ----------
const toLocal = (lon: number, lat: number): [number, number] => {
  const [e, n] = proj4("EPSG:4326", CRS, [lon, lat]) as [number, number];
  return [e - o.easting, -(n - o.northing)];
};
const corners = [[minX, minZ], [maxX, maxZ]].map(([x, z]) => proj4(CRS, "EPSG:4326", [x + o.easting, o.northing - z]) as [number, number]);
const [s, w, nn, e] = [Math.min(corners[0][1], corners[1][1]), Math.min(corners[0][0], corners[1][0]), Math.max(corners[0][1], corners[1][1]), Math.max(corners[0][0], corners[1][0])];
const osmPath = CIRCUIT === "spa" ? "data/raw/osm-buildings.json" : `data/raw/osm-buildings-${CIRCUIT}.json`;
let osm: any;
if (existsSync(osmPath)) osm = JSON.parse(await Bun.file(osmPath).text());
else {
  const q = `[out:json][timeout:90];(way["building"](${s},${w},${nn},${e});rel["building"](${s},${w},${nn},${e}););out tags geom;`;
  for (const url of OVERPASS) {
    try {
      const r = await fetch(url, { method: "POST", body: "data=" + encodeURIComponent(q) });
      if (!r.ok) throw new Error(String(r.status));
      osm = await r.json();
      break;
    } catch (err) {
      console.log(`overpass ${url} failed: ${err}`);
    }
  }
  if (!osm) {
    // Overpass busy: the main OSM API's map call, in tiles under its node limit, rebuilt into the same
    // shape (building ways with tags and node geometry).
    const nodes = new Map<number, { lat: number; lon: number }>(), bways = new Map<number, any>();
    const ways = new Map<number, number[]>(), brels = new Map<number, any>(); // every way: relation members
    const T = 0.01;
    for (let la = s; la < nn; la += T) for (let lo = w; lo < e; lo += T) {
      const r = await fetch(`https://api.openstreetmap.org/api/0.6/map.json?bbox=${lo},${la},${Math.min(e, lo + T)},${Math.min(nn, la + T)}`, { headers: { "User-Agent": "spa-kinesthetic-map-bake/1.0" } });
      if (!r.ok) throw new Error(`OSM API ${r.status}`);
      for (const el of (await r.json()).elements) {
        if (el.type === "node") nodes.set(el.id, { lat: el.lat, lon: el.lon });
        else if (el.type === "way") { ways.set(el.id, el.nodes); if (el.tags?.building) bways.set(el.id, el); }
        else if (el.type === "relation" && el.tags?.building) brels.set(el.id, el);
      }
    }
    const geom = (ids: number[]) => ids.map((id) => nodes.get(id)).filter(Boolean);
    osm = {
      elements: [
        ...[...bways.values()].map((wy) => ({ type: "way", id: wy.id, tags: wy.tags, geometry: geom(wy.nodes) })),
        ...[...brels.values()].map((r) => ({
          type: "relation", id: r.id, tags: r.tags,
          members: r.members.filter((m: any) => m.type === "way" && ways.has(m.ref)).map((m: any) => ({ type: "way", ref: m.ref, role: m.role, geometry: geom(ways.get(m.ref)!) })),
        })),
      ],
    };
  }
  await Bun.write(osmPath, JSON.stringify(osm));
}
type Building = { ring: [number, number][]; holes?: [number, number][][]; levels?: number; tagged?: number; kind: string; osm?: string };
const footprints: Building[] = [];
const droppedRings: [number, number][][] = []; // over or beside the road: no building, and no trees on its roof
let dropped = 0;
// Each footprint candidate: a building way, or each closed outer way of a building multipolygon
// relation (Hard Rock Stadium) with the closed inner ways inside it as holes. Relations whose rings
// are split over several ways are not joined.
// Heights derived from published dimensions for buildings OSM gives none (per OSM element), used as tagged.
const PUBLISHED: Record<string, Record<string, { m: number; source: string }>> = {
  miami: {
    // EM #929: spire tips 357 ft above ground, 200 ft above the roof, so the canopy is 157 ft (47.85 m)
    // above ground; drawn as a flat roof at that height (a simplification of the canopy).
    r2278785: { m: 47.9, source: "Hard Rock Stadium canopy: 357 ft spire tips less 200 ft spires above the roof = 157 ft (Miami Dolphins, Hard Rock Stadium Modernization, p. 2: https://media.miamidolphins.com/wp-content/uploads/2016/09/Hard-Rock-Stadium-Modernization.pdf)" },
  },
};
type Raw = { el: any; ring: [number, number][]; holes: [number, number][][] };
const ringOf = (geom: any[]) => geom.map((g: any) => toLocal(g.lon, g.lat)) as [number, number][];
const closed = (g: any[] | undefined) => !!g && g.length >= 4 && g[0].lat === g.at(-1).lat && g[0].lon === g.at(-1).lon;
const raws: Raw[] = [];
for (const el of osm.elements ?? []) {
  if (el.type === "way" && el.geometry && el.geometry.length >= 4) raws.push({ el, ring: ringOf(el.geometry), holes: [] });
  else if (el.type === "relation" && el.tags?.type === "multipolygon") {
    const outers = el.members.filter((m: any) => m.role === "outer" && closed(m.geometry)).map((m: any) => ringOf(m.geometry));
    const inners = el.members.filter((m: any) => m.role === "inner" && closed(m.geometry)).map((m: any) => ringOf(m.geometry));
    for (const ring of outers) raws.push({ el, ring, holes: inners.filter((h: [number, number][]) => inside(ring, h[0][0], h[0][1])).map((h: [number, number][]) => h.slice(0, -1)) });
  }
}
for (const { el, ring, holes } of raws) {
  if (ring.every(([x, z]) => x < minX || x > maxX || z < minZ || z > maxZ)) continue;
  // Every 2 m centreline sample: a footbridge over the road can be narrower than 8 m (Silverstone's over
  // the Hamilton Straight at the grid stood in the chase camera's view).
  if (ring.some(([x, z]) => distToLap(x, z) <= ROAD_CLEAR) || Array.from({ length: N }, (_, k) => k).some((k) => inside(ring, cl[k * 3], cl[k * 3 + 2]))) {
    dropped++;
    droppedRings.push(ring);
    continue;
  }
  const lv = parseFloat(el.tags?.["building:levels"]);
  // OSM `height` in metres ("45", "45 m"); only Marina Bay and Miami read it (no surface model there).
  const pub = PUBLISHED[CIRCUIT]?.[`${el.type[0]}${el.id}`];
  const ht = pub ? pub.m : (FLAT || US) && /^\s*[\d.]+\s*(m)?\s*$/.test(el.tags?.height ?? "") ? parseFloat(el.tags.height) : NaN;
  footprints.push({ ring: ring.slice(0, -1), ...(holes.length ? { holes } : {}), osm: `${el.type[0]}${el.id}`, levels: Number.isFinite(lv) ? lv : undefined, ...(Number.isFinite(ht) && ht > 0 ? { tagged: ht } : {}), kind: el.tags?.building ?? "yes" });
}
console.log(`${footprints.length} OSM building footprints (${dropped} on or over the road dropped)`);
function distToRing(ring: [number, number][], x: number, z: number) {
  let best = Infinity;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [ax, az] = ring[j], dx = ring[i][0] - ax, dz = ring[i][1] - az;
    const t = Math.max(0, Math.min(1, ((x - ax) * dx + (z - az) * dz) / (dx * dx + dz * dz || 1)));
    best = Math.min(best, Math.hypot(x - ax - t * dx, z - az - t * dz));
  }
  return best;
}
function inside(ring: [number, number][], x: number, z: number) {
  let c = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, zi] = ring[i], [xj, zj] = ring[j];
    if (zi > z !== zj > z && x < ((xj - xi) * (z - zi)) / (zj - zi) + xi) c = !c;
  }
  return c;
}
// Sample points inside each footprint: centroid plus points pulled 30% toward it from each corner.
const samplesOf = (b: Building) => {
  const cx = b.ring.reduce((a, p) => a + p[0], 0) / b.ring.length, cz = b.ring.reduce((a, p) => a + p[1], 0) / b.ring.length;
  return [[cx, cz], ...b.ring.map(([x, z]) => [x + (cx - x) * 0.3, z + (cz - z) * 0.3])].filter(([x, z]) => inside(b.ring, x, z));
};

// ---------- fetch heights ----------
const grid: [number, number][] = [];
for (let x = Math.ceil(minX / STEP) * STEP; x <= maxX; x += STEP)
  for (let z = Math.ceil(minZ / STEP) * STEP; z <= maxZ; z += STEP) {
    const d = distToLap(x, z);
    if (d > ROAD_CLEAR && d <= RANGE) grid.push([x, z]);
  }
console.log(`${grid.length} tree grid points within ${RANGE} m of the lap`);
const bPoints = footprints.flatMap((b) => [...samplesOf(b), ...b.ring]);
if (IGN) {
  const box = [o.easting + minX - 20, o.northing - maxZ - 20, o.easting + maxX + 20, o.northing - minZ + 20] as const;
  const dtm = await ignDem(...box), dsm = await ignDem(...box, IGN_DSM_LAYER);
  ground = (x, z) => dtm.sample(x + o.easting, o.northing - z) - o.height;
  standing = (x, z) => dsm.sample(x + o.easting, o.northing - z) - dtm.sample(x + o.easting, o.northing - z);
} else if (UK) {
  const box = [o.easting + minX - 2, o.northing - maxZ - 2, o.easting + maxX + 2, o.northing - minZ + 2] as const;
  const dtm = await ukRaster("dtm", ...box), dsm = await ukRaster("dsm", ...box);
  ground = (x, z) => dtm.sample(x + o.easting, o.northing - z) - o.height;
  standing = (x, z) => dsm.sample(x + o.easting, o.northing - z) - dtm.sample(x + o.easting, o.northing - z);
  ukTiles = [...dtm.tiles, ...dsm.tiles];
} else if (GSI || US) {
  const dem = US
    ? await usgsDem(USGS_TILES[CIRCUIT], o.easting + minX - 20, o.northing - maxZ - 20, o.easting + maxX + 20, o.northing - minZ + 20)
    : await gsiDem(CRS, o.easting + minX - 20, o.northing - maxZ - 20, o.easting + maxX + 20, o.northing - minZ + 20);
  ground = (x, z) => dem.sample(x + o.easting, o.northing - z) - o.height;
  standing = () => NaN; // no surface model: buildings by levels or 6 m
  // Trees from Meta/WRI CHMv2's estimated canopy height above ground (PO #764, EM #772); buildings keep
  // their OSM heights.
  const chm = await chmRaster(CHM_TILE, CRS, o.easting + minX - 20, o.northing - maxZ - 20, o.easting + maxX + 20, o.northing - minZ + 20);
  // CHMv2's imagery is from 2016: where the circuit's newer GSI photo shows roof or pavement (over half
  // of the 10 m cell grey or white), the canopy is gone, so no tree.
  const photoMeta = JSON.parse(await Bun.file(`public/data/${CIRCUIT}-ortho.json`).text());
  const photo = jpeg.decode(new Uint8Array(await Bun.file(`public/data/${CIRCUIT}-ortho.jpg`).arrayBuffer()), { useTArray: true });
  const pb = photoMeta.bounds, r = 5 / photoMeta.metresPerPixel;
  const greyShare = (x: number, z: number) => {
    const cx = ((x - pb.minX) / (pb.maxX - pb.minX)) * photo.width, cy = ((z - pb.minZ) / (pb.maxZ - pb.minZ)) * photo.height;
    let n = 0, grey = 0;
    for (let py = Math.max(0, Math.floor(cy - r)); py < Math.min(photo.height, cy + r); py++)
      for (let px = Math.max(0, Math.floor(cx - r)); px < Math.min(photo.width, cx + r); px++) {
        const i = (py * photo.width + px) * 4, R = photo.data[i], G = photo.data[i + 1], B = photo.data[i + 2];
        n++;
        if (Math.max(R, G, B) - Math.min(R, G, B) < 25 && (R + G + B) / 3 > 110) grey++;
      }
    return n ? grey / n : 0;
  };
  treeHeight = (x, z) => (greyShare(x, z) > 0.5 ? NaN : chm.sample(x + o.easting, o.northing - z));
  chmMeta = { url: chm.url, window: chm.window };
} else if (FLAT) {
  ground = () => -o.height;
  standing = () => NaN;
  treeHeight = () => NaN;
} else if (RLP) {
  const box = [o.easting + minX - 2, o.northing - maxZ - 2, o.easting + maxX + 2, o.northing - minZ + 2] as const;
  const dgm = await rlpRaster("dgm1", ...box), dom = await rlpRaster("dom1", ...box);
  ground = (x, z) => dgm.sample(x + o.easting, o.northing - z) - o.height;
  standing = (x, z) => dom.sample(x + o.easting, o.northing - z) - dgm.sample(x + o.easting, o.northing - z);
  rlpMeta = { dgm: dgm.metas, dom: dom.metas };
} else {
  await fill(mnt, [...grid, ...bPoints].map(([x, z]) => keyOf(x, z)));
  await fill(mns, [...grid, ...footprints.flatMap(samplesOf)].map(([x, z]) => keyOf(x, z)));
}

// ---------- assemble ----------
const r1 = (v: number) => Math.round(v * 10) / 10;
const heightFrom = { tagged: 0, levels: 0, default: 0 };
const buildings = footprints.map((b) => {
  // A measured OSM height (Marina Bay) is used as tagged, past the 60 m cap that guards the LiDAR medians.
  if (b.tagged != null) {
    heightFrom.tagged++;
    const base = Math.min(...b.ring.map(([x, z]) => ground(x, z)).filter(Number.isFinite));
    return { ring: b.ring.flatMap(([x, z]) => [r1(x), r1(z)]), ...(b.holes ? { holes: b.holes.map((h) => h.flatMap(([x, z]) => [r1(x), r1(z)])) } : {}), base: r1(base), height: r1(Math.max(2.5, b.tagged)), kind: b.kind };
  }
  const hs = samplesOf(b).map(([x, z]) => standing(x, z)).filter((h) => Number.isFinite(h) && h > 1).sort((a, c) => a - c);
  if (!hs.length) heightFrom[b.levels ? "levels" : "default"]++;
  const height = hs.length ? hs[Math.floor(hs.length / 2)] : b.levels ? b.levels * 3 : 6;
  const base = Math.min(...b.ring.map(([x, z]) => ground(x, z)).filter(Number.isFinite));
  return { ring: b.ring.flatMap(([x, z]) => [r1(x), r1(z)]), ...(b.holes ? { holes: b.holes.map((h) => h.flatMap(([x, z]) => [r1(x), r1(z)])) } : {}), base: r1(base), height: r1(Math.min(60, Math.max(2.5, height))), kind: b.kind, ...(FLAT || US ? { estimated: true } : {}) };
}).filter((b) => Number.isFinite(b.base));
const trees: number[] = [];
for (const [x, z] of grid) {
  const h = treeHeight(x, z), y = ground(x, z);
  if (!Number.isFinite(h) || !Number.isFinite(y) || h < MIN_TREE || h > MAX_TREE) continue;
  if (footprints.some((b) => inside(b.ring, x, z)) || droppedRings.some((r) => inside(r, x, z))) continue;
  if ((GSI || US) && [...footprints.map((b) => b.ring), ...droppedRings, ...NO_TREE_RINGS].some((r) => inside(r, x, z) || distToRing(r, x, z) < TREE_CLEAR)) continue;
  trees.push(x, r1(y), z, r1(h));
}
console.log(`${trees.length / 4} trees, ${buildings.length} buildings`, FLAT || US ? heightFrom : "");

await Bun.write(
  `public/data/${CIRCUIT}-scenery.json`,
  JSON.stringify({
    meta: {
      localOrigin: o,
      sources: FLAT ? {
        heights: "building heights from OSM height tags where mapped, elsewhere estimated (3 m per floor, else 6 m), on level ground (assumed)",
        footprints: "© OpenStreetMap contributors (ODbL), building ways",
      } : US ? {
        heights: `building heights from OSM height tags where mapped, elsewhere estimated (3 m per floor, else 6 m); tree heights estimated by Meta and WRI CHMv2 canopy height map (2026, ${CHM_LICENCE}); ground from ${USGS_ATTRIBUTION} (public domain)`,
        trees: { dataset: CHM_REGISTRY, citation: CHM_CITATION, licence: CHM_LICENCE, tile: chmMeta!.url, window3857px: chmMeta!.window },
        footprints: "© OpenStreetMap contributors (ODbL), building ways",
      } : UK ? {
        heights: `Environment Agency National LIDAR Programme first-return DSM ${UK_DSM_YEAR} minus LIDAR Composite DTM ${UK_YEAR}, 1 m (${UK_LICENCE}): ${UK_CATALOGUE} tiles ${ukTiles.join(", ")}`,
        footprints: "© OpenStreetMap contributors (ODbL), building ways",
      } : IGN ? {
        heights: `IGN surface model minus RGE ALTI, 1 m (Licence Ouverte 2.0): ${IGN_WMS} layers ${IGN_DSM_LAYER} and ${IGN_DEM_LAYER}`,
        footprints: "© OpenStreetMap contributors (ODbL), building ways",
      } : GSI ? {
        heights: `tree heights estimated by Meta and WRI CHMv2 canopy height map (2026, ${CHM_LICENCE}); building heights from OSM building:levels (3 m each) or 6 m; ground from GSI DEM5A (国土地理院)`,
        trees: { dataset: CHM_REGISTRY, citation: CHM_CITATION, licence: CHM_LICENCE, tile: chmMeta!.url, window3857px: chmMeta!.window },
        footprints: "© OpenStreetMap contributors (ODbL), building ways",
      } : rlpMeta ? {
        heights: "LVermGeo RLP DOM1 minus DGM1, 1 m (dl-de/by-2-0)",
        dom: `https://geobasis-rlp.de/data/dom1/current/tif/ (${[...new Set(rlpMeta.dom.map((m) => m.acquired))].join(", ")}; ${[...new Set(rlpMeta.dom.map((m) => m.heightDatum))].join(", ")})`,
        dgm: `https://geobasis-rlp.de/data/dgm1/current/tif/ (${[...new Set(rlpMeta.dgm.map((m) => m.acquired))].join(", ")}; ${[...new Set(rlpMeta.dgm.map((m) => m.heightDatum))].join(", ")})`,
        tiles: [...rlpMeta.dgm, ...rlpMeta.dom].map((m) => m.name),
        footprints: "© OpenStreetMap contributors (ODbL), building ways",
      } : {
        heights: "SPW Relief de la Wallonie MNS 2021-2022 minus MNT 2021-2022, 0.5 m (CC BY 4.0)",
        mns: MNS,
        mnt: MNT,
        footprints: "© OpenStreetMap contributors (ODbL), building ways via Overpass",
      },
      notes: FLAT ? [
        `Buildings: OSM footprints. Height from the OSM height tag on ${heightFrom.tagged}; estimated on the rest (marked estimated: true): ${heightFrom.levels} at 3 m per building:levels, ${heightFrom.default} at the 6 m default, those capped at 60 m. Base = the level ground (no open terrain model is used for Singapore). Footprints within ${ROAD_CLEAR} m of the centreline (bridges, roofs over the road) are dropped.`,
        "Trees: none (no open surface or canopy model is used for Singapore).",
        "Visual only; nothing here is collided with.",
      ] : US ? [
        `Trees: ${STEP} m grid points ${ROAD_CLEAR}-${RANGE} m from the lap centreline with ${MIN_TREE}-${MAX_TREE} m estimated canopy height (Meta/WRI CHMv2, from 2016 satellite imagery; the USGS publishes no surface model), outside building footprints and dropped road-side footprints, not where the 2025 NAIP photo shows roof or pavement over half the cell, and at least ${TREE_CLEAR} m from every footprint.`,
        `Buildings: OSM footprints, ways and multipolygon relations (outer ring with its inner rings as holes). Height from the OSM height tag, or from published dimensions where OSM has none, on ${heightFrom.tagged}; estimated on the rest (marked estimated: true): ${heightFrom.levels} at 3 m per building:levels, ${heightFrom.default} at the 6 m default, those capped at 60 m.`,
        ...Object.values(PUBLISHED[CIRCUIT] ?? {}).map((p) => `Published height: ${p.m} m, ${p.source}.`),
        `Base = lowest USGS 3DEP ground under the corners. Footprints within ${ROAD_CLEAR} m of the centreline (bridges, roofs over the road) are dropped.`,
        "Visual only; nothing here is collided with.",
      ] : GSI ? [
        `Trees: ${STEP} m grid points ${ROAD_CLEAR}-${RANGE} m from the lap centreline with ${MIN_TREE}-${MAX_TREE} m estimated canopy height (Meta/WRI CHMv2, from satellite imagery; GSI has no open surface model), outside building footprints and dropped road-side footprints, not where the GSI photo shows roof or pavement over half the cell (the canopy map's imagery is from 2016), and at least ${TREE_CLEAR} m from every footprint and from the hand-drawn building south of the Hairpin (not in OSM), so the renderer's 3.5 m nudge keeps trunks out of buildings.`,
        `Buildings: OSM footprints; height = 3 m per building:levels, else 6 m; base = lowest DEM5A ground under the corners. Footprints within ${ROAD_CLEAR} m of the centreline (bridges, roofs over the road) are dropped.`,
        "Visual only; nothing here is collided with.",
      ] : [
        `Trees: ${STEP} m grid points ${ROAD_CLEAR}-${RANGE} m from the lap centreline with ${MIN_TREE}-${MAX_TREE} m standing height (MNS - MNT), outside building footprints.`,
        `Buildings: OSM footprints; height = median MNS - MNT inside the footprint, else 3 m per level, else 6 m (capped at 60 m); base = lowest ground under the corners. Footprints within ${ROAD_CLEAR} m of the centreline (bridges, roofs over the road) are dropped, and so are trees on their roofs.`,
        "Visual only; nothing here is collided with.",
      ],
      tree: "[x, groundY, z, height] per tree, local metres",
    },
    trees,
    buildings,
  }),
);
console.log(`wrote public/data/${CIRCUIT}-scenery.json`);
