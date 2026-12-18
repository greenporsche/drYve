// The circuit being driven, chosen by the page URL (?track=spa | nurburgring-gp | suzuka | monaco | silverstone | nordschleife; Spa by default).
// Its teaching data (turn names and stations, timing lines, road width and track limit) comes from
// public/data/<id>-circuit.json; its baked assets are public/data/<id>-*.json. Changing circuit
// reloads the page, so only one circuit's assets are ever loaded.
//
// The values below are live bindings: modules read them after loadCircuit() has filled them in.
import { SETTINGS } from './settings';

export interface Turn {
  n: number;
  name: string;
  in: number; // turn-in station (m along the baked lap)
  out: number; // exit station
}

export const CIRCUITS = [
  { id: 'spa', label: 'Spa-Francorchamps' },
  { id: 'nurburgring-gp', label: 'Nürburgring GP' },
  { id: 'suzuka', label: 'Suzuka' },
  { id: 'monaco', label: 'Monaco' },
  { id: 'silverstone', label: 'Silverstone' },
  { id: 'nordschleife', label: 'Nordschleife' },
  { id: 'marina-bay', label: 'Marina Bay' },
  { id: 'miami', label: 'Miami' },
];
const requested = SETTINGS.track;
export const CIRCUIT_ID = CIRCUITS.some((c) => c.id === requested) ? requested! : 'spa';
export const asset = (file: string) => `${SETTINGS.dataBase}${CIRCUIT_ID}-${file}`;
// A turn's midpoint station. A turn can run across the lap's seam (the Nordschleife's last turn,
// 20,803 -> 40 m at T13), so the midpoint wraps rather than landing halfway round the lap.
export const turnMid = (t: Turn, lapLength: number) => (t.out >= t.in ? (t.in + t.out) / 2 : ((t.in + t.out + lapLength) / 2) % lapLength);

export let CIRCUIT_NAME = '';
export let CIRCUIT_SHORT = ''; // short name for the tab title and picker
export let TURNS: Turn[] = [];
export let CONTROL_LINE = 0; // lap and sector timing
export let START_LINE = 0; // the grid forms up behind this line
export let SECTOR_LINES: number[] = []; // start of sectors 1, 2, 3
export let SECTORS_ESTIMATED = false; // sector lines are estimated thirds, not official points (said on the map credit)
export let CALLOUT_LEAD = 150; // m before turn-in that a turn's name appears
export let ROAD_WIDTH = 12; // m (assumption, per circuit)
export let TRACK_LIMIT = 7.2; // m from the centerline (car centre) before a lap is invalid
// Simulation speed planner's share of the lateral envelope on this circuit, when it differs from the
// car's (CarLimits.trackingMargin): a bigger reserve where quick direction changes need it (Suzuka).
export let SIM_TRACKING_MARGIN: number | undefined;
// Solid barriers along both road edges, where the circuit has them (Monaco): see src/barriers.ts.
// gaps: openings with no wall on one side between two stations (from > to runs through the line).
export interface Barriers { offset: number; height: number; widen?: { side: 'left' | 'right'; from: number; to: number; offset: number; taper: number }[]; gaps?: { side: 'left' | 'right'; from: number; to: number }[]; profile?: { left: number[]; right: number[] } }
export let BARRIERS: Barriers | null = null;
// The ribbon's shoulders are street (road grip), not grass, where the circuit says so (Monaco, PO #428).
export let PAVED_SHOULDERS = false;
// Real barrier lines near the circuit, where any are baked (F7: public/data/<id>-barriers.json): one per
// confirmed OSM barrier way, points [x, y, z] on the baked surface; see src/barriers.ts.
export interface BarrierLine { osm: number; kind: string; height: number; area?: boolean; points: [number, number, number, number][] } // [x, ground y, z, road y]
export let BARRIER_LINES: BarrierLine[] = [];

export async function loadCircuit() {
  const c = await (await fetch(asset('circuit.json'))).json();
  CIRCUIT_NAME = c.name;
  CIRCUIT_SHORT = c.short ?? c.name;
  TURNS = c.turns;
  CONTROL_LINE = c.controlLine;
  START_LINE = c.startLine;
  SECTOR_LINES = c.sectorLines;
  SECTORS_ESTIMATED = !!c.sectorsEstimated;
  CALLOUT_LEAD = c.calloutLead;
  ROAD_WIDTH = c.roadWidth;
  TRACK_LIMIT = c.trackLimit;
  SIM_TRACKING_MARGIN = c.simTrackingMargin;
  BARRIERS = c.barriers ?? null;
  PAVED_SHOULDERS = !!c.pavedShoulders;
  BARRIER_LINES = await fetch(asset('barriers.json')).then((r) => (r.ok ? r.json() : null)).then((b) => b?.lines ?? []).catch(() => []);
}
