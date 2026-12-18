// Copernicus Sentinel-2 L2A true colour (TCI, 10 m, 8-bit RGB) for the aerial photo where no open aerial
// survey covers a circuit: Silverstone (PO #754, EM #757) and Marina Bay (EM #864). One cloud-free
// scene per circuit, read as a window of its cloud-optimised GeoTIFF from Element84 Earth Search (AWS,
// no key), in the scene's UTM zone, and resampled onto the circuit's own grid.
// Licence: Copernicus Sentinel data terms (free, full and open), credit "Copernicus Sentinel data".
import proj4 from "proj4";
import { fromUrl } from "geotiff";

export type S2Scene = { id: string; date: string; tile: string; utm: string; note: string };
export const S2_SCENES: Record<string, S2Scene> = {
  silverstone: { id: "S2B_30UXC_20240719_0_L2A", date: "2024-07-19", tile: "30/U/XC", utm: "EPSG:32630", note: "0.17% cloud over the whole tile" },
  // 13% cloud over the whole tile, none over the circuit (EM #864; the SCL count is in the ortho JSON).
  "marina-bay": { id: "S2C_48NUG_20260822_0_L2A", date: "2026-08-22", tile: "48/N/UG", utm: "EPSG:32648", note: "13.1% cloud over the whole tile" },
};
proj4.defs("EPSG:32630", "+proj=utm +zone=30 +datum=WGS84 +units=m +no_defs");
proj4.defs("EPSG:32648", "+proj=utm +zone=48 +datum=WGS84 +units=m +no_defs");
export const S2_LICENCE = "Copernicus Sentinel data legal notice (free, full and open)";

export function s2Urls(s: S2Scene) {
  const [y, m] = s.date.split("-").map(Number);
  const dir = `https://sentinel-cogs.s3.us-west-2.amazonaws.com/sentinel-s2-l2a-cogs/${s.tile}/${y}/${m}/${s.id}`;
  return {
    tci: `${dir}/TCI.tif`,
    scl: `${dir}/SCL.tif`,
    catalogue: `https://earth-search.aws.element84.com/v1/collections/sentinel-2-l2a/items/${s.id}`,
    attribution: `Aerial photo: contains modified Copernicus Sentinel data ${s.date.slice(0, 4)} (Sentinel-2 L2A, ${s.date})`,
  };
}

// The scene's window over a box of the circuit's grid (gridCrs): bilinear colour at (e, n), and the
// scene classification's cloud and shadow cells in the same box (SCL, 20 m: 3 shadow, 8-9 cloud, 10 cirrus).
export async function s2Satellite(s: S2Scene, gridCrs: string, minE: number, minN: number, maxE: number, maxN: number) {
  const urls = s2Urls(s);
  const corners = [[minE, minN], [maxE, minN], [maxE, maxN], [minE, maxN]].map(
    ([e, n]) => proj4(gridCrs, s.utm, [e, n]) as [number, number],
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
  const tci = await read(urls.tci, 2);
  const scl = await read(urls.scl, 0);
  const classes: Record<number, number> = {};
  for (const v of scl.data) classes[v] = (classes[v] ?? 0) + 1;
  const cloudy = (classes[3] ?? 0) + (classes[8] ?? 0) + (classes[9] ?? 0) + (classes[10] ?? 0);
  console.log(`sentinel-2 ${s.id}: TCI window ${tci.w}x${tci.h} px; SCL ${scl.data.length} cells, ${cloudy} cloud/shadow`, classes);
  // Bilinear between TCI pixel centres around (e, n), channel ch (0-2).
  const sample = (e: number, n: number, ch: number): number => {
    const [x, y] = proj4(gridCrs, s.utm, [e, n]) as [number, number];
    const gx = (x - tci.ox) / tci.rx - 0.5 - tci.x0, gy = (y - tci.oy) / tci.ry - 0.5 - tci.y0;
    const i = Math.floor(gx), j = Math.floor(gy), a = gx - i, b = gy - j;
    const v = (c: number, r: number) => tci.data[(r * tci.w + c) * tci.bands + ch];
    return (v(i, j) * (1 - a) + v(i + 1, j) * a) * (1 - b) + (v(i, j + 1) * (1 - a) + v(i + 1, j + 1) * a) * b;
  };
  return { sample, sclCells: scl.data.length, cloudShadowCells: cloudy, sclClasses: classes };
}
