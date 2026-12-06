// Geospatial Information Authority of Japan (GSI, 国土地理院) open tiles for the bake scripts at
// Japanese circuits: the DEM5A elevation tiles (5 m grid from airborne laser survey, ground only:
// bridges and buildings removed) and the seamless aerial photo tiles. Both are Web Mercator XYZ tiles;
// we sample them at any point of the circuit's metric CRS (JGD2011 / Japan Plane Rectangular CS,
// EPSG:6674 at Suzuka) by projecting back to longitude/latitude. Tiles are downloaded once into
// data/raw/gsi/ (git-ignored).
//
// Heights are orthometric (Tokyo Bay mean sea level, T.P.), in metres; "e" in a text tile is no data.
// Terms: GSI content is usable under its terms of use, compatible with CC BY 4.0; credit
// "国土地理院 (GSI Japan)" and say the data was processed.
import { existsSync, mkdirSync } from "node:fs";
import proj4 from "proj4";

const RAW = "data/raw/gsi";
const UA = { "User-Agent": "dryve-bake/0.1" };
export const GSI_LICENCE = "GSI Japan terms of use (compatible with CC BY 4.0)";
export const GSI_ATTRIBUTION = "Elevation and aerial photos: 国土地理院 (GSI Japan), data processed";
export const GSI_DEM_URL = "https://cyberjapandata.gsi.go.jp/xyz/dem5a/{z}/{x}/{y}.txt";
export const GSI_PHOTO_URL = "https://cyberjapandata.gsi.go.jp/xyz/seamlessphoto/{z}/{x}/{y}.jpg";

// JGD2011 / Japan Plane Rectangular CS VI (Suzuka is in Mie prefecture, zone VI). proj4 returns
// [easting, northing], the order the bakes use (EPSG's own axis order is northing first).
proj4.defs("EPSG:6674", "+proj=tmerc +lat_0=36 +lon_0=136 +k=0.9999 +x_0=0 +y_0=0 +ellps=GRS80 +towgs84=0,0,0,0,0,0,0 +units=m +no_defs");

async function download(url: string, path: string) {
  if (existsSync(path)) return;
  for (let attempt = 0; ; attempt++) {
    try {
      const r = await fetch(url, { headers: UA });
      // A tile outside the survey is a 404: cache it as empty (no data there).
      if (r.status === 404) return void (await Bun.write(path, ""));
      if (!r.ok) throw new Error(`${url} -> ${r.status}`);
      return void (await Bun.write(path, await r.arrayBuffer()));
    } catch (e) {
      if (attempt >= 4) throw e;
      await Bun.sleep(1000 * (attempt + 1));
    }
  }
}

// Web Mercator tile coordinates (fractional) of a longitude/latitude at zoom z.
export function tileXY(lon: number, lat: number, z: number): [number, number] {
  const n = 2 ** z, r = (lat * Math.PI) / 180;
  return [((lon + 180) / 360) * n, ((1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2) * n];
}
export function tileLonLat(x: number, y: number, z: number): [number, number] {
  const n = 2 ** z;
  return [(x / n) * 360 - 180, (Math.atan(Math.sinh(Math.PI * (1 - (2 * y) / n))) * 180) / Math.PI];
}

// Download every tile of `kind` covering a box of the CRS at zoom z (cached). Returns the tile range.
export async function gsiTiles(url: string, ext: string, crs: string, minE: number, minN: number, maxE: number, maxN: number, z: number) {
  const dir = `${RAW}/${url.split("/xyz/")[1].split("/")[0]}/${z}`;
  mkdirSync(dir, { recursive: true });
  const corners = [[minE, minN], [maxE, minN], [minE, maxN], [maxE, maxN]].map(([e, n]) => proj4(crs, "EPSG:4326", [e, n]) as [number, number]);
  const xy = corners.map(([lon, lat]) => tileXY(lon, lat, z));
  const x0 = Math.floor(Math.min(...xy.map((p) => p[0]))), x1 = Math.floor(Math.max(...xy.map((p) => p[0])));
  const y0 = Math.floor(Math.min(...xy.map((p) => p[1]))), y1 = Math.floor(Math.max(...xy.map((p) => p[1])));
  const jobs: [string, string][] = [];
  for (let x = x0; x <= x1; x++) for (let y = y0; y <= y1; y++)
    jobs.push([url.replace("{z}", `${z}`).replace("{x}", `${x}`).replace("{y}", `${y}`), `${dir}/${x}_${y}.${ext}`]);
  // Six downloads at a time: GSI refuses connections when asked for hundreds at once.
  let next = 0;
  await Promise.all(Array.from({ length: 6 }, async () => { while (next < jobs.length) { const [u, p] = jobs[next++]; await download(u, p); } }));
  return { dir, x0, x1, y0, y1, z };
}

// DEM5A heights over a box of the CRS (metres): bilinear between the zoom-15 tile pixel centres
// (~4 m at Suzuka's latitude; the 5 m source grid as GSI resamples it into the tiles).
export async function gsiDem(crs: string, minE: number, minN: number, maxE: number, maxN: number) {
  const Z = 15;
  const t = await gsiTiles(GSI_DEM_URL, "txt", crs, minE, minN, maxE, maxN, Z);
  const W = (t.x1 - t.x0 + 1) * 256, H = (t.y1 - t.y0 + 1) * 256;
  const grid = new Float32Array(W * H).fill(NaN);
  for (let x = t.x0; x <= t.x1; x++) for (let y = t.y0; y <= t.y1; y++) {
    const text = (await Bun.file(`${t.dir}/${x}_${y}.txt`).text()).trim();
    if (!text) continue; // no survey there (cached 404)
    const rows = text.split("\n");
    rows.forEach((row, r) => row.split(",").forEach((v, c) => {
      if (v !== "e") grid[((y - t.y0) * 256 + r) * W + (x - t.x0) * 256 + c] = parseFloat(v);
    }));
  }
  console.log(`dem5a: ${(t.x1 - t.x0 + 1) * (t.y1 - t.y0 + 1)} tiles at zoom ${Z}`);
  const px = (c: number, r: number) => (c < 0 || r < 0 || c >= W || r >= H ? NaN : grid[r * W + c]);
  const sample = (e: number, n: number): number => {
    const [lon, lat] = proj4(crs, "EPSG:4326", [e, n]) as [number, number];
    const [tx, ty] = tileXY(lon, lat, Z);
    const gx = (tx - t.x0) * 256 - 0.5, gy = (ty - t.y0) * 256 - 0.5; // pixel centres at .5
    const i = Math.floor(gx), j = Math.floor(gy), fx = gx - i, fy = gy - j;
    return (px(i, j) * (1 - fx) + px(i + 1, j) * fx) * (1 - fy) + (px(i, j + 1) * (1 - fx) + px(i + 1, j + 1) * fx) * fy;
  };
  return { sample, tiles: t };
}
