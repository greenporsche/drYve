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
import { fromArrayBuffer, fromUrl } from "geotiff";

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

// Copernicus Sentinel-2 L2A true colour (TCI, 10 m, 8-bit RGB) for the aerial photo: no open UK
// aerial survey covers Silverstone (PO #754, EM #757). One cloud-free summer scene, read as a
// window of its cloud-optimised GeoTIFF from Element84 Earth Search (AWS, no key), in UTM 30N.
// Licence: Copernicus Sentinel data terms (free, full and open), credit "Copernicus Sentinel data".
export const S2_SCENE = "S2B_30UXC_20240719_0_L2A"; // 2024-07-19, 0.17% cloud over the whole tile
export const S2_DATE = "2024-07-19";
const S2_DIR = "https://sentinel-cogs.s3.us-west-2.amazonaws.com/sentinel-s2-l2a-cogs/30/U/XC/2024/7/" + S2_SCENE;
export const S2_TCI = `${S2_DIR}/TCI.tif`;
export const S2_CATALOGUE = `https://earth-search.aws.element84.com/v1/collections/sentinel-2-l2a/items/${S2_SCENE}`;
export const S2_LICENCE = "Copernicus Sentinel data legal notice (free, full and open)";
export const S2_ATTRIBUTION = `Aerial photo: contains modified Copernicus Sentinel data ${S2_DATE.slice(0, 4)} (Sentinel-2 L2A, ${S2_DATE})`;
proj4.defs("EPSG:32630", "+proj=utm +zone=30 +datum=WGS84 +units=m +no_defs");

// The scene's window over a box of British National Grid: bilinear colour at (e, n), and the scene
// classification's cloud and shadow cells in the same box (SCL, 20 m: 3 shadow, 8-9 cloud, 10 cirrus).
export async function ukSatellite(minE: number, minN: number, maxE: number, maxN: number) {
  const corners = [[minE, minN], [maxE, minN], [maxE, maxN], [minE, maxN]].map(
    ([e, n]) => proj4("EPSG:27700", "EPSG:32630", [e, n]) as [number, number],
  );
  const read = async (url: string, pad: number) => {
    const img = await (await fromUrl(url)).getImage();
    const [ox, oy] = img.getOrigin(), [rx, ry] = img.getResolution(); // ry < 0: rows run south
    const x0 = Math.floor((Math.min(...corners.map((c) => c[0])) - ox) / rx) - pad;
    const x1 = Math.ceil((Math.max(...corners.map((c) => c[0])) - ox) / rx) + pad;
    const y0 = Math.floor((Math.max(...corners.map((c) => c[1])) - oy) / ry) - pad;
    const y1 = Math.ceil((Math.min(...corners.map((c) => c[1])) - oy) / ry) + pad;
    const data = (await img.readRasters({ window: [x0, y0, x1, y1], interleave: true })) as unknown as Uint8Array;
    return { data, x0, y0, w: x1 - x0, h: y1 - y0, ox, oy, rx, ry, bands: img.getSamplesPerPixel() };
  };
  const tci = await read(S2_TCI, 2);
  const scl = await read(`${S2_DIR}/SCL.tif`, 0);
  const classes: Record<number, number> = {};
  for (const v of scl.data) classes[v] = (classes[v] ?? 0) + 1;
  const cloudy = (classes[3] ?? 0) + (classes[8] ?? 0) + (classes[9] ?? 0) + (classes[10] ?? 0);
  console.log(`sentinel-2 ${S2_SCENE}: TCI window ${tci.w}x${tci.h} px; SCL ${scl.data.length} cells, ${cloudy} cloud/shadow`, classes);
  // Bilinear between TCI pixel centres around (e, n), channel ch (0-2).
  const sample = (e: number, n: number, ch: number): number => {
    const [x, y] = proj4("EPSG:27700", "EPSG:32630", [e, n]) as [number, number];
    const gx = (x - tci.ox) / tci.rx - 0.5 - tci.x0, gy = (y - tci.oy) / tci.ry - 0.5 - tci.y0;
    const i = Math.floor(gx), j = Math.floor(gy), a = gx - i, b = gy - j;
    const v = (c: number, r: number) => tci.data[(r * tci.w + c) * tci.bands + ch];
    return (v(i, j) * (1 - a) + v(i + 1, j) * a) * (1 - b) + (v(i, j + 1) * (1 - a) + v(i + 1, j + 1) * a) * b;
  };
  return { sample, sclCells: scl.data.length, cloudShadowCells: cloudy, sclClasses: classes };
}
