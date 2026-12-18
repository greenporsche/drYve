// Offline bake of the aerial photo draped on the ground (scenery stage 2). Run after the terrain bake:
//   bun scripts/bake-ortho.ts   -> public/data/spa-ortho.jpg + public/data/spa-ortho.json
//
// One image over the terrain's X/Z bounds, exported by the SPW orthophoto MapServer directly in
// EPSG:3812 (the same CRS and local origin as the road and terrain), so the browser does no GIS work:
// a vertex's texture coordinate is a linear function of its local X/Z (see `uv` in the JSON).
import { mkdirSync } from "node:fs";
import proj4 from "proj4";
import jpeg from "jpeg-js";
import { gsiTiles, tileXY, GSI_PHOTO_URL, GSI_LICENCE } from "./lib/gsi";
import { ignGetMap, IGN_WMS, IGN_PHOTO_LAYER, IGN_LICENCE } from "./lib/ign";
import { s2Satellite, s2Urls, S2_SCENES, S2_LICENCE } from "./lib/s2";
import "./lib/uk"; // defines EPSG:27700 (British National Grid, Silverstone) for proj4
import "./lib/usgs"; // defines EPSG:26917 (NAD83 / UTM 17N, Miami) for proj4

const CAMPAIGN = "ORTHO_2023_ETE"; // SPW orthophotos, summer 2023 (full foliage, close to race season)
const SERVICE = `https://geoservices.wallonie.be/arcgis/rest/services/IMAGERIE/${CAMPAIGN}/MapServer`;
const CATALOGUE = "https://geoportail.wallonie.be/catalogue/ad55c2ce-62ad-4c3c-b3cf-8fbc270a6b6e.html";
// From the catalogue: the whole campaign was flown 27 May - 25 June 2023 (not the date of the Spa
// flight itself, which the catalogue does not give); 0.25 m native resolution; licence CC BY 4.0.
const CAMPAIGN_WINDOW = "2023-05-27/2023-06-25";
const LICENCE = "CC BY 4.0";
const MAX_SIDE = 4096; // px, one texture (EM #20686)
// Circuit: `bun scripts/bake-ortho.ts [spa|nurburgring-gp|suzuka|monaco]` (Spa by default).
// Suzuka: GSI's seamless aerial photo tiles (Web Mercator, zoom 18, ~0.49 m/px there), resampled here
// onto the circuit's EPSG:6674 grid (bilinear), since GSI serves no reprojecting map export.
const CIRCUIT = process.argv[2] ?? "spa";
const OUT_IMG = `public/data/${CIRCUIT}-ortho.jpg`;
const OUT_META = `public/data/${CIRCUIT}-ortho.json`;
// Rhineland-Palatinate DOP20 (20 cm) through its WMS, in EPSG:25832.
const RLP_WMS = "https://geo4.service24.rlp.de/wms/rp_dop20.fcgi";
const RLP_META = "https://geobasis-rlp.de/data/dop20rgb/current/metadata";

const terrain = JSON.parse(await Bun.file(`public/data/${CIRCUIT}-terrain.json`).text());
const RLP = terrain.meta.sourceCrs === "EPSG:25832";
const GSI = terrain.meta.sourceCrs === "EPSG:6674";
// Monaco: IGN's BD ORTHO through the Géoplateforme WMS, directly in Lambert-93 (EPSG:2154), fetched in
// 1024 px pieces (one request per piece, cached) and joined into the one image.
const IGN = terrain.meta.sourceCrs === "EPSG:2154";
// Silverstone: Copernicus Sentinel-2 true colour (no open UK aerial survey covers it), resampled from
// UTM 30N onto the EPSG:27700 grid at its own 10 m (EM #757), bilinear.
const UK = terrain.meta.sourceCrs === "EPSG:27700";
// Marina Bay: Sentinel-2 the same way, from UTM 48N onto SVY21 (EPSG:3414), at 10 m (EM #864).
const SG = terrain.meta.sourceCrs === "EPSG:3414";
proj4.defs("EPSG:3414", "+proj=tmerc +lat_0=1.36666666666667 +lon_0=103.833333333333 +k=1 +x_0=28001.642 +y_0=38744.572 +ellps=WGS84 +units=m +no_defs");
// Miami: USDA NAIP (0.3 m) through the USDA's ImageServer, exported directly in NAD83 / UTM 17N and
// locked to one image so a rerun gets the same photo (EM #921).
const US = terrain.meta.sourceCrs === "EPSG:26917";
const NAIP_SERVICE = "https://apps.geo.fpac.usda.gov/geo-imagery/rest/services/naip/conus_naip/ImageServer";
const NAIP: Record<string, { objectId: number; name: string; date: string }> = {
  miami: { objectId: 23126, name: "m_2508007_nw_17_030_20251117", date: "2025-11-17" },
};
const S2 = UK || SG ? S2_SCENES[CIRCUIT] : null;
if ((UK || SG) && !S2) throw new Error(`no Sentinel-2 scene listed for ${CIRCUIT} in scripts/lib/s2.ts`);
const o = terrain.meta.localOrigin;
const p: number[] = terrain.positions;
let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
for (let i = 0; i < p.length; i += 3) {
  minX = Math.min(minX, p[i]); maxX = Math.max(maxX, p[i]);
  minZ = Math.min(minZ, p[i + 2]); maxZ = Math.max(maxZ, p[i + 2]);
}
// Square pixels: the longer side gets MAX_SIDE.
const pixel = S2 ? 10 : Math.max(maxX - minX, maxZ - minZ) / MAX_SIDE;
const width = Math.round((maxX - minX) / pixel), height = Math.round((maxZ - minZ) / pixel);
// Local Z points south: northing = origin.northing - z. The image's top row is the north edge (min Z).
const bbox = [o.easting + minX, o.northing - maxZ, o.easting + maxX, o.northing - minZ];
const url = RLP
  ? `${RLP_WMS}?SERVICE=WMS&VERSION=1.3.0&REQUEST=GetMap&LAYERS=rp_dop20&STYLES=&CRS=EPSG:25832&BBOX=${bbox.join(",")}&WIDTH=${width}&HEIGHT=${height}&FORMAT=image/jpeg`
  : `${SERVICE}/export?bbox=${bbox.join(",")}&bboxSR=3812&imageSR=3812&size=${width},${height}&format=jpg&f=image`;
console.log(`exporting ${width}x${height} px at ${pixel.toFixed(3)} m/px`);
mkdirSync("public/data", { recursive: true });
const GSI_Z = 18;
let gsiRange = "";
let ukSat: Awaited<ReturnType<typeof s2Satellite>> | null = null;
if (S2) {
  ukSat = await s2Satellite(S2, terrain.meta.sourceCrs, bbox[0], bbox[1], bbox[2], bbox[3]);
  const rgba = new Uint8Array(width * height * 4);
  for (let r = 0; r < height; r++) for (let c = 0; c < width; c++) {
    const e = bbox[0] + (c + 0.5) * pixel, n = bbox[3] - (r + 0.5) * pixel;
    for (let ch = 0; ch < 3; ch++) rgba[(r * width + c) * 4 + ch] = Math.round(ukSat.sample(e, n, ch));
    rgba[(r * width + c) * 4 + 3] = 255;
  }
  await Bun.write(OUT_IMG, jpeg.encode({ data: rgba, width, height }, 92).data);
} else if (US) {
  const n = NAIP[CIRCUIT];
  if (!n) throw new Error(`no NAIP image listed for ${CIRCUIT} in scripts/bake-ortho.ts`);
  const rule = JSON.stringify({ mosaicMethod: "esriMosaicLockRaster", lockRasterIds: [n.objectId] });
  const u = `${NAIP_SERVICE}/exportImage?bbox=${bbox.join(",")}&bboxSR=26917&imageSR=26917&size=${width},${height}&format=jpg&compressionQuality=85&bandIds=0,1,2&mosaicRule=${encodeURIComponent(rule)}&interpolation=RSP_BilinearInterpolation&f=image`;
  const res = await fetch(u, { headers: { "User-Agent": "dryve-bake/0.1" } });
  if (!res.ok || !res.headers.get("content-type")?.includes("image")) throw new Error(`NAIP export failed: ${res.status} ${await res.text()}`);
  await Bun.write(OUT_IMG, await res.arrayBuffer());
} else if (IGN) {
  const P = 1024, rgba = new Uint8Array(width * height * 4);
  let pieces = 0;
  for (let r0 = 0; r0 < height; r0 += P) for (let c0 = 0; c0 < width; c0 += P) {
    const w = Math.min(P, width - c0), h = Math.min(P, height - r0);
    // Piece bbox: columns c0.. (east from bbox[0]), rows r0.. (south from bbox[3]).
    const e0 = +(bbox[0] + c0 * pixel).toFixed(3), e1 = +(bbox[0] + (c0 + w) * pixel).toFixed(3);
    const n1 = +(bbox[3] - r0 * pixel).toFixed(3), n0 = +(bbox[3] - (r0 + h) * pixel).toFixed(3);
    const path = await ignGetMap(IGN_PHOTO_LAYER, "image/jpeg", "jpg", e0, n0, e1, n1, w, h);
    const img = jpeg.decode(await Bun.file(path).arrayBuffer(), { useTArray: true });
    for (let r = 0; r < h; r++) rgba.set(img.data.subarray(r * w * 4, (r + 1) * w * 4), ((r0 + r) * width + c0) * 4);
    pieces++;
  }
  console.log(`bd ortho: ${pieces} pieces of up to ${P} px`);
  await Bun.write(OUT_IMG, jpeg.encode({ data: rgba, width, height }, 85).data);
} else if (GSI) {
  const crs = terrain.meta.sourceCrs;
  const t = await gsiTiles(GSI_PHOTO_URL, "jpg", crs, bbox[0], bbox[1], bbox[2], bbox[3], GSI_Z);
  gsiRange = `zoom ${GSI_Z} tiles x ${t.x0}-${t.x1}, y ${t.y0}-${t.y1} (${(t.x1 - t.x0 + 1) * (t.y1 - t.y0 + 1)} tiles)`;
  console.log(`seamlessphoto: ${gsiRange}`);
  const tiles = new Map<string, Uint8Array | null>();
  const tile = (x: number, y: number) => {
    const k = `${x}_${y}`;
    if (!tiles.has(k)) {
      const f = Bun.file(`${t.dir}/${k}.jpg`);
      tiles.set(k, f.size ? jpeg.decode(new Uint8Array(require("node:fs").readFileSync(`${t.dir}/${k}.jpg`)), { useTArray: true, formatAsRGBA: true }).data : null);
    }
    return tiles.get(k)!;
  };
  // Colour of Web Mercator pixel (px, py) in zoom-18 pixel units (tile * 256 + pixel).
  const at = (px: number, py: number, ch: number) => {
    const d = tile(Math.floor(px / 256), Math.floor(py / 256));
    return d ? d[((py % 256) * 256 + (px % 256)) * 4 + ch] : 0;
  };
  const rgba = new Uint8Array(width * height * 4);
  // Mercator position of each output pixel centre: exact projection on a 16 px lattice, bilinear inside.
  const S = 16, LW = Math.ceil(width / S) + 1, LH = Math.ceil(height / S) + 1;
  const lat = new Float64Array(LW * LH * 2);
  for (let j = 0; j < LH; j++) for (let i = 0; i < LW; i++) {
    const e = bbox[0] + i * S * pixel, n = bbox[3] - j * S * pixel;
    const [lo, la] = proj4(crs, "EPSG:4326", [e, n]) as [number, number];
    const [mx, my] = tileXY(lo, la, GSI_Z);
    lat[(j * LW + i) * 2] = mx * 256; lat[(j * LW + i) * 2 + 1] = my * 256;
  }
  for (let r = 0; r < height; r++) for (let c = 0; c < width; c++) {
    const fx = (c + 0.5) / S, fy = (r + 0.5) / S, i = Math.floor(fx), j = Math.floor(fy), u = fx - i, v = fy - j;
    const L = (ii: number, jj: number, k: number) => lat[(jj * LW + ii) * 2 + k];
    const m = (k: number) => (L(i, j, k) * (1 - u) + L(i + 1, j, k) * u) * (1 - v) + (L(i, j + 1, k) * (1 - u) + L(i + 1, j + 1, k) * u) * v;
    const gx = m(0) - 0.5, gy = m(1) - 0.5, x0 = Math.floor(gx), y0 = Math.floor(gy), a = gx - x0, b = gy - y0;
    for (let ch = 0; ch < 3; ch++)
      rgba[(r * width + c) * 4 + ch] = Math.round((at(x0, y0, ch) * (1 - a) + at(x0 + 1, y0, ch) * a) * (1 - b) + (at(x0, y0 + 1, ch) * (1 - a) + at(x0 + 1, y0 + 1, ch) * a) * b);
    rgba[(r * width + c) * 4 + 3] = 255;
  }
  await Bun.write(OUT_IMG, jpeg.encode({ data: rgba, width, height }, 85).data);
} else {
  const res = await fetch(url, { headers: { "User-Agent": "spa-kinesthetic-map-bake/1.0" } });
  if (!res.ok || !res.headers.get("content-type")?.includes("image")) throw new Error(`export failed: ${res.status} ${await res.text()}`);
  await Bun.write(OUT_IMG, await res.arrayBuffer());
}

// RLP: the dates of the DOP20 2 km tiles under the image, from each tile's own metadata.
const rlpTiles: { name: string; created: string | null; edition: string | null }[] = [];
if (RLP) {
  const list = await (await fetch("https://geobasis-rlp.de/data/dop20rgb/current/jp2/", { headers: { "User-Agent": "spa-kinesthetic-map-bake/1.0" } })).text();
  for (let e = Math.floor(bbox[0] / 2000) * 2; e <= Math.floor(bbox[2] / 1000); e += 2)
    for (let n = Math.floor(bbox[1] / 2000) * 2; n <= Math.floor(bbox[3] / 1000); n += 2) {
      const name = list.match(new RegExp(`dop20rgb_32_${e}_${n}_2_rp_\\d{4}`))?.[0];
      if (!name) continue;
      const xml = await (await fetch(`${RLP_META}/${name}_meta.xml`, { headers: { "User-Agent": "spa-kinesthetic-map-bake/1.0" } })).text();
      const created = xml.match(/<gco:Date>([^<]+)<\/gco:Date>\s*<\/gmd:date>\s*<gmd:dateType>\s*<gmd:CI_DateTypeCode[^>]*codeListValue="creation"/)?.[1] ?? null;
      rlpTiles.push({ name, created, edition: xml.match(/<gmd:editionDate>\s*<gco:Date>([^<]+)/)?.[1] ?? null });
    }
}
const source = S2
  ? {
      name: `Copernicus Sentinel-2 L2A true colour (TCI), scene ${S2.id}`,
      service: s2Urls(S2).tci,
      catalogue: s2Urls(S2).catalogue,
      campaignAcquisition: S2.date,
      nativeResolutionM: 10,
      licence: S2_LICENCE,
      attribution: s2Urls(S2).attribution,
      cloudCheck: { sclCells: ukSat!.sclCells, cloudOrShadowCells: ukSat!.cloudShadowCells, sclClasses: ukSat!.sclClasses },
      crs: terrain.meta.sourceCrs,
      ...(UK ? { bbox27700: bbox.map((v) => +v.toFixed(2)) } : { bbox: bbox.map((v) => +v.toFixed(2)) }),
    }
  : US
  ? {
      name: `USDA NAIP (National Agriculture Imagery Program), image ${NAIP[CIRCUIT].name}`,
      service: `${NAIP_SERVICE} (exportImage, locked to raster ${NAIP[CIRCUIT].objectId}, bands 1-3)`,
      catalogue: "https://naip-usdaonline.hub.arcgis.com/",
      campaignAcquisition: NAIP[CIRCUIT].date,
      nativeResolutionM: 0.3,
      licence: "Public domain (USDA Farm Production and Conservation Business Center)",
      attribution: `Aerial photo: USDA NAIP ${NAIP[CIRCUIT].date.slice(0, 4)}, resampled to ${pixel.toFixed(2)} m`,
      crs: "EPSG:26917",
      bbox26917: bbox.map((v) => +v.toFixed(2)),
    }
  : IGN
  ? {
      name: "IGN BD ORTHO (Géoplateforme WMS layer ORTHOIMAGERY.ORTHOPHOTOS)",
      service: IGN_WMS,
      catalogue: "https://geoservices.ign.fr/bdortho",
      campaignAcquisition: "not given by the WMS (IGN's current BD ORTHO mosaic)",
      nativeResolutionM: 0.2,
      licence: IGN_LICENCE,
      attribution: `Aerial photo © IGN BD ORTHO, Licence Ouverte 2.0, resampled to ${pixel.toFixed(2)} m`,
      crs: "EPSG:2154",
      bbox2154: bbox.map((v) => +v.toFixed(2)),
    }
  : GSI
  ? {
      name: "GSI seamless aerial photos (シームレス空中写真, seamlessphoto)",
      service: GSI_PHOTO_URL,
      catalogue: "https://maps.gsi.go.jp/development/ichiran.html#seamlessphoto",
      tiles: gsiRange,
      campaignAcquisition: "not given per tile (GSI seamless mosaic of recent aerial photos)",
      nativeResolutionM: 0.49,
      licence: GSI_LICENCE,
      attribution: `Aerial photos: 国土地理院 (GSI Japan) seamless photo, reprojected and resampled to ${pixel.toFixed(2)} m`,
      crs: "EPSG:6674",
      bbox6674: bbox.map((v) => +v.toFixed(2)),
    }
  : RLP
  ? {
      name: "LVermGeo RLP Digitale Orthophotos DOP20 (WMS rp_dop20)",
      service: RLP_WMS,
      catalogue: "https://www.geoportal.rlp.de/mapbender/php/mod_showMetadata.php?id=3398&languageCode=de&layout=tabs&resource=wms",
      tiles: rlpTiles,
      campaignAcquisition: `editions ${[...new Set(rlpTiles.map((t) => t.edition))].join(", ")}; product created ${[...new Set(rlpTiles.map((t) => t.created))].join(", ")} (tile metadata gives no flight date)`,
      nativeResolutionM: 0.2,
      licence: "dl-de/by-2-0",
      attribution: `Orthophotos ©GeoBasis-DE / LVermGeoRP ${new Date().getFullYear()}, dl-de/by-2-0, www.lvermgeo.rlp.de [Daten bearbeitet], resampled to ${pixel.toFixed(2)} m`,
      crs: "EPSG:25832",
      bbox25832: bbox.map((v) => +v.toFixed(2)),
    }
  : null;
await Bun.write(
  OUT_META,
  JSON.stringify(
    {
      image: `/data/${CIRCUIT}-ortho.jpg`,
      width,
      height,
      metresPerPixel: +pixel.toFixed(4),
      source: source ?? {
        name: `SPW Orthophotos 2023 - Été (${CAMPAIGN})`,
        service: SERVICE,
        catalogue: CATALOGUE,
        campaignAcquisition: CAMPAIGN_WINDOW, // whole-campaign window, not the exact Spa flight date
        nativeResolutionM: 0.25,
        licence: LICENCE,
        attribution: "Orthophotos 2023 Été © SPW — Service public de Wallonie (CC BY 4.0), resampled to 0.65 m",
        crs: "EPSG:3812",
        bbox3812: bbox.map((v) => +v.toFixed(2)),
      },
      localOrigin: o,
      // Local bounds covered by the image, and how a vertex maps to texture coordinates (three.js,
      // flipY on: v = 1 is the image's top row = north = min Z).
      bounds: { minX, maxX, minZ, maxZ },
      uv: "u = (x - minX) / (maxX - minX); v = 1 - (z - minZ) / (maxZ - minZ)",
    },
    null,
    2,
  ),
);
console.log(`wrote ${OUT_IMG} and ${OUT_META}`);
