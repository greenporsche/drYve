// USGS 3D Elevation Program (3DEP) 1 m bare-earth DEM for the bake scripts in the United States (Miami,
// PO #917, EM #920/#921): lidar project tiles (10 km, NAD83 / UTM, heights in metres above NAVD 88) as
// cloud-optimised GeoTIFFs on the National Map's S3 staging bucket, read as a window over the box asked
// for; the window is cached in data/raw/usgs/ (git-ignored).
// Licence: public domain (U.S. Government work); credit the U.S. Geological Survey.
import { existsSync, mkdirSync } from "node:fs";
import proj4 from "proj4";
import { fromUrl } from "geotiff";

export type UsgsTile = { name: string; project: string; crs: string; acquired: string };
// The tile(s) under each circuit, from the 3DEP ImageServer's catalogue at the circuit (EM #921).
export const USGS_TILES: Record<string, UsgsTile[]> = {
  miami: [{ name: "USGS_1M_17_x57y288_FL_MiamiDade_D23", project: "FL_MiamiDade_D23", crs: "EPSG:26917", acquired: "2023-12-27 to 2024-05-29" }],
};
export const usgsUrl = (t: UsgsTile) =>
  `https://prd-tnm.s3.amazonaws.com/StagedProducts/Elevation/1m/Projects/${t.project}/TIFF/${t.name}.tif`;
export const USGS_CATALOGUE = "https://www.usgs.gov/3d-elevation-program";
export const USGS_LICENCE = "Public domain (U.S. Government work)";
export const USGS_ATTRIBUTION = "U.S. Geological Survey, 3D Elevation Program"; // the game adds "Elevation:"

// NAD83 / UTM 17N. NAD83 and WGS84 differ by about 1 m here; every layer (OSM road, barriers, scenery,
// aerial photo) goes through this same transform, so they stay aligned with each other.
proj4.defs("EPSG:26917", "+proj=utm +zone=17 +datum=NAD83 +units=m +no_defs");

const RAW = "data/raw/usgs";

// A raster over a box of the tile's grid (metres): bilinear between 1 m cell centres.
export async function usgsDem(tiles: UsgsTile[], minE: number, minN: number, maxE: number, maxN: number) {
  mkdirSync(RAW, { recursive: true });
  const parts: { data: Float32Array; x0: number; y0: number; w: number; h: number }[] = [];
  for (const t of tiles) {
    const img = await (await fromUrl(usgsUrl(t))).getImage();
    const [ox, oy] = img.getOrigin(), [rx, ry] = img.getResolution(); // ry < 0: rows run south
    const c0 = Math.max(0, Math.floor((minE - ox) / rx)), c1 = Math.min(img.getWidth(), Math.ceil((maxE - ox) / rx) + 1);
    const r0 = Math.max(0, Math.floor((maxN - oy) / ry)), r1 = Math.min(img.getHeight(), Math.ceil((minN - oy) / ry) + 1);
    if (c1 <= c0 || r1 <= r0) continue;
    const w = c1 - c0, h = r1 - r0;
    const cache = `${RAW}/${t.name}-${c0}-${r0}-${w}x${h}.f32`;
    let data: Float32Array;
    if (existsSync(cache)) data = new Float32Array(await Bun.file(cache).arrayBuffer());
    else {
      const raw = (await img.readRasters({ window: [c0, r0, c1, r1], interleave: true })) as unknown as Float32Array;
      data = Float32Array.from(raw, (v) => (v < -1000 ? NaN : v)); // no data is -999999
      await Bun.write(cache, data.buffer);
    }
    parts.push({ data, x0: ox + c0 * rx, y0: oy + r0 * ry, w, h });
  }
  if (!parts.length) throw new Error("USGS 3DEP: no tile covers the box");
  console.log(`USGS 3DEP: ${tiles.map((t) => t.name).join(", ")} (1 m)`);
  const cell = (e: number, n: number): number => {
    for (const t of parts) {
      const c = Math.floor(e - t.x0), r = Math.floor(t.y0 - n);
      if (c >= 0 && r >= 0 && c < t.w && r < t.h) return t.data[r * t.w + c];
    }
    return NaN;
  };
  const sample = (e: number, n: number): number => {
    const gx = e - 0.5, gy = n - 0.5;
    const i = Math.floor(gx), j = Math.floor(gy), tx = gx - i, ty = gy - j;
    const c = (a: number, b: number) => cell(a + 0.5, b + 0.5);
    return (c(i, j) * (1 - tx) + c(i + 1, j) * tx) * (1 - ty) + (c(i, j + 1) * (1 - tx) + c(i + 1, j + 1) * tx) * ty;
  };
  return { sample, cell };
}
