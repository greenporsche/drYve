// Meta and WRI's Version 2 High Resolution Canopy Height Maps (CHMv2) for the bake scripts: estimated
// canopy height above ground in whole metres, from machine learning on Vantor satellite imagery, in
// Web Mercator (EPSG:3857) tiles of 32768 px at about 1.19 m (EM #772). Used for Suzuka's trees,
// where Japan's GSI publishes no open surface model. Only the window over the circuit is read, from
// the cloud-optimised GeoTIFF on AWS (no key), and cached in data/raw/chm/ (git-ignored).
// Licence: CC BY 4.0.
import { existsSync, mkdirSync } from "node:fs";
import proj4 from "proj4";
import { fromUrl } from "geotiff";

const RAW = "data/raw/chm";
const BASE = "https://dataforgood-fb-data.s3.amazonaws.com/forests/v2/global/dinov3_global_chm_v2_ml3/chm";
export const CHM_REGISTRY = "https://registry.opendata.aws/dataforgood-fb-forestsv2/";
export const CHM_LICENCE = "CC BY 4.0";
export const CHM_CITATION =
  "Meta and World Resources Institude (WRI) - 2026. Version 2 High Resolution Canopy Height Maps (CHMv2). " +
  "Source imagery for CHM © 2016 Vantor (https://vantor.com/product/vivid/mosaic/).";

// Canopy height over a box of `crs` (metres), from one CHMv2 tile: bilinear between pixel centres.
export async function chmRaster(tile: string, crs: string, minE: number, minN: number, maxE: number, maxN: number) {
  const url = `${BASE}/${tile}.tif`;
  const img = await (await fromUrl(url)).getImage();
  const [ox, oy] = img.getOrigin(), [rx, ry] = img.getResolution(); // ry < 0: rows run south
  const corners = [[minE, minN], [maxE, minN], [maxE, maxN], [minE, maxN]].map(
    ([e, n]) => proj4(crs, "EPSG:3857", [e, n]) as [number, number],
  );
  const x0 = Math.floor((Math.min(...corners.map((c) => c[0])) - ox) / rx) - 2;
  const x1 = Math.ceil((Math.max(...corners.map((c) => c[0])) - ox) / rx) + 2;
  const y0 = Math.floor((Math.max(...corners.map((c) => c[1])) - oy) / ry) - 2;
  const y1 = Math.ceil((Math.min(...corners.map((c) => c[1])) - oy) / ry) + 2;
  const w = x1 - x0, h = y1 - y0, window = [x0, y0, x1, y1];
  mkdirSync(RAW, { recursive: true });
  const cache = `${RAW}/${tile}-${window.join("_")}.bin`;
  let data: Uint8Array;
  if (existsSync(cache)) data = new Uint8Array(await Bun.file(cache).arrayBuffer());
  else {
    data = (await img.readRasters({ window, interleave: true })) as unknown as Uint8Array;
    await Bun.write(cache, data);
  }
  console.log(`CHMv2 tile ${tile}: window [${window.join(",")}] (${w}x${h} px)`);
  const sample = (e: number, n: number): number => {
    const [x, y] = proj4(crs, "EPSG:3857", [e, n]) as [number, number];
    const gx = (x - ox) / rx - 0.5 - x0, gy = (y - oy) / ry - 0.5 - y0;
    const i = Math.floor(gx), j = Math.floor(gy), a = gx - i, b = gy - j;
    if (i < 0 || j < 0 || i + 1 >= w || j + 1 >= h) return NaN;
    const v = (c: number, r: number) => data[r * w + c];
    return (v(i, j) * (1 - a) + v(i + 1, j) * a) * (1 - b) + (v(i, j + 1) * (1 - a) + v(i + 1, j + 1) * a) * b;
  };
  return { sample, url, window };
}
