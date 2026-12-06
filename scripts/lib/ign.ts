// IGN (Institut national de l'information géographique et forestière) open data for the bake scripts
// at Monaco, through the Géoplateforme raster WMS (data.geopf.fr/wms-r), requested directly in
// Lambert-93 (EPSG:2154), the circuit's metric CRS:
//  - RGE ALTI, the 1 m digital terrain model (ground only: bridges, buildings and tunnel roofs
//    removed), as raw 32-bit floats (image/x-bil), heights in NGF-IGN69 metres;
//  - BD ORTHO, the aerial photo (ORTHOIMAGERY.ORTHOPHOTOS).
// The raw tiles are cached in data/raw/ign/ (git-ignored).
// Licence: IGN data are open under the Licence Ouverte / Open Licence 2.0 (Etalab); credit IGN.
import { existsSync, mkdirSync } from "node:fs";
import proj4 from "proj4";

const RAW = "data/raw/ign";
const UA = { "User-Agent": "dryve-bake/0.1" };
export const IGN_WMS = "https://data.geopf.fr/wms-r";
export const IGN_LICENCE = "Licence Ouverte / Open Licence 2.0 (Etalab)";
export const IGN_ATTRIBUTION = "Elevation and aerial photo: © IGN (RGE ALTI, BD ORTHO)"; // the game adds the licence
export const IGN_DEM_LAYER = "ELEVATION.ELEVATIONGRIDCOVERAGE.HIGHRES";
export const IGN_DSM_LAYER = "ELEVATION.ELEVATIONGRIDCOVERAGE.HIGHRES.MNS"; // surface model: tree tops and roofs
export const IGN_PHOTO_LAYER = "ORTHOIMAGERY.ORTHOPHOTOS";

// RGF93 v1 / Lambert-93.
proj4.defs("EPSG:2154", "+proj=lcc +lat_0=46.5 +lon_0=3 +lat_1=49 +lat_2=44 +x_0=700000 +y_0=6600000 +ellps=GRS80 +towgs84=0,0,0,0,0,0,0 +units=m +no_defs");

// One WMS GetMap in Lambert-93 (bbox edges, north row first), cached.
export async function ignGetMap(layer: string, format: string, ext: string, minE: number, minN: number, maxE: number, maxN: number, w: number, h: number) {
  const dir = `${RAW}/${layer}`;
  mkdirSync(dir, { recursive: true });
  const path = `${dir}/${minE}_${minN}_${maxE}_${maxN}_${w}x${h}.${ext}`;
  if (!existsSync(path)) {
    const url = `${IGN_WMS}?SERVICE=WMS&VERSION=1.3.0&REQUEST=GetMap&LAYERS=${layer}&STYLES=&CRS=EPSG:2154` +
      `&BBOX=${minE},${minN},${maxE},${maxN}&WIDTH=${w}&HEIGHT=${h}&FORMAT=${encodeURIComponent(format)}`;
    for (let attempt = 0; ; attempt++) {
      try {
        const r = await fetch(url, { headers: UA });
        const type = r.headers.get("content-type") ?? "";
        if (!r.ok || !type.startsWith(format.split(";")[0])) throw new Error(`${url} -> ${r.status} ${type}`);
        await Bun.write(path, await r.arrayBuffer());
        break;
      } catch (e) {
        if (attempt >= 4) throw e;
        await Bun.sleep(1000 * (attempt + 1));
      }
    }
  }
  return path;
}

// RGE ALTI heights over a box of Lambert-93 (metres): bilinear between 1 m cell centres, read in
// 500 m tiles on a 500 m grid. NaN where IGN has no value (the sea).
export async function ignDem(minE: number, minN: number, maxE: number, maxN: number, layer = IGN_DEM_LAYER) {
  const T = 500, RES = 1, PX = T / RES;
  const e0 = Math.floor(minE / T) * T, n0 = Math.floor(minN / T) * T, e1 = Math.ceil(maxE / T) * T, n1 = Math.ceil(maxN / T) * T;
  const W = (e1 - e0) / RES, H = (n1 - n0) / RES, grid = new Float32Array(W * H).fill(NaN);
  let tiles = 0;
  for (let e = e0; e < e1; e += T) for (let n = n0; n < n1; n += T) {
    const path = await ignGetMap(layer, "image/x-bil;bits=32", "bil", e, n, e + T, n + T, PX, PX);
    const v = new Float32Array(await Bun.file(path).arrayBuffer());
    const c0 = (e - e0) / RES, r0 = (n1 - n - T) / RES; // tile's first column, and its top row (north first)
    for (let r = 0; r < PX; r++) for (let c = 0; c < PX; c++) {
      const x = v[r * PX + c];
      // No data is -99999 (the sea); the WMS resamples, so cells at the coast blend it with real heights
      // into values of tens or hundreds of metres below sea level: those are no data too.
      if (x > -20) grid[(r0 + r) * W + c0 + c] = x;
    }
    tiles++;
  }
  console.log(`${layer}: ${tiles} tiles of ${T} m at ${RES} m`);
  const px = (c: number, r: number) => (c < 0 || r < 0 || c >= W || r >= H ? NaN : grid[r * W + c]);
  const sample = (e: number, n: number): number => {
    const gx = (e - e0) / RES - 0.5, gy = (n1 - n) / RES - 0.5; // cell centres at .5
    const i = Math.floor(gx), j = Math.floor(gy), fx = gx - i, fy = gy - j;
    return (px(i, j) * (1 - fx) + px(i + 1, j) * fx) * (1 - fy) + (px(i, j + 1) * (1 - fx) + px(i + 1, j + 1) * fx) * fy;
  };
  return { sample, box: [e0, n0, e1, n1] };
}
