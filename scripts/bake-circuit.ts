// Circuit teaching data for circuits without hand-surveyed corner tables (Spa's is hand-made in
// public/data/spa-circuit.json). Run after the road bake:
//   bun scripts/bake-circuit.ts nurburgring-gp   -> public/data/nurburgring-gp-circuit.json
//
// Stations are metres along the baked lap centerline. Corners are found from curvature (heading change
// over +-16 m), numbered in race order from the control line, and named after the OSM way they sit on
// where OSM names one, unless the circuit config lists a published track guide's numbers and names. The control (start/finish) line is
// the first point of the independent bacinger/f1-circuits centerline, which starts on the line;
// sectors split the lap into approximate thirds (official sector points not sourced).
import proj4 from "proj4";
import { photoWallOffsets } from "./lib/runoff";
import "./lib/uk"; // defines EPSG:27700 (British National Grid, Silverstone) for proj4, the same as the road bake

const ID = process.argv[2] ?? "nurburgring-gp";
// `guide`: published track-guide turn numbers and names, one per detected corner in race order (a
// detected corner can span two official turns, e.g. "8-9"). Checked against the OSM-named corners
// (Ford-Kurve, Michael-Schumacher-S, the chicane) so the detected order lines up with the guide's.
type Guide = { source: string; turns: [string, string][]; numbering?: string };
// `stations`: official turn numbers with their entry and exit stations on this lap's centerline, used
// in place of curvature detection where the two don't line up one-to-one (Marina Bay: some official
// turns are gentle bends under the threshold, and some detections are two halves of one turn). Names
// still come from the OSM way the turn sits on, where it has one.
type Stations = { source: string; turns: [number, number, number][] }; // [official number, in m, out m]
// Barriers along the road edges (src/barriers.ts): offset of the inner face outside the road edge, height
// above it, and stretches where one side stands further out (full offset from+taper to to-taper).
type Barriers = { offset: number; height: number; widen?: { side: "left" | "right"; from: number; to: number; offset: number; taper: number }[]; gaps?: { side: "left" | "right"; from: number; to: number; note: string }[]; gapsSource?: string; fromPhoto?: { pitLaneWay: number; pitHalfWidth: number; source: string } };
const CFG: Record<string, { name: string; short: string; bacinger: string; osm: string; roadWidth: number; trackLimit: number; guide?: Guide; simTrackingMargin?: number; startFinish?: { lonLat: [number, number]; source: string }; startAt?: { lonLat: [number, number]; source: string }; startAhead?: { m: number; source: string }; sectionNames?: boolean; skipNames?: string[]; stations?: Stations; sectors?: { lengths: [number, number, number]; source: string; after?: [[number, number], [number, number]]; afterSource?: string }; barriers?: Barriers; pavedShoulders?: boolean }> = {
  "nurburgring-gp": {
    name: "Nürburgring Grand Prix circuit",
    short: "Nürburgring GP",
    bacinger: "de-1927",
    osm: "osm-nurburgring-gp-rel.json",
    roadWidth: 12,
    trackLimit: 7.2,
    // Simulation planner margin: with Castrol-S's ground cleared from the road (PO #461, EM #463), the
    // level-5 line left the track after Bit-Kurve at the default 0.95; 0.945 laps clean (EM #471).
    simTrackingMargin: 0.945,
    // Coach Dave Academy, "Nürburgring Grand Prix Circuit track guide" (15 turns); Veedol- and
    // Dunlop- names as on German Wikipedia's Nürburgring article (sponsor names change: OSM has
    // Goodyear-Kehre and NGK-Schikane). Official T12, a fast left kink, isn't a detected corner.
    guide: {
      source: "Coach Dave Academy Nürburgring GP track guide; German Wikipedia (Nürburgring)",
      turns: [
        ["1", "Castrol-S"], ["2", "Mercedes-Arena"], ["3", "Mercedes-Arena"], ["4", "Mercedes-Arena"],
        ["5", "Valvoline-Kurve"], ["6", "Ford-Kurve"], ["7", "Dunlop-Kehre"], ["8", "Michael-Schumacher-S"],
        ["10", "Kumho-Kurve"], ["11", "Bit-Kurve"], ["13", "Veedol-Schikane"], ["14", "Veedol-Schikane"], ["15", "Coca-Cola-Kurve"],
      ],
    },
  },
  suzuka: {
    name: "Suzuka International Racing Course",
    short: "Suzuka",
    bacinger: "jp-1962",
    osm: "osm-suzuka-rel.json",
    roadWidth: 12,
    trackLimit: 7.2,
    // Simulation autopilot plans corners at 72% of the lateral envelope here (the car's default is
    // 95%, src/carconfig.ts): above that its driver oscillates out of the track through Suzuka's quick
    // direction changes (T2, Dunlop, 200R) with all four wheels on the road. At 0.72 levels 1-5 each
    // drove five consecutive valid laps, standing and flying, still faster level by level (EM #337, #338).
    simTrackingMargin: 0.72,
    // The classic corner names, as on Suzuka Circuit's course guide (suzukacircuit.jp/eng/course_s/).
    // Several now carry sponsor names in OSM (NIPPO Corner = Dunlop, NISSIN Brake Hairpin, Hitachi
    // Astemo Chicane = Casio Triangle), kept as osmName. The fast left kink under the bridge after
    // Degner and the flat-out West straight curves aren't detected corners.
    guide: {
      source: "Suzuka Circuit course guide (classic names)",
      numbering: "numbered 1-17 in race order from the control line, not the FIA turn numbering",
      turns: [
        ["1", "First Curve"], ["2", "Second Curve"], ["3", "S Curves"], ["4", "S Curves"], ["5", "S Curves"],
        ["6", "Reverse Bank"], ["7", "Dunlop Curve"], ["8", "Degner 1"], ["9", "Degner 2"], ["10", "Hairpin"],
        ["11", "200R"], ["12", "Spoon Curve"], ["13", "Spoon Curve"], ["14", "130R"], ["15", "Casio Triangle"],
        ["16", "Casio Triangle"], ["17", "Final Curve"],
      ],
    },
  },
  monaco: {
    name: "Circuit de Monaco",
    short: "Monaco",
    bacinger: "mc-1929",
    osm: "osm-monaco-rel.json",
    roadWidth: 10,
    trackLimit: 6.2, // half the 10 m road plus 1.2 m, as at the other circuits
    // Simulation autopilot plans corners at 80% of the lateral envelope here (the car's default is
    // 95%): at 90% level 5 runs wide out of Massenet. At 85% and 80% levels 1-5 each drove five
    // consecutive valid laps, standing and flying; 80% keeps a step of headroom, as at Suzuka.
    simTrackingMargin: 0.8,
    // Solid barriers both sides of the whole lap (PO #399, EM #402, #403): inner face 1.4 m outside the
    // road edge (clear of the 1.2 m kerbs), 1 m high. At the inside of the Grand Hotel Hairpin (left) the
    // Simulation level-5 line's tyres reach about 0.36 m past 1.4 m, so the wall stands 2.0 m out at
    // the apex, easing back to 1.4 m over stations 1,316-1,350.
    barriers: { offset: 1.4, height: 1.0, widen: [{ side: "left", from: 1316, to: 1350, offset: 2.0, taper: 6 }] },
    // Street circuit: beyond the white line up to the barrier is still road, not grass (PO #428).
    pavedShoulders: true,
    // The bacinger trace here starts near Casino, not on the line: use the relation's start-finish node.
    startFinish: { lonLat: [7.4212652, 43.7350269], source: "OSM relation 148194's start-finish node 4937755860" },
    // The classic corner names, matched to the detected corners by direction and angle in race order:
    // Sainte Dévote (right), Beau Rivage kink, Massenet (the long left, entered with a right flick off
    // Avenue Princesse Alice), Casino (right), Mirabeau Haute (right), the Grand Hotel Hairpin (a 200
    // degree left, with the left kink before it), Mirabeau Bas and Portier (rights), the Nouvelle
    // Chicane after the tunnel, Tabac (left), the two Swimming Pool chicanes, La Rascasse (right, after
    // a left kink) and Anthony Noghès (right, with the left kink onto the start straight). The tunnel's
    // long right curve isn't a detected corner.
    guide: {
      source: "classic Circuit de Monaco corner names",
      numbering: "numbered 1-20 in race order from the control line, not the FIA turn numbering",
      turns: [
        ["1", "Sainte Dévote"], ["2", "Beau Rivage"], ["3", "Massenet"], ["4", "Massenet"], ["5", "Casino"],
        ["6", "Mirabeau Haute"], ["7", "Grand Hotel Hairpin"], ["8", "Grand Hotel Hairpin"], ["9", "Mirabeau Bas"],
        ["10", "Portier"], ["11", "Nouvelle Chicane"], ["12", "Nouvelle Chicane"], ["13", "Tabac"],
        ["14", "Swimming Pool"], ["15", "Swimming Pool"], ["16", "Swimming Pool"], ["17", "La Rascasse"],
        ["18", "La Rascasse"], ["19", "Anthony Noghès"], ["20", "Anthony Noghès"],
      ],
    },
  },  silverstone: {
    name: "Silverstone Circuit (Grand Prix)",
    short: "Silverstone",
    bacinger: "gb-1948",
    osm: "osm-silverstone-rel.json",
    roadWidth: 12,
    trackLimit: 7.2, // half the 12 m road plus 1.2 m, as at the other circuits
    // The bacinger trace starts on the old National Pit Straight: the control line is on the Hamilton
    // Straight just after Club, as on the FIA circuit map (EM #519).
    startFinish: { lonLat: [-1.0234867, 52.0682609], source: "OSM node 13036050131 (raceway=finish) on the Hamilton Straight, the control line on the FIA 2026 British GP circuit map" },
    // The start line is further along the Hamilton Straight than the control line, as on the FIA map.
    startAt: { lonLat: [-1.0221521, 52.0693366], source: "OSM node 13036050130 (raceway=start/finish), the start line on the FIA 2026 British GP circuit map" },
    // FIA 2026 British GP circuit map, circuit data: sector 1 1.823 km, sector 2 2.464 km, sector 3
    // 1.604 km (5.891 km). Its cross-references agree: the first split falls 110 m before T6 (Brooklands)
    // and the second 50 m after T14 (Chapel's exit) on this centerline, within a few metres.
    sectors: { lengths: [1823, 2464, 1604], source: "FIA 2026 British Grand Prix circuit map (sector lengths)" },
    // FIA turn numbers in race order, with the names Formula 1 gives them (Wikipedia, Silverstone
    // Circuit, after formula1.com "What's in a name?"); each detected corner's direction matches the
    // named one. Farm (T2), Woodcote (T8), Maggotts' first left (T10) and Chapel (T14) are fast kinks
    // below the corner threshold, so they aren't detected.
    guide: {
      source: "FIA 2026 British Grand Prix circuit map (numbers); Formula 1 corner names",
      numbering: "numbered with the FIA turn numbers",
      turns: [
        ["1", "Abbey"], ["3", "Village"], ["4", "The Loop"], ["5", "Aintree"], ["6", "Brooklands"], ["7", "Luffield"],
        ["9", "Copse"], ["11", "Maggotts"], ["12", "Becketts"], ["13", "Becketts"], ["15", "Stowe"], ["16", "Vale"],
        ["17", "Club"], ["18", "Club"],
      ],
    },
  },
  // The Nordschleife on its own (PO #789, EM #790, #792): timed from T13 back to T13. OSM names every
  // section of the route (Hatzenbach, Flugplatz, Fuchsröhre, Karussell, Pflanzgarten...), so corners
  // take the name of the section they sit on; numbered in race order from the control line.
  nordschleife: {
    name: "Nürburgring Nordschleife",
    short: "Nordschleife",
    bacinger: "",
    osm: "osm-nordschleife-rel.json",
    roadWidth: 9,
    trackLimit: 5.7, // half the 9 m road plus 1.2 m, as at the other circuits
    startFinish: { lonLat: [6.951275, 50.337751], source: "start of the OSM way named T13 (node 506284053), where the Nordschleife lap is timed (EM #790)" },
    sectionNames: true,
    // Simulation's planner uses 72% of the car's lateral grip, as at Suzuka: at 0.8 and above the
    // level-5 driver runs wide on the way into tightening corners (Sabine-Schmitz-Kurve, Aremberg,
    // Brünnchen) on this narrow road; 0.75 and below finish a clean lap.
    simTrackingMargin: 0.72,
  },
  // Marina Bay (PO #852, EM #854). OSM relation 421263 tags a Finish Line and a Start Line node on the
  // pit straight (way 686335807, in race direction): the control line is the finish, and the start line
  // a few metres on, as at Silverstone.
  "marina-bay": {
    name: "Marina Bay Street Circuit",
    short: "Marina Bay",
    bacinger: "sg-2008",
    osm: "osm-marina-bay-rel.json",
    roadWidth: 12,
    trackLimit: 7.2, // half the 12 m road plus 1.2 m, as at the other circuits
    startFinish: { lonLat: [103.8643543, 1.290463], source: "OSM node 13826310653 \"Finish Line\" on the pit straight (relation 421263's finish member)" },
    skipNames: ["Marina Bay Street Circuit"],
    // FIA 2026 Singapore GP Doc 7, page 2 (circuit map): 19 numbered corners and sector lengths 1.639 /
    // 1.782 / 1.506 km (4.927 km). Its cross-references agree with this centerline: the sector 1 line
    // falls 159 m before T7 (FIA: intermediate 1, 150 m before T7) and the sector 2 line 167 m before
    // T14 (FIA: intermediate 2, 140 m before T14).
    sectors: { lengths: [1639, 1782, 1506], source: "FIA 2026 Singapore Grand Prix Doc 7, circuit map (sector lengths)" },
    // Entry and exit where curvature (heading change over +-16 m) passes about 3 mrad/m, matched to the
    // map's numbering (EM #863): T2 and T12 are each two detected halves, T4, T6 and T15 are gentle bends
    // under the detection threshold, T9 includes its short lead-in, and the kink at 3,316-3,330 m
    // before the T13 hairpin has no number.
    stations: {
      source: "FIA 2026 Singapore Grand Prix Doc 7, circuit map (corner numbers)",
      turns: [
        [1, 754, 794], [2, 806, 874], [3, 882, 978], [4, 1018, 1082], [5, 1286, 1386], [6, 1746, 1814],
        [7, 2134, 2166], [8, 2344, 2380], [9, 2502, 2602], [10, 2990, 3022], [11, 3120, 3152], [12, 3158, 3216],
        [13, 3376, 3416], [14, 3920, 3956], [15, 4150, 4246], [16, 4660, 4708], [17, 4718, 4780], [18, 112, 146],
        [19, 212, 246],
      ],
    },
    // Street walls both sides (EM #870), placed as at Monaco: inner face 1.4 m outside the road edge,
    // 1 m high (an assumption; 10 m satellite pixels can't place individual walls). Openings from FIA
    // Doc 7: the pit lane (page 3) leaves on the left before T18 and rejoins on the left between T2 and
    // T3, where OSM's pit lane way 100484287 crosses the wall line; the six drive-in refuges of the
    // emergency exits map (page 4) stand on the outside of T5, T7, T8, T9, T14 and T16, each opened for
    // 20 m from the corner's entry (the opening's length is an assumption).
    barriers: {
      offset: 1.4,
      height: 1.0,
      gaps: [
        { side: "left", from: 4896, to: 130, note: "pit entry" },
        { side: "left", from: 800, to: 866, note: "pit exit" },
        { side: "left", from: 1286, to: 1306, note: "T5 refuge" },
        { side: "right", from: 2134, to: 2154, note: "T7 refuge" },
        { side: "left", from: 2344, to: 2364, note: "T8 refuge" },
        { side: "right", from: 2502, to: 2522, note: "T9 refuge" },
        { side: "left", from: 3920, to: 3940, note: "T14 refuge" },
        { side: "left", from: 4660, to: 4680, note: "T16 refuge" },
      ],
    },
    startAt: { lonLat: [103.8642117, 1.2916929], source: "OSM node 4281759834 \"Start Line\" on the pit straight (relation 421263's start member)" },
  },
  // Miami International Autodrome (PO #917, EM #919-#923).
  miami: {
    name: "Miami International Autodrome",
    short: "Miami",
    bacinger: "us-2022",
    osm: "osm-miami-ways.json",
    roadWidth: 12,
    trackLimit: 7.2, // half the 12 m road plus 1.2 m, as at the other circuits
    startFinish: { lonLat: [-80.2386843, 25.9598124], source: "the control stripe on the USDA NAIP photo (17 Nov 2025) at E576218 N2871455, NAD83 / UTM 17N (EM #922)" },
    // The start-finish straight's raceway way is named after the whole circuit; the pit lane is untagged
    // as raceway=pitlane. Neither names a corner.
    skipNames: ["Miami International Autodrome", "Pit Lane"],
    // Simulation's planner uses 80% of the car's lateral grip, as at the Nürburgring GP: at the default
    // the level-5 driver runs wide at the T8 apex on the 12 m road; 0.85 and below finish a clean lap.
    simTrackingMargin: 0.8,
    startAhead: { m: 158, source: "FIA 2026 Miami GP competition visa, p. 4 (start line 158 m after the control line)" },
    // FIA 2026 Miami circuit map (Doc 2, 30 Apr 2026): sectors 1.866 / 1.730 / 1.816 km (5.412 km), and
    // the intermediates 110 m after T8 and 70 m after T16. The two disagree on this centerline (the
    // lengths put the sector 2 line on the T16 apex, EM #923), so the lines are placed at the mapped
    // intermediates, measured from each corner's apex (its point of greatest curvature).
    sectors: {
      lengths: [1866, 1730, 1816],
      source: "FIA 2026 Miami circuit map (Doc 2)",
      after: [[8, 110], [16, 70]],
      afterSource: "FIA 2026 Miami circuit map (Doc 2): intermediate 1, 110 m after T8; intermediate 2, 70 m after T16",
    },
    // Entry and exit where curvature (heading change over +-16 m) passes about 3 mrad/m, matched to the
    // map's numbering in race order and by its scale (T8 to T11 is about 900 px for 1,436 m here, so T9
    // falls about 540 m after T8 and T10 about 820 m; DRS-A1 at 310 m after T8 checks the scale): T7 and
    // T8 are the two halves of one hairpin, T9, T10 and T19 are gentle bends under the detection
    // threshold, and the kinks at 996-1,056 m and 1,152-1,212 m between T8 and T9 have no number.
    stations: {
      source: "FIA 2026 Miami circuit map (Doc 2, corner numbers)",
      turns: [
        [1, 5056, 5112], [2, 5164, 5212], [3, 5226, 5316], [4, 392, 482], [5, 526, 624], [6, 670, 752],
        [7, 804, 864], [8, 870, 972], [9, 1440, 1506], [10, 1752, 1878], [11, 2384, 2436], [12, 2472, 2594],
        [13, 2636, 2688], [14, 2722, 2752], [15, 2754, 2784], [16, 2840, 2884], [17, 4158, 4222], [18, 4300, 4376],
        [19, 4446, 4614],
      ],
    },
    // Walls both sides (S13.3). Where the NAIP photo shows the blue painted run-off, the wall stands at its
    // outer edge (scripts/lib/runoff.ts); elsewhere 1.4 m outside the road edge, as at Monaco and Singapore
    // (assumed: the November photo shows the car parks without the race's temporary walls). 1 m high.
    // Openings: the pit lane (FIA Doc 5: on the right) where OSM's Pit Lane way 1017340352, 3.5 m either
    // side of its line (assumed), crosses the 1.4 m wall line: entry 4,358-4,398 m, exit 5,138-5,182 m.
    barriers: {
      offset: 1.4,
      height: 1.0,
      fromPhoto: { pitLaneWay: 1017340352, pitHalfWidth: 3.5, source: "USDA NAIP 17 Nov 2025 (public/data/miami-ortho.jpg)" },
      gaps: [
        { side: "right", from: 4358, to: 4398, note: "pit entry" },
        { side: "right", from: 5138, to: 5182, note: "pit exit" },
      ],
      gapsSource: "the FIA 2026 Miami pit lane drawing (Doc 5, pit lane on the right) and OSM's Pit Lane way 1017340352",
    },
  },
};
const cfg = CFG[ID];
if (!cfg) throw new Error(`unknown circuit ${ID}`);
proj4.defs("EPSG:25832", "+proj=utm +zone=32 +ellps=GRS80 +towgs84=0,0,0,0,0,0,0 +units=m +no_defs");
proj4.defs("EPSG:2154", "+proj=lcc +lat_0=46.5 +lon_0=3 +lat_1=49 +lat_2=44 +x_0=700000 +y_0=6600000 +ellps=GRS80 +towgs84=0,0,0,0,0,0,0 +units=m +no_defs");
proj4.defs("EPSG:3414", "+proj=tmerc +lat_0=1.36666666666667 +lon_0=103.833333333333 +k=1 +x_0=28001.642 +y_0=38744.572 +ellps=WGS84 +units=m +no_defs");
proj4.defs("EPSG:26917", "+proj=utm +zone=17 +datum=NAD83 +units=m +no_defs");
proj4.defs("EPSG:6674", "+proj=tmerc +lat_0=36 +lon_0=136 +k=0.9999 +x_0=0 +y_0=0 +ellps=GRS80 +towgs84=0,0,0,0,0,0,0 +units=m +no_defs");

const lap = JSON.parse(await Bun.file(`public/data/${ID}-lap.json`).text());
const o = lap.meta.localOrigin, pts: number[] = lap.centerline.points, dist: number[] = lap.centerline.distance, N = dist.length;
const L: number = lap.centerline.length;
const crs: string = lap.meta.sourceCrs;
const local = (lon: number, lat: number) => {
  const [e, n] = proj4("EPSG:4326", crs, [lon, lat]) as [number, number];
  return [e - o.easting, -(n - o.northing)];
};
const nearest = (x: number, z: number) => {
  let best = Infinity, k = 0;
  for (let i = 0; i < N; i++) {
    const d = Math.hypot(pts[i * 3] - x, pts[i * 3 + 2] - z);
    if (d < best) (best = d), (k = i);
  }
  return { k, d: best };
};
const wrapSt = (s: number) => ((s % L) + L) % L;

// Control line from the bacinger centerline's first point, or the circuit's own start-finish point.
const bac = cfg.bacinger ? JSON.parse(await Bun.file(`data/raw/bacinger-${cfg.bacinger}.geojson`).text()).features[0].geometry.coordinates : null;
const sfAt = cfg.startFinish?.lonLat ?? bac[0];
const sf = nearest(...(local(sfAt[0], sfAt[1]) as [number, number]));
const CONTROL = Math.round(dist[sf.k]);
// The grid forms up just after the control line, as at Spa (so a standing start begins lap 1 there);
// the real GP grid position relative to the line is not sourced.
const START_AHEAD = 100;
// Where the circuit's own start line is known (Silverstone), the grid forms up there instead.
const startK = cfg.startAt ? nearest(...(local(cfg.startAt.lonLat[0], cfg.startAt.lonLat[1]) as [number, number])) : null;
const START = startK ? Math.round(dist[startK.k]) : Math.round(wrapSt(CONTROL + (cfg.startAhead?.m ?? START_AHEAD)));
// Official sector lengths, scaled to this centerline's length, or thirds.
const SECTORS = cfg.sectors
  ? [CONTROL, Math.round(wrapSt(CONTROL + (cfg.sectors.lengths[0] * L) / cfg.sectors.lengths.reduce((a, b) => a + b))), Math.round(wrapSt(CONTROL + ((cfg.sectors.lengths[0] + cfg.sectors.lengths[1]) * L) / cfg.sectors.lengths.reduce((a, b) => a + b)))]
  : [CONTROL, Math.round(wrapSt(CONTROL + L / 3)), Math.round(wrapSt(CONTROL + (2 * L) / 3))];

// Corners from curvature.
const head = (i: number) => {
  const a = (i - 3 + N) % N, b = (i + 3) % N;
  return Math.atan2(pts[b * 3] - pts[a * 3], pts[b * 3 + 2] - pts[a * 3 + 2]);
};
const curv = Array.from({ length: N }, (_, i) => {
  const d = head((i + 4) % N) - head((i - 4 + N) % N);
  return Math.atan2(Math.sin(d), Math.cos(d)) / 16;
});
const corners: { in: number; out: number; mid: number }[] = [];
let inTurn = false, start = 0;
for (let j = 0; j < N + 50; j++) {
  const i = j % N, c = Math.abs(curv[i]);
  if (!inTurn && c > 0.012 && j < N) (inTurn = true), (start = j);
  if (inTurn && c < 0.006) {
    inTurn = false;
    if (j - start > 3) corners.push({ in: dist[start % N], out: dist[i], mid: dist[Math.floor((start + j) / 2) % N] });
  }
}

// A corner that runs across the seam (the Nordschleife's kink onto the T13 straight, where its lap
// starts) is found twice: from its real start at the end of the loop, and again from the first samples.
// Keep the one that wraps.
for (let i = corners.length - 1; i >= 0; i--)
  if (corners.some((w) => w !== corners[i] && w.out < w.in && corners[i].in < corners[i].out && corners[i].in <= w.out)) corners.splice(i, 1);

// Names from the OSM ways they sit on.
const osm = JSON.parse(await Bun.file(`data/raw/${cfg.osm}`).text());
// GP-Strecke and Anbindung ways name the whole road, not a corner; the Nordschleife's section names
// (one of them Steilstrecke) are all corner or section names, so none is skipped there.
// Pit lane ways don't name a corner either, nor any name the circuit lists in skipNames (Marina Bay's
// raceway sections are named after the whole circuit).
const named = osm.elements.filter((e: any) => e.type === "way" && e.tags?.name && e.tags.raceway !== "pitlane" && !(cfg.skipNames ?? []).includes(e.tags.name) && (cfg.sectionNames ? e.tags.name !== "Nürburgring Nordschleife" : !/anbindung|strecke/i.test(e.tags.name)));
function nameAt(st: number): string {
  const k = dist.findIndex((d) => d >= st);
  const x = pts[k * 3], z = pts[k * 3 + 2];
  for (const w of named) for (const g of w.geometry) {
    const [gx, gz] = local(g.lon, g.lat);
    if (Math.hypot(gx - x, gz - z) < 15) return w.tags.name;
  }
  return "";
}
// Race order from the control line.
corners.sort((a, b) => wrapSt(a.in - CONTROL) - wrapSt(b.in - CONTROL));
if (cfg.guide && cfg.guide.turns.length !== corners.length) throw new Error(`guide lists ${cfg.guide.turns.length} turns, detected ${corners.length}`);
const turns = cfg.stations
  ? cfg.stations.turns.map(([n, a, b]) => {
      const nm = nameAt(wrapSt(a + wrapSt(b - a) / 2));
      return { n, name: nm, osmName: nm || undefined, in: a, out: b };
    })
  : corners.map((c, i) => {
      const g = cfg.guide?.turns[i];
      return { n: g ? Number(g[0]) : i + 1, name: g ? g[1] : nameAt(c.mid), osmName: nameAt(c.mid) || undefined, in: Math.round(c.in), out: Math.round(c.out) };
    });

// Sector lines at mapped intermediates (Miami): a set distance after a corner's apex, its point of
// greatest curvature between entry and exit.
const apexOf = (n: number) => {
  const t = turns.find((u) => u.n === n);
  if (!t) throw new Error(`sector line after T${n}: no such corner`);
  let best = -1, at = t.in;
  for (let i = 0; i < N; i++) if (wrapSt(dist[i] - t.in) <= wrapSt(t.out - t.in) && Math.abs(curv[i]) > best) (best = Math.abs(curv[i])), (at = dist[i]);
  return at;
};
if (cfg.sectors?.after) cfg.sectors.after.forEach(([n, m], j) => (SECTORS[j + 1] = Math.round(wrapSt(apexOf(n) + m))));

// Barriers as written: a photo-measured circuit (Miami) also carries each section's offset per side.
let profileNote = "";
let barriers: unknown = cfg.barriers;
if (cfg.barriers?.fromPhoto) {
  const { fromPhoto, ...rest } = cfg.barriers;
  const cache = `data/raw/osm-way-${fromPhoto.pitLaneWay}.json`;
  if (!(await Bun.file(cache).exists())) {
    const r = await fetch(`https://api.openstreetmap.org/api/0.6/way/${fromPhoto.pitLaneWay}/full.json`, { headers: { "User-Agent": "dryve-bake/0.1" } });
    if (!r.ok) throw new Error(`OSM API ${r.status}`);
    await Bun.write(cache, await r.text());
  }
  const els = JSON.parse(await Bun.file(cache).text()).elements;
  const nodes = new Map(els.filter((e: any) => e.type === "node").map((e: any) => [e.id, e]));
  const way = els.find((e: any) => e.type === "way");
  const polyline = way.nodes.map((id: number) => {
    const n: any = nodes.get(id);
    const [e, nn] = proj4("EPSG:4326", lap.meta.sourceCrs, [n.lon, n.lat]) as [number, number];
    return [e - o.easting, -(nn - o.northing)] as [number, number];
  });
  const prof = await photoWallOffsets(ID, lap, cfg.roadWidth / 2, rest.offset, [{ polyline, halfWidth: fromPhoto.pitHalfWidth }]);
  barriers = { ...rest, profile: { left: prof.left, right: prof.right } };
  profileNote = `${prof.note} Photo: ${fromPhoto.source}. Side road: OSM way ${fromPhoto.pitLaneWay} (pit lane), ${fromPhoto.pitHalfWidth} m either side of its line (assumed).`;
}
const out = {
  id: ID,
  name: cfg.name,
  short: cfg.short,
  turns,
  controlLine: CONTROL,
  startLine: START,
  sectorLines: SECTORS,
  sectorsEstimated: !cfg.sectors, // thirds, not official sector points: maps and catalog say so (S10.2)
  calloutLead: 150,
  roadWidth: cfg.roadWidth,
  trackLimit: cfg.trackLimit,
  ...(cfg.simTrackingMargin ? { simTrackingMargin: cfg.simTrackingMargin } : {}),
  ...(barriers ? { barriers } : {}),
  ...(cfg.pavedShoulders ? { pavedShoulders: true } : {}),
  notes: [
    cfg.stations
      ? `Corners at fixed stations (${turns.length}), numbered from ${cfg.stations.source}; entry and exit read from this centerline's curvature (listed in scripts/bake-circuit.ts); name = the OSM way the corner sits on, where it has one.`
      : cfg.guide
      ? cfg.guide.numbering
        ? `Corners found from centerline curvature (${turns.length}); names from ${cfg.guide.source}, matched in race order and ${cfg.guide.numbering}; osmName is the OSM way name where one exists.`
        : `Corners found from centerline curvature (${turns.length}); numbers and names from ${cfg.guide.source} (not an FIA document), matched in race order; osmName is the OSM way name where one exists.`
      : `Corners found from centerline curvature (${turns.length}), numbered in race order from the control line and named after the OSM way they sit on where it has a name; not the official FIA turn numbering.`,
    `Control (start/finish) line at station ${CONTROL} m: ${cfg.startFinish ? cfg.startFinish.source : `first point of the bacinger/f1-circuits ${cfg.bacinger} centerline`} (${sf.d.toFixed(1)} m from ours). ${startK ? `Start line (grid front) at station ${START} m: ${cfg.startAt!.source} (${startK.d.toFixed(1)} m from ours).` : cfg.startAhead ? `Start line (grid front) at station ${START} m, ${cfg.startAhead.m} m after it: ${cfg.startAhead.source}.` : `Start line (grid front) assumed ${START_AHEAD} m after it, so the grid sits past the control line as at Spa.`}`,
    cfg.sectors?.after
      ? `Sector lines at the mapped intermediates (${cfg.sectors.afterSource}), measured from each corner's apex (its point of greatest curvature): stations ${SECTORS[1]} and ${SECTORS[2]} m, so sectors of ${wrapSt(SECTORS[1] - SECTORS[0])}, ${wrapSt(SECTORS[2] - SECTORS[1])} and ${wrapSt(SECTORS[0] - SECTORS[2])} m on this ${Math.round(L)} m centerline. The same map's sector lengths (${cfg.sectors.lengths.map((m) => `${m} m`).join(", ")}) would put the sector 2 line ${Math.round(wrapSt(SECTORS[2] - wrapSt(CONTROL + ((cfg.sectors.lengths[0] + cfg.sectors.lengths[1]) * L) / cfg.sectors.lengths.reduce((a, b) => a + b))))} m earlier, near the T16 apex (EM #923).`
      : cfg.sectors
      ? `Sector lines at the official sector lengths (${cfg.sectors.lengths.map((m) => `${m} m`).join(", ")}; ${cfg.sectors.source}), scaled to this centerline's ${Math.round(L)} m.`
      : "Sector lines split the lap into approximate thirds (official sector points not sourced).",
    ...(profileNote ? [profileNote] : []),
    ...(cfg.barriers ? [`Barriers: both sides of the whole lap, inner face ${cfg.barriers.offset} m outside the road edge and ${cfg.barriers.height} m high (an assumption, not surveyed barrier lines)${cfg.barriers.widen?.length ? `; set further out where the autopilot's line needs the room (${cfg.barriers.widen.map((w) => `${w.side} ${w.offset} m at ${w.from}-${w.to} m`).join(", ")})` : ""}${cfg.barriers.gaps?.length ? `; open at ${cfg.barriers.gaps.map((g) => `${g.note} (${g.side}, ${g.from}-${g.to} m)`).join(", ")}, from ${cfg.barriers.gapsSource ?? "FIA 2026 Singapore GP Doc 7 (pit lane drawing and emergency exits map; refuge openings 20 m long, assumed)"}` : ""}.`] : []),
    `Road width ${cfg.roadWidth} m and track limit ${cfg.trackLimit} m from the centerline (car centre) are assumptions, as at Spa; the real width varies.`,
  ],
};
await Bun.write(`public/data/${ID}-circuit.json`, JSON.stringify(out, null, 2));
console.log(`wrote public/data/${ID}-circuit.json: control ${CONTROL} m, ${turns.length} turns`);
for (const t of turns) console.log(` T${t.n} ${t.name || "-"} ${t.in}-${t.out}`);
