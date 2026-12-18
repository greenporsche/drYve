// Environment Agency (England) open elevation for the bake scripts at Silverstone: the 2022 LIDAR
// Composite DTM (ground: bridges, buildings and trees removed) and a first-return DSM (tree tops and
// roofs), both 1 m, in British National Grid (EPSG:27700), heights in metres above
// Ordnance Datum Newlyn. Served as 5 km GeoTIFF tiles (OS grid squares, e.g. SP64se) from the Defra
// Survey Data Download: the tile search below is the portal's own (EM #519). The zips are downloaded
// once into data/raw/uk/ (git-ignored). The WCS for the same coverage refuses anonymous downloads
// (HTTP 429), so it isn't used.
// Licence: Open Government Licence v3.0; credit the Environment Agency.
import { existsSync, mkdirSync } from "node:fs";
import proj4 from "proj4";
import { fromArrayBuffer } from "geotiff";

const RAW = "data/raw/uk";
const UA = { "User-Agent": "dryve-bake/0.1" };
const PORTAL = "https://environment.data.gov.uk/tiles/collections/survey";
export const UK_CATALOGUE = "https://environment.data.gov.uk/survey";
export const UK_LICENCE = "Open Government Licence v3.0";
export const UK_ATTRIBUTION = "© Environment Agency copyright and/or database right 2022. All rights reserved"; // the game adds "Elevation:" and the licence
export type UkKind = "dtm" | "dsm";
// The DSM is the National LIDAR Programme's 2019 first-return survey: the portal lists the 2022
// composite first-return DSM over Silverstone but serves 404 for it.
const PRODUCT: Record<UkKind, { id: string; year: string }> = {
  dtm: { id: "lidar_composite_dtm", year: "2022" },
  dsm: { id: "national_lidar_programme_first_return_dsm", year: "2019" },
};
export const UK_YEAR = PRODUCT.dtm.year;
export const UK_DSM_YEAR = PRODUCT.dsm.year;

// OSGB 1936 / British National Grid, with the 7-parameter Helmert shift to WGS84 (EPSG:1314; about
// 2 m accuracy, against OSTN15's centimetres: proj4js carries no grid files). Every layer of the
// circuit (OSM road, barriers, scenery, aerial photo) goes through this same transform, so they stay
// aligned with each other; only the terrain model's own position can differ by that much.
proj4.defs(
  "EPSG:27700",
  "+proj=tmerc +lat_0=49 +lon_0=-2 +k=0.9996012717 +x_0=400000 +y_0=-100000 +ellps=airy " +
    "+towgs84=446.448,-125.157,542.06,0.15,0.247,0.842,-20.489 +units=m +no_defs",
);

// The portal's tiles of one product over a box of British National Grid (metres).
async function tilesFor(kind: UkKind, minE: number, minN: number, maxE: number, maxN: number) {
  const ring = [[minE, minN], [maxE, minN], [maxE, maxN], [minE, maxN], [minE, minN]].map(
    ([e, n]) => proj4("EPSG:27700", "EPSG:4326", [e, n]) as [number, number],
  );
  const r = await fetch(`${PORTAL}/search`, {
    method: "POST",
    headers: { ...UA, "Content-Type": "application/geo+json" },
    body: JSON.stringify({ type: "Polygon", coordinates: [ring] }),
  });
  if (!r.ok) throw new Error(`EA tile search -> ${r.status}`);
  const res: { product: { id: string }; year: { id: string }; resolution: { id: string }; tile: { id: string; label: string }; uri: string }[] =
    (await r.json()).results;
  return res.filter((t) => t.product.id === PRODUCT[kind].id && t.year.id === PRODUCT[kind].year && t.resolution.id === "1");
}

// A raster over a box of British National Grid (metres): bilinear sample between 1 m cell centres.
export async function ukRaster(kind: UkKind, minE: number, minN: number, maxE: number, maxN: number) {
  mkdirSync(RAW, { recursive: true });
  const found = await tilesFor(kind, minE, minN, maxE, maxN);
  if (!found.length) throw new Error(`EA ${kind}: no ${PRODUCT[kind].year} 1 m tiles over the box`);
  const tiles: { data: Float32Array; x0: number; y0: number; w: number; h: number }[] = [];
  for (const t of found) {
    const zip = `${RAW}/${kind}-${t.tile.id}.zip`;
    if (!existsSync(zip)) {
      const r = await fetch(t.uri, { headers: UA });
      if (!r.ok) throw new Error(`${t.uri} -> ${r.status}`);
      await Bun.write(zip, await r.arrayBuffer());
    }
    // The GeoTIFF's name inside the zip differs by product (SP64se_DTM_1m.tif, FZ_DSM_SP6540_P_....tif).
    const listed = Bun.spawnSync(["unzip", "-Z1", zip]).stdout.toString().split("\n").find((f) => f.endsWith(".tif"));
    if (!listed) throw new Error(`EA ${kind}: no GeoTIFF in ${zip}`);
    const name = `${RAW}/${listed}`;
    if (!existsSync(name)) {
      const u = Bun.spawnSync(["unzip", "-o", "-q", zip, listed, "-d", RAW]);
      if (u.exitCode !== 0) throw new Error(`unzip ${zip}: ${u.stderr}`);
    }
    const img = await (await fromArrayBuffer(await Bun.file(name).arrayBuffer())).getImage();
    const [x0, y0] = img.getOrigin();
    const raw = (await img.readRasters({ interleave: true })) as unknown as Float32Array;
    const data = Float32Array.from(raw, (v) => (v < -1000 ? NaN : v)); // no data is -3.4e38
    tiles.push({ data, x0, y0, w: img.getWidth(), h: img.getHeight() });
  }
  console.log(`EA ${kind}: ${found.map((t) => t.tile.label).join(", ")} (${PRODUCT[kind].year}, 1 m)`);
  // Value of the 1 m cell holding (e, n), from whichever tile holds it.
  const cell = (e: number, n: number): number => {
    for (const t of tiles) {
      const c = Math.floor(e - t.x0), r = Math.floor(t.y0 - n);
      if (c >= 0 && r >= 0 && c < t.w && r < t.h) return t.data[r * t.w + c];
    }
    return NaN;
  };
  // Bilinear between the four cell centres around (e, n) (centres at x.5).
  const sample = (e: number, n: number): number => {
    const gx = e - 0.5, gy = n - 0.5;
    const i = Math.floor(gx), j = Math.floor(gy), tx = gx - i, ty = gy - j;
    const c = (a: number, b: number) => cell(a + 0.5, b + 0.5);
    return (c(i, j) * (1 - tx) + c(i + 1, j) * tx) * (1 - ty) + (c(i, j + 1) * (1 - tx) + c(i + 1, j + 1) * tx) * ty;
  };
  return { sample, cell, tiles: found.map((t) => `${PRODUCT[kind].id}-${PRODUCT[kind].year}-1m-${t.tile.label}`) };
}

// The Sentinel-2 photo for Silverstone is read by scripts/lib/s2.ts (shared with Marina Bay).
