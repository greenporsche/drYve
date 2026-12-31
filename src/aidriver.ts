// The AI ghost driver (F20): a trained network drives the ghost car, a command every physics step, from
// the ghost car's own state. One driver per circuit and driving mode: a network, a linear adjustment and
// offsets by the car's place on the lap. Nothing here reads the player's car, controls or records.
//
// MIRRORS the research code that trained and measured these drivers, and must give the same commands:
//   observe()  scripts/lib/corner.ts  makeCorner().observe
//   forward()  scripts/lib/mlp.ts     forward
//   adjust     scripts/lib/corner.ts  linear
//   places     scripts/lib/corner.ts  placed
//   the sum, the clamp and the pedal split   scripts/lib/circuit-worker.ts and corner.ts lesson()
// If either side changes, review both. scripts/ai-ghost-check.ts drives a lap with this module and stops
// unless every command equals the saved driver's.
import type { Track } from './surface';
import type { DrivingWorld } from './world';
import { CIRCUIT_ID, TRACK_LIMIT, asset } from './circuit';
import { SETTINGS } from './settings';
import { makeStation } from './station';

// The general driver of a driving mode (public/data/ai-<mode>.json): the same on every circuit.
export interface AiDriverBase {
  mode: string;
  network: { sizes: number[]; mean: number[]; spread: number[]; weights: number[] };
  adjust: number[]; // steer: one weight per input then a constant; then pedal the same
  // By circuit, the start of the ghost's laps from the line (scripts/ai-ghost-line.ts): where and how the
  // general driver crosses the control line at the end of its lap from the grid; and the same for the circuit's
  // specialist, only where the specialist is the one to drive laps from the line (it stayed clean from them).
  // `scale` (without a specialist pose): laps from the line start at the general driver's pose and are driven
  // with the specialist's offsets multiplied by it, where that stayed clean and the general driver alone did not.
  line?: Record<string, { general: LinePose; specialist?: LinePose; scale?: number }>;
}
export interface LinePose { pos: Vec; rot: Vec & { w: number }; lin: Vec; ang: Vec; steer: number }
type Vec = { x: number; y: number; z: number };
// A circuit's specialist on top of it (public/data/<circuit>-ai-<mode>.json): offsets by the car's place on the lap.
export interface AiDriverPlaces {
  circuit: string;
  mode: string;
  from: string;
  places: { weights: number[]; points: number; length: number }[]; // layers of place offsets, summed
  saved: { ticks: number; seconds: number }; // the saved driver's lap from the grid, for comparison
}

const NEAR = 20, FAR = 60, ROAD_ENDS = [0, 20, 40, 80, 120, 200, 300, 400];
const wrapA = (a: number) => Math.atan2(Math.sin(a), Math.cos(a));
const clamp = (x: number) => Math.max(-1, Math.min(1, Number.isFinite(x) ? x : 0));

export class AiDriver {
  private c: Float32Array | number[];
  private N: number;
  private STEP: number;
  private turned: Float64Array; // radians the centreline has turned, whichever way, up to each sample (two laps long)
  private station: ReturnType<typeof makeStation> | null = null;
  private w: Float64Array;

  // `local`: the circuit's specialist offsets; without them (null) the general driver drives as it is.
  constructor(private track: Track, readonly base: AiDriverBase, readonly local: AiDriverPlaces | null) {
    const c = (this.c = track.centerline.points), D = track.centerline.distance, N = (this.N = D.length);
    this.STEP = (track.centerline.length ?? D[N - 1]) / N;
    const heading = (j: number) => Math.atan2(c[((j + 2) % N) * 3] - c[((j + N - 2) % N) * 3], c[((j + 2) % N) * 3 + 2] - c[((j + N - 2) % N) * 3 + 2]);
    this.turned = new Float64Array(2 * N + 1);
    for (let j = 0; j < 2 * N; j++) this.turned[j + 1] = this.turned[j] + Math.abs(wrapA(heading(j + 1) - heading(j)));
    this.w = Float64Array.from(base.network.weights);
  }

  // What the driver is told, from the car as it is now (before the step its command is for).
  observe(dw: DrivingWorld): number[] {
    const { c, N, STEP, turned } = this, car = dw.car, b = car.body, i = dw.lap.index;
    const r = b.rotation(), p = b.translation(), lv = b.linvel();
    this.station ??= makeStation(this.track, dw.lap.length);
    const yaw = Math.atan2(2 * (r.w * r.y + r.x * r.z), 1 - 2 * (r.y * r.y + r.z * r.z));
    const fx = Math.sin(yaw), fz = Math.cos(yaw), lx = fz, lz = -fx; // car's forward and left, plan view
    const at = (k: number) => ((i + k) % N + N) % N;
    const a = at(-1), bb = at(1), road = Math.atan2(c[bb * 3] - c[a * 3], c[bb * 3 + 2] - c[a * 3 + 2]);
    const ahead = (m: number) => {
      const j = at(Math.round(m / STEP)), dx = c[j * 3] - p.x, dz = c[j * 3 + 2] - p.z;
      return Math.atan2(dx * lx + dz * lz, dx * fx + dz * fz);
    };
    const ox = p.x - c[i * 3], oz = p.z - c[i * 3 + 2];
    return [
      car.speed / 80, (lv.x * lx + lv.z * lz) / 10, b.angvel().y / 2, car.steer / 0.3,
      (ox * Math.cos(road) - oz * Math.sin(road)) / 5, wrapA(road - yaw), ahead(NEAR), ahead(FAR),
      Math.abs(ahead(NEAR)), Math.abs(ahead(FAR)), Math.abs(ahead(120)), Math.abs(ahead(200)),
      ...ROAD_ENDS.slice(1).map((e, k) => turned[i + Math.round(e / STEP)] - turned[i + Math.round(ROAD_ENDS[k] / STEP)]),
      TRACK_LIMIT / 5,
      this.station(i, p.x, p.z),
    ];
  }

  // The command for an observation: [steer -1 (right) .. +1 (left), pedal -1 (full brake) .. +1 (full throttle)].
  // The start of a lap from the line on the loaded circuit, and how much of the circuit's offsets drives it
  // (1 the specialist, 0 the general driver): the specialist where it is chosen for these laps and is here,
  // otherwise the general driver, with the offsets at `scale` where one is given.
  get line(): { pose: LinePose; scale: number } | null {
    const l = this.base.line?.[CIRCUIT_ID];
    return !l ? null : l.specialist && this.local ? { pose: l.specialist, scale: 1 } : { pose: l.general, scale: this.local ? l.scale ?? 0 : 0 };
  }
  // `scale`: the circuit's offsets multiplied by it; 0 leaves them out, so the mode's general driver drives.
  command(obs: number[], scale = 1): [number, number] {
    const { sizes, mean, spread } = this.base.network, w = this.w;
    let a = new Float64Array(sizes[0]);
    for (let i = 0; i < a.length; i++) a[i] = (obs[i] - mean[i]) / spread[i];
    let p = 0;
    for (let l = 1; l < sizes.length; l++) {
      const b = new Float64Array(sizes[l]);
      for (let j = 0; j < b.length; j++) {
        let z = 0;
        for (let i = 0; i < a.length; i++) z += w[p++] * a[i];
        b[j] = Math.tanh(z + w[p++]);
      }
      a = b;
    }
    const q = this.base.adjust, n = q.length / 2, d = [q[n - 1], q[2 * n - 1]];
    for (let i = 0; i < n - 1; i++) {
      d[0] += q[i] * obs[i];
      d[1] += q[n + i] * obs[i];
    }
    const layers = scale === 0 ? undefined : this.local?.places;
    if (!layers?.length) return [clamp(a[0] + d[0]), clamp(a[1] + d[1])]; // the general driver
    const station = obs[obs.length - 1];
    let sx = 0, sy = 0;
    for (let k = 0; k < layers.length; k++) {
      const { weights, points, length } = layers[k];
      const x = (((station % length) + length) % length) / (length / points), i = Math.floor(x) % points, j = (i + 1) % points;
      const t = x - Math.floor(x), e = (1 - Math.cos(Math.PI * t)) / 2; // eases from place i to place j
      const vx = weights[i] * (1 - e) + weights[j] * e, vy = weights[points + i] * (1 - e) + weights[points + j] * e;
      if (layers.length === 1) (sx = vx), (sy = vy);
      else (sx += vx), (sy += vy);
    }
    if (scale !== 1) (sx *= scale), (sy *= scale);
    return [clamp(a[0] + d[0] + sx), clamp(a[1] + d[1] + sy)];
  }

  // Write this step's command for the ghost car into its controls.
  drive(dw: DrivingWorld, cmd: { steer: number; throttle: number; brake: number }, scale = 1): [number, number] {
    const act = this.command(this.observe(dw), scale);
    cmd.steer = act[0];
    cmd.throttle = Math.max(0, act[1]);
    cmd.brake = Math.max(0, -act[1]);
    return act;
  }
}

// Where the shipped drivers are: the mode's general driver, and the circuit's offsets (read with asset()).
export const aiBaseUrl = (mode: string) => `${SETTINGS.dataBase}ai-${mode}.json`;
export const aiPlacesFile = (mode: string) => `ai-${mode}.json`;
// Fetch the driver for the loaded circuit and mode: the specialist when the circuit has one, otherwise the
// mode's general driver (PO #1749).
export async function loadAiDriver(track: Track, mode: string) {
  const base: AiDriverBase = await (await fetch(aiBaseUrl(mode))).json();
  let local: AiDriverPlaces | null = null;
  try {
    const r = await fetch(asset(aiPlacesFile(mode)));
    if (r.ok) local = await r.json();
  } catch { /* no specialist for this circuit: the general driver */ }
  if (local && (local.mode !== mode || !Array.isArray(local.places))) local = null;
  return new AiDriver(track, base, local);
}
