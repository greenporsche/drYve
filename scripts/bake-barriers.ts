// Real barrier lines near a circuit (F7, PO #443, EM #447): each confirmed OpenStreetMap barrier way
// (guard rail, wall, ...) baked as its own polyline in the circuit's local frame, its endpoints and gaps
// as mapped. Each way is listed by hand after checking it against the aerial photo, or LIDAR where none is open (it protects the
// Grand Prix route and stays clear of the racing surface and pit access): a distance filter alone picks
// up walls of other lanes and walls inside the baked pavement (EM #451).
//   bun scripts/bake-barriers.ts spa   -> public/data/spa-barriers.json
//
// Points are densified to at most 2 m and each sits on the baked surface under it: the ribbon where the
// ribbon covers the point, else the baked terrain; each also carries the road's height beside it. The game
// stands the wall on the ground with its top 1 m above that road (src/barriers.ts).
import proj4 from "proj4";
import { existsSync } from "node:fs";
import "./lib/uk"; // defines EPSG:27700 (British National Grid, Silverstone) for proj4

proj4.defs("EPSG:3812", "+proj=lcc +lat_0=50.797815 +lon_0=4.35921583333333 +lat_1=49.8333333333333 +lat_2=51.1666666666667 +x_0=649328 +y_0=665262 +ellps=GRS80 +towgs84=0,0,0,0,0,0,0 +units=m +no_defs");
proj4.defs("EPSG:25832", "+proj=utm +zone=32 +ellps=GRS80 +towgs84=0,0,0,0,0,0,0 +units=m +no_defs");
proj4.defs("EPSG:6674", "+proj=tmerc +lat_0=36 +lon_0=136 +k=0.9999 +x_0=0 +y_0=0 +ellps=GRS80 +towgs84=0,0,0,0,0,0,0 +units=m +no_defs");

type Way = { id: number; note: string };
const CFG: Record<string, Way[]> = {
  spa: [
    { id: 1512205236, note: "guard rail before the Raidillon access opening, its end 10.7 m from 126871638's (EM #452, #456)" },
    { id: 126871638, note: "guard rail along the left run-off at Raidillon, about 32 m from the centreline; paved access opening at its Eau Rouge end (EM #451, SPW 2023 orthophoto)" },
    // The rest of the GP lap (S7.1): OSM barrier=wall/guard_rail ways within 60 m that run alongside the
    // lap, stay over 1 m clear of the road, have no other road between them and the track and are not
    // closed rings, then checked one by one on the SPW 2023 orthophoto. Left out after that check: the
    // karting circuit's walls by the Bus Stop (175688534, 175688536).
    { id: 126837743, note: "wall 246 m, right at 32-6722 m, 20.7-62 m out" },
    { id: 817339762, note: "wall 187 m, right at 32-186 m, 21.8-31.2 m out" },
    { id: 174893637, note: "wall 169 m, right at 42-198 m, 12.1-24 m out" },
    { id: 1512462804, note: "wall 171 m, right at 42-200 m, 9.9-22.6 m out" },
    { id: 126837749, note: "wall 90 m, left at 58-148 m, 9.6-12 m out" },
    { id: 126837746, note: "wall 525 m, left at 148-622 m, 10.8-53.1 m out" },
    { id: 1512462805, note: "wall 147 m, right at 198-344 m, 11.7-12.1 m out" },
    { id: 1512462803, note: "wall 145 m, right at 200-344 m, 9.6-9.9 m out" },
    { id: 126837735, note: "wall 224 m, right at 350-676 m, 11.7-24.9 m out" },
    { id: 126837738, note: "wall 70 m, right at 502-684 m, 17.9-27 m out" },
    { id: 126871627, note: "wall 160 m, left at 622-718 m, 30.8-63.6 m out" },
    { id: 174893635, note: "wall 202 m, right at 690-894 m, 11.3-18.3 m out" },
    { id: 1134053912, note: "wall 383 m, left at 724-1096 m, 22.4-34.4 m out" },
    { id: 126871628, note: "guard_rail 209 m, left at 1096-1310 m, 16.4-24.7 m out" },
    { id: 126837747, note: "guard_rail 237 m, right at 1282-1523 m, 11-28.4 m out" },
    { id: 1134053907, note: "guard_rail 220 m, left at 1449-1681 m, 13.1-42.8 m out" },
    { id: 126837760, note: "wall 176 m, right at 1523-1695 m, 22.6-29.3 m out" },
    { id: 126871619, note: "wall 1130 m, left at 1681-2841 m, 7.8-74.1 m out" },
    { id: 126837763, note: "wall 48 m, right at 1695-1741 m, 13.7-27.2 m out" },
    { id: 126837758, note: "wall 337 m, right at 1741-2081 m, 8.5-13.7 m out" },
    { id: 126837756, note: "wall 497 m, right at 2081-2577 m, 9-11.4 m out" },
    { id: 126837740, note: "wall 146 m, right at 2585-2735 m, 10-21.9 m out" },
    { id: 126837752, note: "wall 112 m, right at 2735-2831 m, 18.9-22.5 m out" },
    { id: 126837736, note: "wall 90 m, right at 2831-2939 m, 8-19.6 m out" },
    { id: 126871635, note: "wall 167 m, left at 2907-3061 m, 12.1-34.1 m out" },
    { id: 126837761, note: "wall 141 m, right at 2941-3081 m, 10.6-11.3 m out" },
    { id: 126871633, note: "wall 243 m, left at 3061-3271 m, 11.8-47.5 m out" },
    { id: 126837744, note: "wall 265 m, right at 3081-3381 m, 7.8-12.4 m out" },
    { id: 126871621, note: "wall 154 m, left at 3271-3359 m, 31.1-53.7 m out" },
    { id: 720855532, note: "wall 142 m, left at 3357-3486 m, 29.6-37.9 m out" },
    { id: 720855533, note: "wall 141 m, right at 3389-3524 m, 12.2-13.7 m out" },
    { id: 126837739, note: "wall 392 m, right at 3524-3894 m, 8.9-27.8 m out" },
    { id: 126837754, note: "wall 318 m, right at 3898-4166 m, 12.5-46 m out" },
    { id: 175209517, note: "wall 133 m, right at 4176-4276 m, 43.7-56.3 m out" },
    { id: 126837762, note: "wall 411 m, right at 4282-4664 m, 13.2-53.7 m out" },
    { id: 126837742, note: "wall 386 m, right at 4666-5024 m, 10.2-37 m out" },
    { id: 126871647, note: "wall 69 m, left at 4708-4754 m, 17-38.1 m out" },
    { id: 126871622, note: "wall 478 m, left at 4750-5204 m, 13.8-43.8 m out" },
    { id: 126871636, note: "wall 195 m, left at 5192-5360 m, 22.5-33.5 m out" },
    { id: 1306621704, note: "wall 40 m, left at 5202-5228 m, 22.7-29.7 m out" },
    { id: 1134057212, note: "wall 205 m, left at 5360-5522 m, 25-40.8 m out" },
    { id: 126871626, note: "wall 490 m, left at 5530-5996 m, 12.6-39.3 m out" },
    { id: 126837759, note: "wall 558 m, right at 5532-6088 m, 7.6-26.3 m out" },
    { id: 126837745, note: "wall 376 m, right at 6126-6468 m, 25.7-37.4 m out" },
    { id: 126837757, note: "wall 251 m, right at 6470-6722 m, 28.4-39.3 m out" },
  ],
  // Nürburgring GP (S7.2): the same filter as Spa, then checked one by one on the RLP 2023 orthophoto
  // (pit wall, run-off edges, and the walls between the Mercedes Arena's loops); none left out after it.
  "nurburgring-gp": [
    { id: 340188429, note: "wall 66 m, right at 0-44 m, 31-44 m out" },
    { id: 340188428, note: "wall 61 m, right at 44-1409 m, 48.2-61.7 m out" },
    { id: 340188430, note: "wall 145 m, left at 94-214 m, 19.8-36.1 m out" },
    { id: 366380450, note: "wall 214 m, left at 96-4965 m, 14.3-34.4 m out" },
    { id: 340188431, note: "wall 113 m, left at 216-286 m, 27.8-38.1 m out" },
    { id: 367124793, note: "wall 216 m, left at 284-504 m, 20.5-34.1 m out" },
    { id: 366544278, note: "wall 110 m, right at 286-388 m, 15.6-29.3 m out" },
    { id: 366544291, note: "wall 146 m, right at 408-550 m, 20.2-26.1 m out" },
    { id: 367124792, note: "wall 324 m, left at 504-798 m, 21.1-53.2 m out" },
    { id: 340188425, note: "wall 79 m, right at 548-1040 m, 22-25.1 m out" },
    { id: 340188424, note: "wall 60 m, right at 678-1044 m, 22.5-28.5 m out" },
    { id: 340188423, note: "wall 46 m, right at 684-726 m, 22-29.1 m out" },
    { id: 366544281, note: "wall 323 m, right at 934-1239 m, 15.8-31.3 m out" },
    { id: 366544280, note: "wall 128 m, left at 948-1076 m, 21.9-27.4 m out" },
    { id: 340188433, note: "wall 152 m, left at 1076-1251 m, 23.8-30.2 m out" },
    { id: 366544274, note: "wall 81 m, right at 1239-1309 m, 34.3-38.4 m out" },
    { id: 340188432, note: "wall 47 m, left at 1249-1305 m, 25.2-32.6 m out" },
    { id: 366544276, note: "wall 98 m, right at 1303-1421 m, 20.7-42.2 m out" },
    { id: 367466273, note: "wall 120 m, left at 1309-1409 m, 30.1-44.6 m out" },
    { id: 367466274, note: "wall 142 m, left at 1409-1543 m, 16.6-53.6 m out" },
    { id: 367825375, note: "wall 102 m, left at 1547-1649 m, 15.7-21.9 m out" },
    { id: 367466271, note: "wall 118 m, right at 1557-1649 m, 14.6-27.1 m out" },
    { id: 1443047851, note: "wall 44 m, right at 1649-1693 m, 15.8-16.1 m out" },
    { id: 1443047853, note: "wall 44 m, left at 1649-1693 m, 15.3-15.7 m out" },
    { id: 1443047852, note: "wall 40 m, right at 1693-1733 m, 15.5-15.8 m out" },
    { id: 1443047854, note: "wall 9 m, left at 1693-1701 m, 15.3-15.4 m out" },
    { id: 367124797, note: "wall 182 m, left at 1703-1935 m, 18.6-39.4 m out" },
    { id: 367124795, note: "wall 130 m, right at 1737-4737 m, 20.6-45.9 m out" },
    { id: 367658622, note: "wall 105 m, right at 1873-2017 m, 28-40.6 m out" },
    { id: 367658628, note: "wall 78 m, right at 2017-2113 m, 16.4-32 m out" },
    { id: 367825378, note: "wall 125 m, left at 2087-2211 m, 17.7-38.3 m out" },
    { id: 367658630, note: "wall 204 m, right at 2117-2319 m, 13.6-20.3 m out" },
    { id: 367466269, note: "wall 137 m, left at 2225-2361 m, 11.7-17 m out" },
    { id: 366544300, note: "wall 51 m, left at 2471-2519 m, 43.1-50.5 m out" },
    { id: 367124800, note: "wall 132 m, left at 2523-2653 m, 35.3-53.6 m out" },
    { id: 367466266, note: "wall 185 m, left at 2655-2839 m, 28.1-43.2 m out" },
    { id: 367466268, note: "wall 133 m, right at 2711-2841 m, 23.9-48.3 m out" },
    { id: 367466265, note: "wall 190 m, left at 2835-3033 m, 32.6-52.4 m out" },
    { id: 367466267, note: "wall 118 m, right at 2845-2925 m, 19.1-52.2 m out" },
    { id: 367466264, note: "wall 152 m, left at 3039-3163 m, 33.5-68 m out" },
    { id: 367124802, note: "wall 113 m, right at 3071-3237 m, 19.3-34.7 m out" },
    { id: 368451731, note: "wall 79 m, left at 3171-3213 m, 34.7-49.1 m out" },
    { id: 367658598, note: "wall 600 m, right at 3201-3813 m, 7.1-10.5 m out" },
    { id: 367466263, note: "wall 157 m, left at 3239-3367 m, 18.5-49.8 m out" },
    { id: 367466260, note: "wall 190 m, left at 3369-3557 m, 11.4-22.1 m out" },
    { id: 368360557, note: "wall 39 m, right at 3379-3417 m, 22.5-27.8 m out" },
    { id: 367466261, note: "wall 122 m, left at 3559-3681 m, 11.7-13.2 m out" },
    { id: 367466262, note: "wall 278 m, left at 3683-3959 m, 12.8-17 m out" },
    { id: 367466257, note: "wall 297 m, right at 3853-4197 m, 12-24.3 m out" },
    { id: 367466256, note: "wall 201 m, left at 3957-4119 m, 19.5-57.3 m out" },
    { id: 368360551, note: "wall 107 m, left at 4161-4843 m, 23.7-36.2 m out" },
    { id: 366380452, note: "wall 49 m, left at 4195-4239 m, 21.9-33.4 m out" },
    { id: 367466258, note: "wall 135 m, right at 4199-4311 m, 17.9-37 m out" },
    { id: 366380453, note: "wall 66 m, left at 4241-4343 m, 25.6-49.3 m out" },
    { id: 367466259, note: "wall 195 m, right at 4311-4435 m, 42.3-55.3 m out" },
    { id: 366380454, note: "wall 101 m, left at 4375-4495 m, 34.2-57.6 m out" },
    { id: 366544298, note: "wall 160 m, right at 4437-4553 m, 33-55.3 m out" },
    { id: 366380458, note: "wall 74 m, right at 4571-4611 m, 21.3-49.6 m out" },
    { id: 366380457, note: "wall 135 m, right at 4611-4761 m, 9.9-26.5 m out" },
    { id: 366380456, note: "wall 48 m, left at 4685-4707 m, 37.3-53.2 m out" },
    { id: 368360552, note: "wall 104 m, left at 4749-4851 m, 15.1-32.4 m out" },
    { id: 340188434, note: "wall 91 m, right at 4763-4855 m, 16.6-25.7 m out" },
    { id: 366380451, note: "wall 79 m, left at 4851-4929 m, 10.7-21.1 m out" },
    { id: 367124796, note: "wall 66 m, right at 4857-4921 m, 14.6-30.1 m out" },
    { id: 1443047849, note: "wall 43 m, right at 4921-4965 m, 15.1-16.1 m out" },
    { id: 1443047850, note: "wall 98 m, right at 4965-5063 m, 16.1-16.9 m out" },
  ],
  // Suzuka (S7.3): the same filter, but area=yes rings kept as footprints (EM #452), then checked one by
  // one on the GSI orthophoto. The pit wall is 469636519, one continuous footprint between the pit lane
  // and the track: its three gates (Suzuka facility guide p.22) are operable and stand closed in it. The
  // grandstand-side tyre barriers along the straight are separate footprints, as mapped, with the gaps
  // between them (EM #487). Left out by the filter: the walls of the Esses and Degner that come within
  // 1 m of the baked road edge, and walls behind service roads.
  suzuka: [
    { id: 469931177, note: "footprint wall 197 m round, left, 12-26.4 m out" },
    { id: 469636519, note: "pit wall: footprint wall 792 m round, right, 8.9-12 m out; its three gates stand closed in it (EM #487)" },
    { id: 471430726, note: "footprint wall 202 m round, left, 13.5-27.6 m out" },
    { id: 471430724, note: "footprint wall 136 m round, left, 12.8-14.8 m out" },
    { id: 471430720, note: "footprint wall 117 m round, left, 13.2-14.5 m out" },
    { id: 471430721, note: "footprint wall 349 m round, left, 13.2-14.7 m out" },
    { id: 469591632, note: "footprint wall 507 m round, left, 13.5-15.2 m out" },
    { id: 469451649, note: "footprint wall 154 m round, right, 21.7-58 m out" },
    { id: 469451645, note: "footprint wall 140 m round, right, 13.2-22.7 m out" },
    { id: 470125557, note: "footprint wall 159 m round, left, 13.9-19.5 m out" },
    { id: 469261663, note: "footprint wall 99 m round, left, 17.5-38.6 m out" },
    { id: 469048580, note: "footprint wall 228 m round, right, 10.1-17.6 m out" },
    { id: 469591634, note: "footprint wall 334 m round, left, 19.2-45.6 m out" },
    { id: 469064999, note: "footprint wall 340 m round, right, 13.6-16.4 m out" },
    { id: 468336109, note: "footprint wall 359 m round, right, 12-43.3 m out" },
    { id: 471430733, note: "footprint wall 418 m round, right, 19-37.3 m out" },
    { id: 468313205, note: "footprint wall 157 m round, right, 25.3-30 m out" },
    { id: 468313203, note: "footprint wall 102 m round, right, 22.1-32.2 m out" },
    { id: 468313201, note: "footprint wall 254 m round, right, 10.2-24.2 m out" },
    { id: 468009620, note: "footprint wall 112 m round, left, 25.7-30.8 m out" },
    { id: 468313199, note: "footprint wall 146 m round, right, 17.4-30.8 m out" },
    { id: 468313197, note: "footprint wall 137 m round, right, 29.2-37 m out" },
    { id: 467219910, note: "footprint wall 294 m round, right, 27.9-45.2 m out" },
    { id: 467454306, note: "footprint wall 184 m round, left, 41.4-59 m out" },
    { id: 467454307, note: "footprint wall 107 m round, left, 24.6-50.4 m out" },
    { id: 184102015, note: "wall 150 m, left, 10.4-20.1 m out" },
    { id: 184004014, note: "wall 101 m, right, 11.2-12.7 m out" },
    { id: 183999771, note: "wall 142 m, left, 10.7-23.6 m out" },
    { id: 183999767, note: "wall 306 m, left, 12.4-21.2 m out" },
    { id: 183969204, note: "wall 12 m, right, 16.1-21 m out" },
    { id: 183999785, note: "wall 142 m, left, 19.5-45 m out" },
    { id: 184104882, note: "wall 115 m, right, 32.8-39.5 m out" },
    { id: 184104883, note: "wall 99 m, right, 30.7-41 m out" },
    { id: 184104881, note: "wall 61 m, right, 36.5-44.1 m out" },
    { id: 183953795, note: "wall 109 m, right, 21.6-26.7 m out" },
    { id: 183953793, note: "wall 107 m, left, 10.6-41.4 m out" },
    { id: 467386927, note: "footprint wall 125 m round, right, 29.7-48 m out" },
    { id: 467386917, note: "footprint wall 366 m round, right, 15.6-48.8 m out" },
    { id: 468377693, note: "wall 63 m, left, 16-23.3 m out" },
    { id: 467219902, note: "footprint wall 515 m round, left, 10.4-19.9 m out" },
    { id: 470173101, note: "footprint wall 326 m round, left, 16.2-53.3 m out" },
    { id: 468778567, note: "footprint wall 255 m round, left, 18.6-29.5 m out" },
    { id: 471532694, note: "footprint wall 286 m round, right, 8-11.9 m out" },
  ],
  // Silverstone (S8.2): OSM barrier=wall/guard_rail ways within 60 m of the lap, over 1 m clear of the
  // baked road edge, with no other mapped road (service, raceway, pit lane, public) between them and the
  // track for more than 30% of their length. No open aerial photo covers the circuit, so each was checked
  // in the Environment Agency's 1 m LIDAR instead: the National LIDAR Programme 2019 first-return surface
  // minus the composite ground model stands over 0.5 m within 2.5 m of at least half its points. Left out:
  // the old pit wall on the National Pit Straight (507989196: 6.7 m from the centreline, within 1 m of
  // the road edge, and behind the old pit lane), walls behind service roads or the pit lane
  // (359660639, 507977623, 359427468 and others), and walls the LIDAR doesn't show standing (359364553,
  // 359659822, 507977965, 359371376, 359400550, 605888501). 899233533 is the rail between the Wing's pit
  // exit lane and the track to 440 m, ending well before the lane joins at 764 m; pit entry (5336 m) has
  // no wall within 190 m (FIA 2026 pit lane diagram). The walls' road crossings are all tunnels or bridges.
  silverstone: [
    { id: 899965299, note: "guard_rail 155 m, 0-5798 m, 18.3-91.9 m out; LIDAR 59% standing" },
    { id: 899233533, note: "guard_rail 473 m, 10-440 m, 8.8-44.9 m out; LIDAR 95% standing" },
    { id: 359659823, note: "wall 83 m, 1268-1366 m, 28.8-46.3 m out; LIDAR 83% standing" },
    { id: 359659825, note: "wall 25 m, 1378-1404 m, 32.6-32.9 m out; LIDAR 77% standing" },
    { id: 359660984, note: "wall 183 m, 1504-1680 m, 15.8-39.3 m out; LIDAR 96% standing" },
    { id: 507990931, note: "wall 144 m, 2246-2322 m, 33.4-59.8 m out; LIDAR 99% standing" },
    { id: 360412426, note: "wall 38 m, 2252-2258 m, 54.7-84.2 m out; LIDAR 100% standing" },
    { id: 507990930, note: "wall 122 m, 2322-2414 m, 18.5-39.2 m out; LIDAR 100% standing" },
    { id: 507977966, note: "wall 282 m, 2416-2662 m, 17.8-51.1 m out; LIDAR 76% standing" },
    { id: 507989207, note: "wall 51 m, 2574-2598 m, 14.5-22 m out; LIDAR 88% standing" },
    { id: 507977967, note: "wall 74 m, 2658-2720 m, 49-55.8 m out; LIDAR 92% standing" },
    { id: 507977624, note: "wall 107 m, 2842-2946 m, 37-51.3 m out; LIDAR 63% standing" },
    { id: 507977622, note: "wall 337 m, 2946-3210 m, 19.2-74 m out; LIDAR 76% standing" },
    { id: 507984622, note: "wall 118 m, 3800-3894 m, 42-81.5 m out; LIDAR 90% standing" },
    { id: 507984621, note: "wall 146 m, 4032-4108 m, 44.5-70.4 m out; LIDAR 91% standing" },
    { id: 359387127, note: "wall 253 m, 4388-4630 m, 11-32.6 m out; LIDAR 89% standing" },
    { id: 359583725, note: "wall 22 m, 4562-4562 m, 14.5-34.5 m out; LIDAR 100% standing" },
    { id: 359583728, note: "wall 21 m, 4586-4588 m, 15.5-33.4 m out; LIDAR 100% standing" },
    { id: 359387126, note: "wall 388 m, 4630-5014 m, 13.9-27.6 m out; LIDAR 93% standing" },
    { id: 359371377, note: "wall 51 m, 5024-5090 m, 29-32.6 m out; LIDAR 96% standing" },
    { id: 359369869, note: "guard_rail 91 m, 5604-5756 m, 26.3-80.2 m out; LIDAR 78% standing" },
  ],
  // Nordschleife (S10.3, PO #804): OSM barrier=guard_rail/wall/jersey_barrier ways (not fences, which
  // are the debris fences behind the rails) at least 80% within 60 m of the lap, over 1 m clear of the
  // road edge and not closed rings, then checked on LVermGeo RLP DOP20 (2023) close-ups at 0.25-0.5 m/px.
  // Left out: ways with a public or service road between them and the track (367466265 behind the K 73,
  // a Grand Prix circuit wall; 914472364 and 1182028127 along the B 258 beside Döttinger Höhe;
  // 1365580976, 1365580974 and 1365578104 along the access road by the Döttinger Höhe roundabout;
  // 683000018 along the car-park exit lane at Breidscheid; 683151852 by the access gate at
  // Pflanzgarten; 1391805025, a bridge railing turning down a service lane), and 368451731, a wall along
  // the access road by the T13 grandstand. Kept although a service road crosses its run-off: 683061800
  // (a marshals' access lane). Where OSM maps no rail, none is drawn.
  nordschleife: [
    { id: 1371163438, note: "guard_rail 277 m, left at 4-20787 m, 6.3-29.5 m out" },
    { id: 371652187, note: "guard_rail 97 m, left at 130-198 m, 8.3-45.1 m out" },
    { id: 371750395, note: "wall 83 m, right at 186-254 m, 7.6-35.3 m out" },
    { id: 371750384, note: "guard_rail 1370 m, right at 254-1640 m, 6.8-17.7 m out" },
    { id: 682859236, note: "guard_rail 241 m, left at 2081-2322 m, 7.9-8.3 m out" },
    { id: 472070096, note: "guard_rail 939 m, left at 2318-3254 m, 7.8-16.8 m out" },
    { id: 371750397, note: "guard_rail 72 m, right at 2902-2974 m, 5.8-11.6 m out" },
    { id: 682477839, note: "guard_rail 871 m, left at 3254-4096 m, 6.5-18.5 m out" },
    { id: 472070093, note: "guard_rail 188 m, right at 3691-3875 m, 9.8-12.2 m out" },
    { id: 682997478, note: "guard_rail 195 m, right at 3883-4114 m, 6.9-18.2 m out" },
    { id: 682962266, note: "guard_rail 240 m, left at 4102-4345 m, 6.3-9.1 m out" },
    { id: 682477841, note: "guard_rail 603 m, left at 4345-4953 m, 7.1-10.4 m out" },
    { id: 682997472, note: "guard_rail 8 m, left at 4943-4951 m, 9.2-14 m out" },
    { id: 682477842, note: "guard_rail 221 m, left at 4955-5175 m, 7.4-12.4 m out" },
    { id: 682477843, note: "guard_rail 658 m, left at 5173-5843 m, 6.4-27.3 m out" },
    { id: 683000021, note: "guard_rail 80 m, right at 6863-6944 m, 6.1-11.6 m out" },
    { id: 683061815, note: "guard_rail 140 m, right at 6942-7087 m, 6.1-7.8 m out" },
    { id: 683000020, note: "guard_rail 833 m, right at 7085-7924 m, 6.9-13.5 m out" },
    { id: 683000019, note: "guard_rail 149 m, right at 7926-8063 m, 8-17.4 m out" },
    { id: 683289892, note: "wall 81 m, left at 7971-8063 m, 6.7-12.3 m out" },
    { id: 683061810, note: "guard_rail 18 m, left at 8063-8081 m, 7.7-7.9 m out" },
    { id: 683289890, note: "guard_rail 18 m, right at 8063-8081 m, 7.8-8 m out" },
    { id: 683289891, note: "wall 18 m, left at 8063-8081 m, 12.2-12.3 m out" },
    { id: 683006907, note: "wall 201 m, left at 8081-8275 m, 9.2-13.3 m out" },
    { id: 683289889, note: "guard_rail 70 m, right at 8081-8147 m, 7.2-8.8 m out" },
    { id: 683061812, note: "guard_rail 373 m, right at 8185-8570 m, 7.5-14.4 m out" },
    { id: 683061806, note: "guard_rail 186 m, right at 9148-9334 m, 6.3-7.9 m out" },
    { id: 683061808, note: "guard_rail 2370 m, right at 9336-11702 m, 6.4-11.9 m out" },
    { id: 683061803, note: "guard_rail 612 m, left at 10415-11035 m, 6.1-10.1 m out" },
    { id: 683061802, note: "guard_rail 648 m, left at 11035-11678 m, 5.9-9.2 m out" },
    { id: 683134846, note: "guard_rail 8 m, left at 11320-11328 m, 5.9-8.8 m out" },
    { id: 498007796, note: "guard_rail 440 m, left at 11680-12126 m, 6.7-25.6 m out" },
    { id: 498007797, note: "guard_rail 910 m, left at 12122-13108 m, 6.5-30.6 m out" },
    { id: 683061800, note: "guard_rail 80 m, right at 12979-13068 m, 7.4-27.5 m out" },
    { id: 683070417, note: "guard_rail 460 m, right at 13058-13532 m, 6.4-14 m out" },
    { id: 683071722, note: "guard_rail 321 m, left at 13110-13420 m, 6-14.6 m out" },
    { id: 683071723, note: "guard_rail 372 m, left at 13418-13787 m, 7-9 m out" },
    { id: 683071724, note: "guard_rail 1073 m, left at 13787-14855 m, 6.7-18.5 m out" },
    { id: 683070194, note: "guard_rail 131 m, right at 14439-14583 m, 7.2-10.6 m out" },
    { id: 683070192, note: "guard_rail 1918 m, right at 14579-16495 m, 5.7-17.7 m out" },
    { id: 683142408, note: "guard_rail 177 m, left at 14857-15030 m, 7.1-12.3 m out" },
    { id: 1431800757, note: "guard_rail 8 m, left at 15392-15394 m, 18.5-26.3 m out" },
    { id: 683151851, note: "guard_rail 156 m, left at 15414-15554 m, 11.2-18.6 m out" },
    { id: 683151850, note: "guard_rail 551 m, left at 15554-16109 m, 6.7-20.2 m out" },
    { id: 683156263, note: "guard_rail 664 m, left at 16101-16755 m, 7.1-17.4 m out" },
    { id: 683070191, note: "guard_rail 1436 m, right at 16499-17926 m, 6.5-12 m out" },
    { id: 683156262, note: "guard_rail 3784 m, left at 16757-20569 m, 6.2-18.9 m out" },
    { id: 683289894, note: "guard_rail 28 m, right at 17940-17968 m, 10-10.1 m out" },
    { id: 683289893, note: "guard_rail 866 m, right at 17968-18832 m, 10-10.6 m out" },
    { id: 1182037091, note: "guard_rail 173 m, right at 18822-18994 m, 24.9-27.1 m out" },
    { id: 1182035796, note: "guard_rail 394 m, right at 18832-19226 m, 6.9-14.7 m out" },
    { id: 683289885, note: "guard_rail 694 m, right at 19434-20124 m, 9.3-10.9 m out" },
    { id: 683289886, note: "guard_rail 554 m, right at 20118-20695 m, 7.4-22.6 m out" },
  ],
};
// Height of every barrier's top above the road beside it (m).
const HEIGHT = 1.0; // every kind, like Monaco's walls (PO #491, #501; EM #499)

const ID = process.argv[2] ?? "spa";
const ways = CFG[ID];
if (!ways) throw new Error(`no barrier ways listed for ${ID}`);
const lap = await Bun.file(`public/data/${ID}-lap.json`).json();
const terrain = await Bun.file(`public/data/${ID}-terrain.json`).json().catch(() => null);
const o = lap.meta.localOrigin, crs: string = lap.meta.sourceCrs;
const toXZ = (lon: number, lat: number) => { const [e, n] = proj4("EPSG:4326", crs, [lon, lat]) as [number, number]; return [e - o.easting, -(n - o.northing)]; };

// ---- OSM ways (cached) ----
const ids = ways.map((w) => w.id);
const file = `data/raw/osm-barriers-${ID}-${new Bun.CryptoHasher("sha1").update(ids.join(",")).digest("hex").slice(0, 12)}.json`;
if (!existsSync(file)) {
  const q = `[out:json][timeout:60];way(id:${ids.join(",")});out tags geom;`;
  let ok = false;
  for (let attempt = 0; attempt < 4 && !ok; attempt++) {
    if (attempt) await Bun.sleep(5000 * attempt);
    for (const ep of ["https://overpass-api.de/api/interpreter", "https://overpass.private.coffee/api/interpreter"]) {
      const r = await fetch(ep, { method: "POST", body: new URLSearchParams({ data: q }), headers: { "User-Agent": "dryve-bake/0.1" } });
      const t = await r.text();
      if (r.ok && t.trim().startsWith("{")) { await Bun.write(file, t); ok = true; break; }
      console.warn(`overpass ${ep} -> ${r.status} ${t.slice(0, 80).replace(/\s+/g, " ")}, trying next`);
    }
  }
  if (!ok) throw new Error("all Overpass endpoints failed");
}
const osm = await Bun.file(file).json();

// ---- baked surface sampler: the triangle under (x, z), bucketed on a 4 m grid ----
function sampler(pos: number[], idx: number[]) {
  const B = 4, grid = new Map<string, number[]>();
  for (let t = 0; t < idx.length; t += 3) {
    const xs = [0, 1, 2].map((j) => pos[idx[t + j] * 3]), zs = [0, 1, 2].map((j) => pos[idx[t + j] * 3 + 2]);
    for (let i = Math.floor(Math.min(...xs) / B); i <= Math.floor(Math.max(...xs) / B); i++)
      for (let k = Math.floor(Math.min(...zs) / B); k <= Math.floor(Math.max(...zs) / B); k++) {
        const key = `${i},${k}`;
        (grid.get(key) ?? grid.set(key, []).get(key)!).push(t);
      }
  }
  return (x: number, z: number) => {
    let best = NaN;
    for (const t of grid.get(`${Math.floor(x / B)},${Math.floor(z / B)}`) ?? []) {
      const [a, b, c] = [idx[t], idx[t + 1], idx[t + 2]].map((v) => [pos[v * 3], pos[v * 3 + 1], pos[v * 3 + 2]]);
      const d = (b[2] - c[2]) * (a[0] - c[0]) + (c[0] - b[0]) * (a[2] - c[2]);
      if (Math.abs(d) < 1e-9) continue;
      const u = ((b[2] - c[2]) * (x - c[0]) + (c[0] - b[0]) * (z - c[2])) / d;
      const v = ((c[2] - a[2]) * (x - c[0]) + (a[0] - c[0]) * (z - c[2])) / d;
      if (u < -1e-6 || v < -1e-6 || u + v > 1 + 1e-6) continue;
      const y = u * a[1] + v * b[1] + (1 - u - v) * c[1];
      if (Number.isNaN(best) || y > best) best = y; // the upper surface where triangles overlap (EM #458)
    }
    return best;
  };
}
const onRibbon = sampler(lap.positions, lap.indices);
const onTerrain = terrain ? sampler(terrain.positions, terrain.indices) : () => NaN;

// The road beside each point (PO #491, EM #495, #497). Each point's candidates are the legs of the lap
// passing within SEED_RANGE m (each leg's nearest section in plan), scored by 3D distance (so the
// crossover's other deck scores badly). Along the line the cheapest sequence is chosen, with SWITCH m
// added for each change of leg: a line follows one stretch of road, and changes leg only where it
// really runs on past a hairpin onto the next one, never point by point. The reference is the height of
// that section's road edge on the point's side (columns 1 and 5), averaged over ROAD_SMOOTH points
// either side to ease the steps.
const COLS = 7, LP: number[] = lap.positions, CP: number[] = lap.centerline.points, CD: number[] = lap.centerline.distance;
const NS = CD.length, LAP_LEN: number = lap.centerline.length, ROAD_WINDOW = 20, ROAD_SMOOTH = 5, SEED_RANGE = 120, SWITCH = 20;
const W = Math.ceil(ROAD_WINDOW / (LAP_LEN / NS));
const plan2 = (k: number, x: number, z: number) => (CP[k * 3] - x) ** 2 + (CP[k * 3 + 2] - z) ** 2;
const sameLeg = (a: number, b: number) => { const d = Math.abs(CD[a] - CD[b]); return Math.min(d, LAP_LEN - d) <= ROAD_WINDOW; };
function roadRef(all: number[][], closed: boolean) {
  // A footprint's ring repeats its first point last: match the unique points as a loop (EM #499).
  const pts = closed ? all.slice(0, -1) : all, n = pts.length;
  const cands = pts.map(([x, y, z]) => {
    const d = Array.from({ length: NS }, (_, k) => plan2(k, x, z));
    const out: { k: number; cost: number }[] = [];
    for (let k = 0; k < NS; k++) {
      if (d[k] > SEED_RANGE ** 2) continue;
      let isMin = true;
      for (let j = -W; j <= W && isMin; j++) if (j && d[(((k + j) % NS) + NS) % NS] < d[k]) isMin = false;
      if (isMin) out.push({ k, cost: Math.sqrt(d[k] + (CP[k * 3 + 1] - y) ** 2) });
    }
    if (!out.length) throw new Error("no road within range of a barrier point");
    return out;
  });
  const hop = (a: number, b: number) => (sameLeg(a, b) ? 0 : SWITCH);
  // Cheapest path through the candidates (Viterbi), from a given start candidate (or any); for a loop,
  // closing back to the start costs a change of leg too, and every start is tried.
  const viterbi = (start: number | null) => {
    let acc = cands[0].map((c, j) => (start === null || j === start ? c.cost : Infinity));
    const back: number[][] = [[]];
    for (let i = 1; i < n; i++) {
      const prev = cands[i - 1], b: number[] = [];
      acc = cands[i].map((c) => {
        let best = Infinity, arg = 0;
        prev.forEach((p, j) => { const v = acc[j] + hop(p.k, c.k); if (v < best) { best = v; arg = j; } });
        b.push(arg);
        return best + c.cost;
      });
      back.push(b);
    }
    const end = acc.map((v, j) => v + (start === null ? 0 : hop(cands[n - 1][j].k, cands[0][start].k)));
    const pick: number[] = new Array(n);
    pick[n - 1] = end.indexOf(Math.min(...end));
    for (let i = n - 1; i > 0; i--) pick[i - 1] = back[i][pick[i]];
    return { total: Math.min(...end), ks: pick.map((j, i) => cands[i][j].k) };
  };
  const { ks } = closed ? cands[0].map((_, j) => viterbi(j)).reduce((x, y) => (y.total < x.total ? y : x)) : viterbi(null);
  let switches = 0;
  for (let i = 1; i < n + (closed ? 1 : 0); i++) if (!sameLeg(ks[i - 1], ks[i % n])) switches++;
  const edge = pts.map(([x, , z], i) => {
    const a = (ks[i] * COLS + 1) * 3, b = (ks[i] * COLS + 5) * 3;
    const da = (LP[a] - x) ** 2 + (LP[a + 2] - z) ** 2, db = (LP[b] - x) ** 2 + (LP[b + 2] - z) ** 2;
    return da < db ? LP[a + 1] : LP[b + 1];
  });
  const ref = edge.map((_, i) => {
    let sum = 0, cnt = 0;
    for (let j = i - ROAD_SMOOTH; j <= i + ROAD_SMOOTH; j++) {
      if (closed) { sum += edge[((j % n) + n) % n]; cnt++; } else if (j >= 0 && j < n) { sum += edge[j]; cnt++; }
    }
    return sum / cnt;
  });
  if (closed) ref.push(ref[0]); // the repeated closing point
  const st = ks.map((k) => CD[k]);
  return { ref, switches, from: Math.min(...st), to: Math.max(...st) };
}

// ---- Edge rails (Nordschleife, PO #816/#820, EM #823/#827) ----
// The real Nordschleife has rails along both edges almost everywhere; OSM maps about two thirds of them.
// So each side gets a rail the whole way round, its distance outside the road edge taken from the mapped
// rails (the checked ways above) where they stand, and estimated where none is mapped: a short gap is
// bridged linearly between its ends; a long one eases from each end to a typical close offset
// (EDGE_TYPICAL: the lower quartile of the mapped offsets), except where the aerial photo shows a wider
// verge or run-off (EDGE_WIDE). The rail breaks only at confirmed at-grade openings (EDGE_OPENINGS),
// each checked on the aerial photo.
const EDGE_RAILS = new Set(["nordschleife"]);
const EDGE_RANGE = 30; // m from the centreline: a mapped rail within this counts for its side (EM #827)
const EDGE_SHORT = 60; // m: gaps up to this are bridged linearly between their ends
const EDGE_BLEND = 30; // m: a long gap eases from each end to EDGE_TYPICAL over this
const EDGE_TYPICAL = 2.85; // m, road edge to rail centre (EM #827: lower quartile of the mapped offsets)
const EDGE_SMOOTH = 10; // samples each side (+-20 m)
// Photo-checked exceptions to EDGE_TYPICAL in long gaps: [side, from, to, offset to rail centre (m)].
const EDGE_WIDE: Record<string, ["left" | "right", number, number, number, string][]> = {
  // DOP20 close-up with distance lines: past the gravel access road the right-hand rail stands
  // about 6-10 m beyond the asphalt, behind a grass verge.
  nordschleife: [["right", 6120, 6300, 7.5, "wide grass verge on the right, rail 6-10 m out (photo)"]],
};
// Photo-checked fixed offsets: [side, from, to, offset to rail centre (m)]. Unlike EDGE_WIDE these hold
// after smoothing and over mapped rails too, for a wall that stands at a set distance from the edge.
const EDGE_FIXED: Record<string, ["left" | "right", number, number, number, string][]> = {
  nordschleife: [
    // T13 (PO #885, EM #888/#889): from the pit lane merge, through the right-hander after the line and
    // along the grandstand straight to the end of the divider at the pit exit, the pit wall stands on the
    // right road edge, between the track and the pit lane whose centre runs 2.1-3.2 m out (OSM 31009257,
    // 32894825, 710354617); DOP20 close-ups at 20,700, 20,830 and 75 m. Two entries because a stretch
    // can't run through the line.
    ["right", 20715, 20807, 0.5, "T13: pit wall on the right edge (photo, PO #885)"],
    ["right", 0, 186, 0.5, "T13: pit wall on the right edge (photo, PO #885)"],
  ],
};
// Photo-traced stretches (PO #838, EM #841): where the real rail leaves the road and runs along a tree
// line, so no offset from the edge describes it. The traced points [x, z] (local frame, in the
// direction of travel) replace the generated rail between the generated points nearest each end.
const EDGE_TRACED: Record<string, { side: "left" | "right"; note: string; pts: [number, number][] }[]> = {
  nordschleife: [
    {
      side: "right",
      // DOP20 2023 at 0.25 m/px: the rail along the edge of the trees, behind the grass inside the
      // second Adenauer Forst bend; up to 30.6 m beyond the asphalt (5,379 m).
      note: "Adenauer Forst 5,321-5,499 m traced from the aerial photo along the tree line, behind the grass inside the turn (PO #838)",
      pts: [[-1304.3, -3236.3], [-1304, -3255.1], [-1303.4, -3273.8], [-1300.9, -3291.3], [-1297.2, -3302.6], [-1290.9, -3312.6], [-1284.7, -3322.6], [-1278.4, -3330.1], [-1272.2, -3336.3], [-1264.7, -3343.8], [-1257.2, -3350.1], [-1249.7, -3356.3]],
    },
  ],
};
// Confirmed at-grade openings: [side, station (m), width (m), what it is]. Every OSM road that joins the
// track at grade (it shares a node with the track), not on a bridge, each seen on the DOP20 photo: the
// circuit's marshal and emergency access roads and lanes (gated openings in the real rail), the
// Breidscheid car park and lane, and at T13 the paved junction with the GP circuit (left) and the T13
// pit lane alongside (right). Width: the road plus about 3 m each side. Roads that pass over or under the
// track (K 73, B 257, Trierer Strasse, L 92, Hauptstrasse, the T13 access bridge) and two service roads
// at Döttinger Höhe that stop short of the asphalt (1329299504, 769107219) leave the rail whole.
const EDGE_OPENINGS: Record<string, ["left" | "right", number, number, string][]> = {
  nordschleife: [
    ["left", 70, 140, "T13: paved junction with the GP circuit (raceway 27852583 and 26543901), 0-140 m"],
    // Only where the pit lane (OSM 31009257, "Boxengasse an T13") merges at grade: it crosses the right
    // road edge at about 20,715 m, then runs 2.4-3.2 m outside it behind the wall (PO #885, DOP20).
    ["right", 20705, 40, "T13 pit lane merge (raceway 31009257), 20685-20725 m"],
    // Pit exit (EM #889, DOP20): the divider ends at about 186 m, the lane has joined by 204 m.
    ["right", 195, 18, "T13 pit exit (raceway 710354617), 186-204 m"],
    ["right", 1642, 10, "service 696037724, joins the track"],
    ["right", 2085, 10, "service 696037723, joins the track"],
    ["left", 2320, 10, "service 696037722, joins the track"],
    ["right", 2900, 10, "service 420556741, joins the track"],
    ["right", 2978, 10, "service 696037720, joins the track"],
    ["left", 3258, 10, "service 696037719, joins the track"],
    ["right", 3879, 10, "service 1391805017, joins the track"],
    ["right", 4116, 10, "service 696037715, joins the track"],
    ["left", 4345, 10, "service 829600699, joins the track"],
    ["left", 4955, 10, "service 696037713, joins the track"],
    ["left", 5861, 10, "service 829601966, joins the track"],
    ["right", 6179, 12, "raceway 696037710, joins the track"],
    ["right", 6868, 12, "raceway 696037709, joins the track"],
    ["right", 7924, 12, "raceway 696037708, joins the track"],
    ["right", 8155, 10, "service 159310267, joins the track"],
    ["right", 8181, 12, "raceway 1549311960, joins the track"],
    ["right", 8580, 12, "raceway 696037706, joins the track"],
    ["right", 9336, 10, "service 696037705, joins the track"],
    ["left", 10411, 10, "service 696037704, joins the track"],
    ["left", 11035, 10, "service 696037703, joins the track"],
    ["left", 11680, 10, "service 159310586 (Steilstrecke), joins the track"],
    ["left", 13112, 10, "service 198509975 (Steilstrecke), joins the track"],
    ["left", 13418, 10, "service 696037699, joins the track"],
    ["right", 13538, 10, "service 1391805019, joins the track"],
    ["right", 14437, 10, "service 1391805020, joins the track"],
    ["right", 14589, 10, "service 1391805021, joins the track"],
    ["left", 14855, 10, "service 696037695, joins the track"],
    ["left", 15038, 10, "service 696037694, joins the track"],
    ["left", 15408, 10, "service 696037693, joins the track"],
    ["left", 15556, 10, "service 1391805022, joins the track"],
    ["left", 16111, 10, "service 830373792, joins the track"],
    ["right", 16497, 10, "service 1391805023, joins the track"],
    ["left", 16759, 10, "service 1391805024, joins the track"],
    ["right", 19236, 10, "service 42746353, joins the track"],
    ["right", 19426, 10, "service 42746353, joins the track"],
    ["left", 20579, 10, "service 31009283 (Zufahrt Hohenrain), joins the track"],
    ["right", 20697, 10, "service 769107217, joins the track"],
  ],
};

async function edgeRails(mapped: Source[]): Promise<Source[]> {
  const cp: number[] = lap.centerline.points, CD: number[] = lap.centerline.distance, N = CD.length, L: number = lap.centerline.length;
  const hw: number[] = lap.centerline.halfWidth;
  if (!hw) throw new Error("edge rails need the lap's per-sample half-widths");
  const P = Array.from({ length: N }, (_, k) => [cp[k * 3], cp[k * 3 + 2]]);
  // Left normal (+ = left of travel), as src/raceline.ts.
  const nrm = P.map((_, k) => { const a = P[(k - 1 + N) % N], b = P[(k + 1) % N], tx = b[0] - a[0], tz = b[1] - a[1], l = Math.hypot(tx, tz) || 1; return [tz / l, -tx / l]; });
  const G = 25, grid = new Map<string, number[]>();
  P.forEach((p, k) => { const key = `${Math.floor(p[0] / G)},${Math.floor(p[1] / G)}`; (grid.get(key) ?? grid.set(key, []).get(key)!).push(k); });
  const nearest = (x: number, z: number) => {
    let bd = Infinity, bk = -1;
    const gx = Math.floor(x / G), gz = Math.floor(z / G);
    for (let i = -2; i <= 2; i++) for (let j = -2; j <= 2; j++) for (const k of grid.get(`${gx + i},${gz + j}`) ?? []) { const d = Math.hypot(P[k][0] - x, P[k][1] - z); if (d < bd) (bd = d), (bk = k); }
    return { d: bd, k: bk };
  };
  // 1. Measured offsets (road edge to rail centre) per side and sample.
  const meas = [new Float64Array(N).fill(NaN), new Float64Array(N).fill(NaN)]; // 0 left, 1 right
  for (const w of mapped) {
    const g = w.g, pts: number[][] = [];
    for (let i = 1; i < g.length; i++) { const n = Math.max(1, Math.ceil(Math.hypot(g[i][0] - g[i - 1][0], g[i][1] - g[i - 1][1]) / 1)); for (let j = 0; j < n; j++) pts.push([g[i - 1][0] + ((g[i][0] - g[i - 1][0]) * j) / n, g[i - 1][1] + ((g[i][1] - g[i - 1][1]) * j) / n]); }
    for (const [x, z] of pts) {
      const { d, k } = nearest(x, z);
      if (d > EDGE_RANGE) continue;
      const lat = (x - P[k][0]) * nrm[k][0] + (z - P[k][1]) * nrm[k][1], side = lat > 0 ? 0 : 1;
      const off = Math.abs(lat) - hw[k * 2 + side];
      if (off < 0.5) continue; // on the road: not a rail of this road
      if (!(off >= meas[side][k])) meas[side][k] = off; // the nearest rail where two stand
    }
  }
  // 2. Fill gaps: short ones linearly, long ones easing to EDGE_TYPICAL (or a photo-checked wider offset).
  const step = L / N;
  const off = [new Float64Array(N), new Float64Array(N)], estimated = [new Uint8Array(N), new Uint8Array(N)];
  const wideAt = (side: number, s: number) => (EDGE_WIDE[ID] ?? []).find(([sd, a, b]) => (sd === "left" ? 0 : 1) === side && s >= a && s <= b)?.[3];
  for (const side of [0, 1]) {
    const m = meas[side], known = [...m.keys()].filter((k) => !Number.isNaN(m[k]));
    if (!known.length) throw new Error(`no mapped rail on side ${side}`);
    for (const k of known) off[side][k] = m[k];
    for (let i = 0; i < known.length; i++) {
      const a = known[i], b = known[(i + 1) % known.length], len = ((b - a + N) % N || N) - 1;
      if (len <= 0) continue;
      const span = (len + 1) * step;
      for (let j = 1; j <= len; j++) {
        const k = (a + j) % N, f = j / (len + 1);
        estimated[side][k] = 1;
        if (span <= EDGE_SHORT) { off[side][k] = m[a] + (m[b] - m[a]) * f; continue; }
        const base = wideAt(side, CD[k]) ?? EDGE_TYPICAL;
        const da = j * step, db = (len + 1 - j) * step;
        const ease = (t: number) => 0.5 - 0.5 * Math.cos(Math.PI * Math.min(1, t));
        const wa = 1 - ease(da / EDGE_BLEND), wb = 1 - ease(db / EDGE_BLEND);
        off[side][k] = base + (m[a] - base) * wa + (m[b] - base) * wb * (1 - wa);
      }
    }
  }
  const sm = off.map((o) => Float64Array.from(o, (_, k) => { let s = 0; for (let j = -EDGE_SMOOTH; j <= EDGE_SMOOTH; j++) s += o[(k + j + N) % N]; return s / (2 * EDGE_SMOOTH + 1); }));
  for (const [sd, a, b, o] of EDGE_FIXED[ID] ?? []) for (let k = 0; k < N; k++) if (CD[k] >= a && CD[k] <= b) sm[sd === "left" ? 0 : 1][k] = o;
  // 3. Openings: no rail within half the opening's width of its station.
  const open = [new Uint8Array(N), new Uint8Array(N)];
  for (const [sd, at, width] of EDGE_OPENINGS[ID] ?? []) {
    const side = sd === "left" ? 0 : 1;
    for (let k = 0; k < N; k++) { const ds = Math.abs(((CD[k] - at + L / 2) % L + L) % L - L / 2); if (ds <= width / 2) open[side][k] = 1; }
  }
  // 4. Lines: one per unbroken run per side, at centreline + normal x (half-width + offset).
  const out: Source[] = [];
  for (const side of [0, 1]) {
    const name = side ? "right" : "left", sgn = side ? -1 : 1;
    const start = open[side].indexOf(1) >= 0 ? open[side].indexOf(1) : 0;
    let run: number[] = [];
    const flush = () => {
      if (run.length >= 2) {
        const est = run.filter((k) => estimated[side][k]).length;
        out.push({ osm: 0, kind: "guard_rail", area: false, g: run.map((k) => { const d = hw[k * 2 + side] + sm[side][k]; return [P[k][0] + nrm[k][0] * d * sgn, P[k][1] + nrm[k][1] * d * sgn]; }),
          note: `edge rail ${name} ${Math.round(CD[run[0]])}-${Math.round(CD[run.at(-1)!])} m, ${Math.round(Math.min(...run.map((k) => sm[side][k])) * 10) / 10}-${Math.round(Math.max(...run.map((k) => sm[side][k])) * 10) / 10} m outside the road edge; ${Math.round((100 * est) / run.length)}% estimated (no mapped rail)` });
      }
      run = [];
    };
    for (let j = 0; j <= N; j++) { const k = (start + j) % N; if (open[side][k]) flush(); else run.push(k); }
    flush();
  }
  // 5. Photo-traced stretches replace the generated rail between the generated points nearest their ends.
  for (const t of EDGE_TRACED[ID] ?? []) {
    const near = (g: number[][], q: [number, number]) => g.reduce((b, p, i) => (Math.hypot(p[0] - q[0], p[1] - q[1]) < Math.hypot(g[b][0] - q[0], g[b][1] - q[1]) ? i : b), 0);
    const d = (g: number[][], i: number, q: [number, number]) => Math.hypot(g[i][0] - q[0], g[i][1] - q[1]);
    const line = out.find((l) => l.note.startsWith(`edge rail ${t.side} `) && d(l.g, near(l.g, t.pts[0]), t.pts[0]) < 15 && d(l.g, near(l.g, t.pts.at(-1)!), t.pts.at(-1)!) < 15);
    if (!line) throw new Error(`traced stretch "${t.note}": no ${t.side} rail passes within 15 m of both ends`);
    const a = near(line.g, t.pts[0]), b = near(line.g, t.pts.at(-1)!);
    if (b <= a) throw new Error(`traced stretch "${t.note}": its ends are in the wrong order`);
    // Join a few generated points (about 6 m) back from each end, so the rail turns onto the trace in
    // one diagonal instead of hooking past its first point.
    const JOIN = 3;
    line.g = [...line.g.slice(0, Math.max(0, a - JOIN)), ...t.pts, ...line.g.slice(Math.min(line.g.length, b + 1 + JOIN))];
    line.note += `; ${t.note}`;
    console.log(`traced: ${t.side} rail points ${a}-${b} replaced by ${t.pts.length} traced points`);
  }
  // Report: coverage as built, the estimated share, and candidate openings for the photo check.
  const est = [0, 1].map((s) => estimated[s].reduce((a, b) => a + b, 0) / N);
  console.log(`edge rails: ${out.length} lines; estimated (no mapped rail) left ${(100 * est[0]).toFixed(1)}%, right ${(100 * est[1]).toFixed(1)}%`);
  const longGaps: string[] = [];
  for (const side of [0, 1]) { let a = -1; for (let k = 0; k <= N; k++) { const e = k < N && estimated[side][k]; if (e && a < 0) a = k; if (!e && a >= 0) { if ((k - a) * step > EDGE_SHORT) longGaps.push(`${side ? "right" : "left"} ${Math.round(CD[a])}-${Math.round(CD[k - 1])} m`); a = -1; } } }
  console.log(`long gaps (eased to ${EDGE_TYPICAL} m): ${longGaps.length}: ${longGaps.join("; ")}`);
  // Distinct gaps: openings that overlap (a gate inside the T13 pit opening) make one gap in the rail.
  const gaps = open.reduce((n, o) => n + o.filter((v, k) => v && !o[(k - 1 + N) % N]).length, 0);
  edgeNote = `Generated (EM #827): one guard rail along each road edge the whole way round. Its distance outside the edge is that of the mapped OSM rails (the ${ways.length} ways listed for this circuit in scripts/bake-barriers.ts, within ${EDGE_RANGE} m of the centreline) where they stand; gaps up to ${EDGE_SHORT} m are interpolated, longer ones ease over ${EDGE_BLEND} m from each end to ${EDGE_TYPICAL} m (the lower quartile of the mapped distances) or to a wider distance where the aerial photo shows a run-off, then smoothed over ±${EDGE_SMOOTH} samples; where the photo shows a wall at a set distance from the edge (the T13 pit wall) it is held there. Each line's note gives the share of it so estimated. The rail breaks only at the ${(EDGE_OPENINGS[ID] ?? []).length} at-grade entrances listed in scripts/bake-barriers.ts, checked on the DOP20 photo (${gaps} distinct gaps, where entrances overlap).`;
  await Bun.write(`data/raw/edge-rails-${ID}-debug.json`, JSON.stringify({ meas: meas.map((m) => [...m]), off: sm.map((o) => [...o]), estimated: estimated.map((e) => [...e]), open: open.map((o) => [...o]) }));
  return out;
}

let edgeNote = "";
// Each line to bake: the mapped OSM ways, or (EDGE_RAILS) rails generated along both road edges.
type Source = { osm: number; kind: string; area: boolean; note: string; g: number[][] };
const mapped: Source[] = ways.map((w) => {
  const el = osm.elements.find((e: any) => e.id === w.id);
  if (!el) throw new Error(`way ${w.id} not returned`);
  return { osm: w.id, kind: el.tags.barrier, area: el.tags.area === "yes", note: w.note, g: el.geometry.map((p: any) => toXZ(p.lon, p.lat)) };
});
const sources: Source[] = EDGE_RAILS.has(ID) ? await edgeRails(mapped) : mapped;

const lines = [];
for (const w of sources) {
  const g = w.g;
  const pts: number[][] = [];
  for (let i = 0; i < g.length; i++) {
    if (i > 0) {
      const [ax, az] = g[i - 1], [bx, bz] = g[i], n = Math.ceil(Math.hypot(bx - ax, bz - az) / 2);
      for (let j = 1; j < n; j++) pts.push([ax + ((bx - ax) * j) / n, az + ((bz - az) * j) / n]);
    }
    pts.push(g[i]);
  }
  let fromRibbon = 0, missing = 0;
  const points = pts.map(([x, z]) => {
    let y = onRibbon(x, z);
    if (Number.isNaN(y)) y = onTerrain(x, z); else fromRibbon++;
    if (Number.isNaN(y)) missing++;
    return [+x.toFixed(2), +y.toFixed(2), +z.toFixed(2)];
  });
  if (missing) throw new Error(`way ${w.osm}: ${missing} points off the baked surface`);
  const kind = w.kind;
  const height = HEIGHT;
  let len = 0; for (let i = 1; i < g.length; i++) len += Math.hypot(g[i][0] - g[i - 1][0], g[i][1] - g[i - 1][1]);
  console.log(`${w.osm ? `way ${w.osm}` : "edge rail"} ${kind}: ${len.toFixed(0)} m, ${points.length} points (${fromRibbon} on the ribbon), ${height} m high`);
  // An area=yes way is the barrier's footprint (a closed ring), drawn as a solid block (EM #452).
  const road = roadRef(points, w.area);
  points.forEach((q, i) => q.push(+road.ref[i].toFixed(2)));
  console.log(`  road: follows ${road.from.toFixed(0)}-${road.to.toFixed(0)} m, ${road.switches} change(s) of leg`);
  lines.push({ osm: w.osm, kind, height, ...(w.area ? { area: true } : {}), note: w.note, points });
}
// What each circuit's ways were checked against, where it isn't the aerial photo.
const CHECKED_BY: Record<string, string> = {
  silverstone:
    "the Environment Agency's 1 m LIDAR (2019 first-return surface minus the 2022 composite ground model; Open Government Licence v3.0), as no open aerial photo covers the circuit",
};
const out = {
  meta: {
    source: "OpenStreetMap barrier ways (via Overpass API); © OpenStreetMap contributors, ODbL",
    osmBase: osm.osm3s.timestamp_osm_base,
    notes: [
      edgeNote || `Each line is one OSM way, confirmed by hand against ${CHECKED_BY[ID] ?? "the aerial photo"}; endpoints and gaps as mapped.`,
      "Points densified to at most 2 m: [x, y, z, road], local frame as the lap; y is the baked surface under the point (ribbon, else terrain), road the height of the road edge beside it (one stretch of the lap per line, smoothed).",
      "A line with area: true is a footprint (closed ring, area=yes in OSM): a solid block over it, not a strip along it.",
      `Every barrier's top is ${HEIGHT} m above the road beside it, kept 0.5-2 m above the ground under it (src/barriers.ts).`,
    ],
  },
  lines,
};
await Bun.write(`public/data/${ID}-barriers.json`, JSON.stringify(out));
console.log(`wrote public/data/${ID}-barriers.json: ${lines.length} lines`);
