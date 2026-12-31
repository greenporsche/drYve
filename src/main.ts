import * as THREE from 'three/webgpu';
import RAPIER from '@dimforge/rapier3d-compat';
import { CSMShadowNode } from 'three/addons/csm/CSMShadowNode.js';
import { addRoadMarkings, loadTrack } from './surface';
import { CAR_LIMITS } from './car';
import { CAR, MODES } from './carconfig';
import { RacingLineGuide } from './guide';
import { bankedRoadY } from './raceline';
import { Minimap } from './minimap';
import { TURNS, CIRCUITS, CIRCUIT_ID, CIRCUIT_NAME, CIRCUIT_SHORT, SECTOR_LINES, SECTORS_ESTIMATED, asset, loadCircuit, turnMid } from './circuit';
import { addStartFinish, roadFrame } from './startline';
import { formatTime } from './lap';
import { ElevationStrip } from './elevation';
import { auto, input, releaseKeys } from './input';
import type { AutoState, Controls } from './controls';
import { LapRecorder, SAMPLE_STEPS, parseRecording, poseAt, type Recording } from './replay';
import { setupMenu, type MenuSettings } from './menu';
import { setupTouchDriving } from './touch';
import { hideNotice, showNotice } from './notice';
import { load, save } from './store';
import { Autopilot } from './autopilot';
import { type AiDriver, loadAiDriver } from './aidriver';
import { Engine } from './engine';
import { CarSound } from './sound';
import { TyreSmoke } from './smoke';
import { buildCoaster } from './coaster';
import { loadOrtho, addPhotoUVs } from './ortho';
import { buildTrees, buildBuildings, type SceneryData } from './scenery';
import { DrivingWorld, PHYSICS_DT, loadReferenceLine, TUNNEL_MATERIALS, CONCRETE_COLOR } from './world';

const CAMERAS = [
  { name: 'chase', offset: new THREE.Vector3(0, 3.2, -9), lookAhead: new THREE.Vector3(0, 1, 0), smoothing: 7.7, followPitch: true },
  { name: 'drone', offset: new THREE.Vector3(0, 38, -42), lookAhead: new THREE.Vector3(0, 0, 25), smoothing: 3, followPitch: false },
  // Nose: on the car just ahead of the halo, above the nose cone; rigid (no lag), pitches and rolls with it.
  { name: 'nose', offset: new THREE.Vector3(0, 0.5, 0.9), lookAhead: new THREE.Vector3(0, 0.3, 30), smoothing: Infinity, followPitch: true },
];
const STEERING_RATIO = 4; // steering-wheel turn per front-wheel angle, for the on-screen wheel only
// The car starts on pole, in the first painted grid box behind the start/finish line. (The old
// start, station 20, sat inside the Turn 19 left-hander, so holding throttle ran off the right side.)

async function start() {
  const [track] = await Promise.all([loadTrack(asset('lap.json')), RAPIER.init(), loadCircuit()]);
  // Circuit picker (in the pause menu): changing it reloads the page with ?track=<id> (only that circuit's assets load).
  document.title = `dryve · ${CIRCUIT_SHORT}`; // the tab names the site and the circuit being driven (EM #20833, PO #21141)
  const picker = document.getElementById('circuit') as HTMLSelectElement;
  for (const c of CIRCUITS) picker.add(new Option(c.label, c.id, false, c.id === CIRCUIT_ID));
  // Driving mode picker (Accessible / Simulation): reloads with the circuit kept; the circuit picker
  // keeps the mode. Either change restarts the session.
  const modePicker = document.getElementById('mode') as HTMLSelectElement;
  for (const m of MODES) modePicker.add(new Option(m.label, m.id, false, m.id === CAR.id));
  const reload = (track: string, mode: string) => (location.search = `?track=${track}&mode=${mode}`);
  picker.addEventListener('change', () => reload(picker.value, CAR.id));
  modePicker.addEventListener('change', () => reload(CIRCUIT_ID, modePicker.value));
  // Keys used on a HUD control stay with it, except Esc, which always opens the menu (PO #21244).
  // (The pickers sit in the menu, which keeps all its keys to itself.)
  const keepKeys = (e: KeyboardEvent) => { if (e.code !== 'Escape') e.stopPropagation(); };

  const renderer = new THREE.WebGPURenderer({ antialias: true });
  renderer.setPixelRatio(window.devicePixelRatio);
  renderer.setSize(window.innerWidth, window.innerHeight);
  renderer.shadowMap.enabled = true;
  document.body.appendChild(renderer.domElement);
  await renderer.init();
  const backend = (renderer.backend as { isWebGPUBackend?: boolean }).isWebGPUBackend ? 'WebGPU' : 'WebGL 2';

  const scene = new THREE.Scene();
  scene.background = new THREE.Color(0x87a9c9);
  scene.fog = new THREE.Fog(0x87a9c9, 250, 1200);
  const camera = new THREE.PerspectiveCamera(60, window.innerWidth / window.innerHeight, 0.1, 5000);

  scene.add(new THREE.HemisphereLight(0xdfeaff, 0x4a5a3a, 1.2));
  const sun = new THREE.DirectionalLight(0xffffff, 2.2);
  sun.castShadow = true;
  // Cascaded shadows (PO #900, #906): the view is cut into SHADOW_SPLITS bands from the camera out to
  // SHADOW_FAR, each with its own 2048 px shadow map fitted to that band, so shadows close to the car
  // stay sharp (about 3 cm a texel in the first band) while walls and bridges cast them right out to
  // SHADOW_FAR, fading out over the last band instead of stopping at a line. One fixed 80 m square
  // round the car used to cut them off about 40 m ahead, a shadow edge receding as the car approached.
  // The shadow cameras' depth covers the farthest band plus the CSM light margin.
  const SHADOW_FAR = 300, SHADOW_SPLITS = [25, 70, 150, SHADOW_FAR];
  sun.shadow.mapSize.set(2048, 2048);
  sun.shadow.camera.near = 1;
  sun.shadow.camera.far = 1200;
  const csm = new CSMShadowNode(sun, {
    cascades: SHADOW_SPLITS.length, maxFar: SHADOW_FAR, mode: 'custom', lightMargin: 200,
    customSplitsCallback: (_n: number, _near: number, far: number, breaks: number[]) => breaks.push(...SHADOW_SPLITS.map((d) => Math.min(1, d / far))),
  });
  csm.fade = true;
  sun.shadow.shadowNode = csm;
  scene.add(sun, sun.target);
  // The sun keeps one direction; it and its target follow the car only so that direction is defined.
  const SUN_OFFSET = new THREE.Vector3(-60, 120, 40);
  const aimSun = (carAt: THREE.Vector3) => {
    sun.position.copy(carAt).add(SUN_OFFSET);
    sun.target.position.copy(carAt);
  };

  // Everything drawn in the world (road, ground, kerbs, paint, grid, supports, guide, car) hangs from
  // one parent so the stilts view can stretch heights (H) with a single transform; physics and the
  // altitude readout stay in true metres.
  const drawn = new THREE.Group();
  scene.add(drawn);

  // The shared driving world (S5.2): road ribbon, surrounding ground and kerb colliders, the car and lap
  // timing, advanced in fixed steps by the same advance() the headless gym uses.
  const roadMat = new THREE.MeshStandardMaterial({ color: 0x55585e, roughness: 0.9 });
  const shoulderMat = new THREE.MeshStandardMaterial({ color: 0x5f7f4a, roughness: 1 });
  const apronMat = new THREE.MeshStandardMaterial({ color: 0x5f7f4a, roughness: 1 });
  const concreteMat = new THREE.MeshStandardMaterial({ color: CONCRETE_COLOR, roughness: 0.9 });
  const gridMat = new THREE.MeshStandardMaterial({ color: 0x587a45, roughness: 1 });
  const terrain = await loadTrack(asset('terrain.json')).catch(() => null);
  const dw = new DrivingWorld(drawn, track, terrain, input, { road: roadMat, shoulder: shoulderMat, apron: apronMat, grid: gridMat, concrete: concreteMat });
  const { world, car, ribbonMesh, terrainMesh, kerbs, spawn } = dw;
  const lapTracker = dw.lap;
  // The player's own best lap and sector times are kept in this browser, one record per circuit and
  // driving mode, so a reload or a reopened tab starts with them (PO #144, EM #147). Autopilot laps
  // can be on-screen bests but are not kept (PO #151). updateTiming saves changes.
  const recordKey = `dryve.best.${CIRCUIT_ID}.${CAR.id}`;
  let saved: { lap: number | null; sectors: (number | null)[] } | null = null;
  try { saved = JSON.parse(load(recordKey) ?? 'null'); } catch { /* unreadable record: start without one */ }
  if (saved) {
    lapTracker.bestLap = lapTracker.ownBestLap = saved.lap;
    lapTracker.bestSectors = [...saved.sectors];
    lapTracker.ownBestSectors = [...saved.sectors];
  }
  let savedRecord = JSON.stringify({ lap: lapTracker.ownBestLap, sectors: lapTracker.ownBestSectors });
  addRoadMarkings(drawn, track);
  // Aerial photo layer (O): the baked SPW orthophoto on the ground and the road shoulders; the road
  // itself stays grey. Off (and in the V view) the original materials come back, so the photo is not
  // drawn at all. Visual only: the colliders are unchanged.
  const ortho = await loadOrtho(renderer.getMaxAnisotropy(), asset('ortho.json')).catch(() => null);
  if (ortho) {
    addPhotoUVs(ribbonMesh, ortho.meta);
    if (terrainMesh) addPhotoUVs(terrainMesh, ortho.meta);
  }
  let photoOn = true;
  // Trees (T) and buildings (B): their own visual groups, from LiDAR heights and OSM footprints.
  const scenery: SceneryData | null = await fetch(asset('scenery.json')).then((r) => r.json()).catch(() => null);
  const trees = scenery?.trees.length ? buildTrees(scenery) : null; // none baked (Suzuka): the layer is unavailable
  const buildings = scenery ? buildBuildings(scenery) : null;
  if (trees) drawn.add(trees);
  if (buildings) drawn.add(buildings);
  let treesOn = true, buildingsOn = true;
  // Roller-coaster elevation view (V): floor at the lap's lowest point, coloured height supports.
  const coaster = buildCoaster(track);
  drawn.add(coaster.group);
  // Height exaggeration in the stilts view: y' = floor + k (y - floor), k = 1, 2 or 3 (H cycles).
  // The car is counter-scaled so it keeps its true size while riding the stretched road.
  const heightEl = document.getElementById('height')!;
  let heightK = 1;
  const applyLayers = () => {
    const photo = !!ortho && photoOn && !coaster.group.visible;
    // 2, 3: tunnel faces (unused elsewhere); 4: the Karussells' concrete, which like the road stays its own colour under the photo.
    ribbonMesh.material = [roadMat, photo ? ortho!.material : shoulderMat, ...TUNNEL_MATERIALS, concreteMat];
    if (terrainMesh) terrainMesh.material = photo ? [ortho!.material, ortho!.material] : [apronMat, gridMat];
    // The V view shows the bare track on stilts: scenery is hidden there and comes back as selected.
    if (trees) trees.visible = treesOn && !coaster.group.visible;
    if (buildings) buildings.visible = buildingsOn && !coaster.group.visible;
  };
  applyLayers();
  const applyHeight = () => {
    const k = coaster.group.visible ? heightK : 1;
    drawn.scale.y = k;
    drawn.position.y = coaster.floorY * (1 - k);
    heightEl.textContent = `STILTS VIEW · HEIGHT ×${heightK} · H to change`;
    heightEl.classList.toggle('on', coaster.group.visible);
  };
  const setStilts = (on: boolean) => {
    coaster.group.visible = on;
    if (terrainMesh) terrainMesh.visible = !on; // its collider stays, so driving is unchanged
    // See the whole height range: push the fog back while the view is on.
    (scene.fog as THREE.Fog).far = on ? 4000 : 1200;
  };
  // Scenery and stilts shortcuts; the pause menu changes the same state (see the menu's set below).
  window.addEventListener('keydown', (e) => {
    if (e.repeat) return;
    if (e.code === 'KeyO') photoOn = !photoOn;
    else if (e.code === 'KeyT') treesOn = !treesOn;
    else if (e.code === 'KeyB') buildingsOn = !buildingsOn;
    else if (e.code === 'KeyH' && coaster.group.visible) heightK = (heightK % 3) + 1;
    else if (e.code === 'KeyV') setStilts(!coaster.group.visible);
    else return;
    applyLayers();
    applyHeight();
  });
  addStartFinish(drawn, track);
  // The circuit's reference racing line, baked where one exists (Spa); otherwise computed once.
  const reference = await loadReferenceLine(track);
  const autopilot = new Autopilot(track, CAR_LIMITS, reference);
  // Racing-line guide on the road: the shared reference line (the same geometry at every level and in
  // both modes, PO #21026), coloured by its planned speeds at the current level's pace.
  const guide = new RacingLineGuide(autopilot.reference.x, autopilot.reference.y, autopilot.reference.z, (i, x, z) => bankedRoadY(track, i, x, z));
  drawn.add(guide.mesh);
  window.addEventListener('keydown', (e) => {
    if (e.code === 'KeyG' && !e.repeat) guide.mesh.visible = !guide.mesh.visible;
  });
  // Ghost car (F3, PO #178): a faded autopilot car to race against. It has its own driving world, so
  // it never touches the player's car, and its own autopilot state, so its level (1-6, set in the pause
  // menu) is separate from the player's P and 1-6 (EM #181, #187). It laps without stopping; R puts it
  // back on the grid with the player's car (PO #182). N or the menu turns it on, always from the grid,
  // and off. Built on first use: its world copies the colliders, and its autopilot reuses the same line.
  const ghostCmd: AutoState = { on: true, throttle: 0, brake: 0, steer: 0, level: 3 };
  const ghostControls: Controls = {
    get throttle() { return ghostCmd.throttle; },
    get brake() { return ghostCmd.brake; },
    get steer() { return ghostCmd.steer; },
    reverseKey: false,
    brakeOnly: false,
    get reset() { return ghostKind !== AI && input.reset; }, // the AI driver restarts with the player's car instead (below)
  };
  let ghost: { dw: DrivingWorld; autopilot: Autopilot } | null = null;
  let ghostOn = false;
  // Which ghost (F4, PO #209/#213): the bot above, or the player's best recorded lap replayed on the same
  // faded car (no physics, no autopilot: its pose comes from the recording each frame).
  // Or (F20, PO #1746) the AI driver: a trained network drives the same faded car in the ghost's own world, a
  // command every physics step from that car's own state. It races one lap from a standing start on the
  // grid and is then put away; R (the player's reset) starts it again with the player. It is the circuit's
  // specialist where one is shipped for this mode, otherwise the mode's general driver (PO #1749).
  const BOT = 0, BEST_LAP = 1, AI = 2;
  let ghostKind = BOT;
  let ai: AiDriver | null = null, aiAsked = false, aiDone = false;
  // The lap being driven started at the line, not on the grid (PO #1771), and how much of the circuit's
  // offsets drives it (1 the specialist, 0 the mode's general driver): AiDriver.line, from what stayed clean from
  // the line at every speed tried (research/ai-ghost/line-starts.json).
  let aiLine = false, aiScale = 1;
  let aiLineStart: { speed: number; playerTick: number } | null = null; // the latest start at the line, for checks
  // Put the AI ghost on the grid for a standing start (its driver is fetched on first use).
  const startAi = () => {
    if (!ghost) return;
    if (!ai) {
      if (!aiAsked) {
        aiAsked = true;
        loadAiDriver(track, CAR.id).then((d) => { ai = d; if (ghostOn && ghostKind === AI) startAi(); });
      }
      return;
    }
    // A new driving world each time, as on first use: nothing is left of the lap before (its place on the lap,
    // its speed, its lap time), so the first thing the driver sees is the grid, and the lap is the one checked.
    Object.assign(ghostCmd, { steer: 0, throttle: 0, brake: 0 });
    newGhostWorld();
    ghost.dw.lap.armStandingStart();
    aiDone = aiLine = false;
    aiScale = 1;
  };
  // Start the AI ghost's next lap at the control line, at `speed` m/s: the general driver's own pose and
  // direction over the line with its speed set to the player's, in a new driving world (one is kept ready, so
  // the game does not pause to build it).
  const startAiLine = (speed: number) => {
    const from = ai?.line;
    if (!ghost || !from) return;
    const at = from.pose;
    const own = Math.hypot(at.lin.x, at.lin.y, at.lin.z), f = speed / own, by = (v: { x: number; y: number; z: number }) => ({ x: v.x * f, y: v.y * f, z: v.z * f });
    Object.assign(ghostCmd, { steer: 0, throttle: 0, brake: 0 });
    newGhostWorld();
    ghost.dw.car.launch(at.pos, at.rot, by(at.lin), by(at.ang), at.steer);
    ghost.dw.lap.startFlying(at.pos.x, at.pos.z, ghost.dw.time);
    aiDone = false;
    aiLine = true;
    aiScale = from.scale;
    aiLineStart = { speed, playerTick: dw.tick };
  };
  // The fastest clean lap the player has driven here (from the grid or flying, PO #229), kept per circuit
  // and driving mode with its lap time (EM #217). It is compared only with itself, not with the BEST
  // time, so a BEST kept from before recordings existed never blocks one (PM #216).
  const replayKey = `dryve.replay.${CIRCUIT_ID}.${CAR.id}`;
  let bestRun: Recording | null = parseRecording(load(replayKey));
  const recorder = new LapRecorder();
  const replayPos = new THREE.Vector3(), replayQuat = new THREE.Quaternion();
  // The replay time and recording at the last frame drawn, for turning the wheels: a replay that starts
  // again (the ghost turned on, Bot switched to My best lap, a new recording) turns them from rest, never
  // across a stale interval (EM #232).
  let replayT = 0;
  let replayFrom: Recording | null = null;
  // The ghost's driving world, built on first use and again for each AI lap (the old one is let go).
  // Its surfaces go into a group that is never drawn; only its car joins the scene.
  const buildGhostWorld = () => {
    const gdw = new DrivingWorld(new THREE.Group(), track, terrain, ghostControls);
    gdw.car.fade(0.35);
    gdw.car.group.visible = false; // shown by the frame loop once it has a place
    return gdw;
  };
  // The world for the AI's next lap, built a few seconds into the current one.
  let spare: DrivingWorld | null = null, spareAfter = 0;
  function newGhostWorld() {
    if (ghost) { drawn.remove(ghost.dw.car.group); ghost.dw.free(); }
    const gdw = spare ?? buildGhostWorld();
    spare = null;
    spareAfter = performance.now() + 3000;
    drawn.add(gdw.car.group);
    ghost = { dw: gdw, autopilot: ghost?.autopilot ?? new Autopilot(track, CAR_LIMITS, reference ?? autopilot.reference.n, ghostCmd) };
  }
  const setGhost = (on: boolean) => {
    if (on === ghostOn) return;
    ghostOn = on;
    if (on && !ghost) newGhostWorld();
    else if (on && ghostKind === BOT) ghost!.dw.car.reset();
    if (on && ghostKind === AI) startAi();
  };
  // Switching to the bot while the ghost is on starts it from the grid, as turning it on does.
  const setGhostKind = (kind: number) => {
    if (kind === ghostKind) return;
    ghostKind = kind;
    if (ghostOn && kind === BOT) ghost!.dw.car.reset();
    if (ghostOn && kind === AI) startAi();
  };
  window.addEventListener('keydown', (e) => {
    if (e.code === 'KeyN' && !e.repeat) setGhost(!ghostOn);
  });
  const autoEl = document.getElementById('auto')!;
  const autoLevelEl = document.getElementById('auto-level')!;
  // Touch screens have no P key: a button starts and stops the autopilot (shown only on touch-first devices).
  // Like the pickers, its keys don't also reach the driving keys; a tap or click drops focus.
  const autoBtn = document.getElementById('auto-btn') as HTMLButtonElement;
  autoBtn.addEventListener('keydown', keepKeys);
  autoBtn.addEventListener('click', (e) => {
    auto.on = !auto.on;
    if ((e as MouseEvent).detail > 0) autoBtn.blur();
  });
  let autoShown: boolean | null = null;
  const sim = { auto, car, world, dw, backend, track, lap: lapTracker, camera, frameDt: 0, engine: null as unknown, autopilot, guide, terrainHandle: terrainMesh?.userData.colliderHandle as number | undefined };
  (window as unknown as { __sim: object }).__sim = sim;
  Object.assign(sim, { setGhost, setGhostKind, ghostCmd });
  Object.defineProperty(sim, 'ghost', { get: () => (ghostOn ? ghost : null) });
  Object.defineProperty(sim, 'ghostKind', { get: () => ghostKind });
  // For checks (F20): the AI ghost's lap from the grid through this same code, its fixed steps run without
  // waiting for frames. It starts the lap afresh, as R does.
  Object.assign(sim, { aiGhostLap: async (limit = 60 * 120 * 12) => {
    setGhostKind(AI);
    setGhost(true);
    while (!ai) await new Promise((ok) => setTimeout(ok, 50));
    startAi();
    const g = ghost!, first = ai.observe(g.dw);
    let steps = 0;
    while (!aiDone && steps++ < limit) {
      ai.drive(g.dw, ghostCmd);
      g.dw.advance();
      if (g.dw.lap.completed > 0) aiDone = true;
    }
    const l = g.dw.lap;
    return { circuit: CIRCUIT_ID, mode: CAR.id, source: ai.local?.from ?? 'general driver', finished: l.completed > 0, valid: l.completed > 0 && !l.lastInvalid, lapTime: l.lastLap, lapTicks: l.lastLap === null ? null : Math.round(l.lastLap * 120), savedLapTicks: ai.local?.saved.ticks ?? null, ghostTicks: g.dw.tick, station: l.station, firstObservation: first };
  } });
  // The same for a lap from the line at `speed` m/s (PO #1771).
  Object.assign(sim, { aiGhostLineLap: async (speed: number, limit = 60 * 120 * 12) => {
    setGhostKind(AI);
    setGhost(true);
    while (!ai) await new Promise((ok) => setTimeout(ok, 50));
    startAiLine(speed);
    const g = ghost!, first = ai.observe(g.dw), v = g.dw.car.body.linvel(), firstState = { tick: g.dw.tick, speed: Math.hypot(v.x, v.y, v.z), station: g.dw.lap.station, lap: g.dw.lap.lap, lapStart: g.dw.lap.lapStart };
    let steps = 0;
    while (!aiDone && steps++ < limit) {
      ai.drive(g.dw, ghostCmd, aiScale);
      g.dw.advance();
      if (g.dw.lap.completed > 0) aiDone = true;
    }
    const l = g.dw.lap;
    return { circuit: CIRCUIT_ID, mode: CAR.id, line: aiLine, driver: aiScale === 0 ? 'general' : aiScale === 1 ? 'specialist' : `specialist offsets x ${aiScale}`, launchSpeed: firstState.speed, speed, finished: l.completed > 0, valid: l.completed > 0 && !l.lastInvalid, lapTicks: l.lastLap === null ? null : Math.round(l.lastLap * 120), ghostTicks: g.dw.tick, station: l.station, firstState, firstObservedSpeed: first[0] * 80 };
  } });
  Object.defineProperty(sim, 'aiGhost', { get: () => ({ ready: !!ai, line: aiLine, scale: aiScale, lineStart: aiLineStart, spare: !!spare, specialist: ai ? ai.local?.from ?? null : undefined, done: aiDone, lapTime: ghost?.dw.lap.lastLap ?? null, valid: ghost ? !ghost.dw.lap.lastInvalid : null, saved: ai?.local?.saved ?? null }) });
  Object.defineProperty(sim, 'bestRun', { get: () => bestRun });

  const lowestY = Math.min(...track.centerline.points.filter((_, i) => i % 3 === 1));
  const originH = track.meta.localOrigin.height;

  const speedEl = document.getElementById('speed')!;
  // Speed in the player's units (PO #845): mph where the browser's region drives in miles per hour
  // (the US and its territories, the UK, Liberia), km/h everywhere else.
  const MPH_REGIONS = new Set(['US', 'PR', 'GU', 'VI', 'AS', 'MP', 'GB', 'LR']);
  const region = (() => { try { return new Intl.Locale(navigator.language).maximize().region; } catch { return undefined; } })();
  const mph = !!region && MPH_REGIONS.has(region);
  const SPEED_FACTOR = mph ? 2.2369363 : 3.6; // from m/s
  document.getElementById('speed-unit')!.textContent = mph ? 'MPH' : 'KM/H';
  // ABS light (S1.26, PO #21345/#21348, EM #21349): Accessible has ABS, shown idle, and lit while any
  // braked wheel is held by it (the car's absActive, at any physics step this frame, held 100 ms so a
  // brief intervention is seen); Simulation has none and says so.
  const absEl = document.getElementById('abs')!;
  if (!CAR.abs) (absEl.dataset.state = 'off'), (absEl.textContent = 'ABS OFF');
  let absUntil = 0;
  const fpsEl = document.getElementById('fps')!;
  const suspEls = [...document.querySelectorAll<HTMLElement>('.susp i')];
  const strip = new ElevationStrip(document.getElementById('elevation') as HTMLCanvasElement, track);
  // The strip fills whatever width the middle of the bar has (wide monitors included).
  const stripCell = document.querySelector<HTMLElement>('#bar .strip')!;
  const fitStrip = () => strip.layout(stripCell.clientWidth - 32);
  new ResizeObserver(fitStrip).observe(stripCell);
  fitStrip();
  const lapEl = document.getElementById('lap')!;
  const lapTimeEl = document.getElementById('laptime')!;
  const lastEl = document.getElementById('last')!;
  const bestEl = document.getElementById('best')!;
  const sectorEls = [1, 2, 3].map((k) => document.getElementById(`s${k}`)!);
  // The driving mode beside the ABS light (S1.25, S1.28; PO #21342/#21345/#21386): times and saved bests
  // are per mode. Short word on screen, full name for assistive tech.
  const modeBadge = document.getElementById('mode-badge')!;
  modeBadge.dataset.mode = CAR.id;
  modeBadge.setAttribute('aria-label', `Driving mode: ${CAR.label}`);
  document.getElementById('mode-word')!.textContent = CAR.id === 'accessible' ? 'ACC' : 'SIM';
  const turnEl = document.getElementById('turn')!;
  const turnNEl = document.getElementById('turn-n')!;
  const turnNameEl = document.getElementById('turn-name')!;
  const throttleEl = document.getElementById('throttle')!;
  const wheelEl = document.getElementById('wheel')!;
  // Steering-wheel display: gear, 15 rev lights along the top edge (5 green, 5 red, 5 blue),
  // and the shift paddles, all driven by one virtual engine/shift state.
  const engine = new Engine();
  sim.engine = engine;
  const sound = new CarSound();
  const smoke = new TyreSmoke();
  drawn.add(smoke.mesh);
  // G-meter: a circle with rings every 2 g out to 6 g; the dot is the sustained load (cornering left/right,
  // accelerating up / braking down), the faint dot the instantaneous one (kerbs and bumps show there).
  const gCanvas = document.getElementById('gmeter') as HTMLCanvasElement;
  const gCtx = gCanvas.getContext('2d')!;
  const gLatEl = document.getElementById('g-lat')!, gLonEl = document.getElementById('g-lon')!;
  const drawG = () => {
    const dpr = window.devicePixelRatio || 1, S = 88;
    if (gCanvas.width !== S * dpr) (gCanvas.width = S * dpr), (gCanvas.height = S * dpr);
    const c = gCtx, r = S / 2 - 2, scale = r / 6;
    c.setTransform(dpr, 0, 0, dpr, 0, 0);
    c.clearRect(0, 0, S, S);
    c.strokeStyle = 'rgba(255,255,255,0.14)';
    for (const g of [2, 4, 6]) (c.beginPath(), c.arc(S / 2, S / 2, g * scale, 0, Math.PI * 2), c.stroke());
    c.beginPath(); c.moveTo(S / 2, 2); c.lineTo(S / 2, S - 2); c.moveTo(2, S / 2); c.lineTo(S - 2, S / 2); c.stroke();
    const dot = (lat: number, lon: number, rad: number, fill: string) => {
      // Past the 6 g ring the marker sits on the rim in the same direction (EM #20800); the numbers
      // keep the true values.
      let px = -lat * scale, py = -lon * scale;
      const len = Math.hypot(px, py), max = r - rad;
      if (len > max) (px *= max / len), (py *= max / len);
      const x = S / 2 + px, y = S / 2 + py;
      c.fillStyle = fill; c.beginPath(); c.arc(x, y, rad, 0, Math.PI * 2); c.fill();
    };
    dot(car.gRaw.lat, car.gRaw.lon, 2.5, 'rgba(255,255,255,0.35)');
    dot(car.g.lat, car.g.lon, 4.5, car.g.lon < -1 ? '#ff4d4d' : '#ffd23f');
    gLatEl.textContent = Math.abs(car.g.lat).toFixed(1);
    gLonEl.textContent = (car.g.lon >= 0 ? '+' : '−') + Math.abs(car.g.lon).toFixed(1);
  };
  (sim as { sound?: CarSound }).sound = sound;
  const gearEl = document.getElementById('gear')!;
  const paddleUpEl = document.getElementById('paddle-up')!;
  const paddleDownEl = document.getElementById('paddle-down')!;
  const REV_COLOURS = ['#2bd46a', '#ff3b30', '#3b8bff'];
  const revEls = Array.from({ length: 15 }, (_, i) => {
    const c = document.createElementNS('http://www.w3.org/2000/svg', 'circle');
    c.setAttribute('cx', String(-28 + i * 4));
    c.setAttribute('cy', '-26');
    c.setAttribute('r', '1.7');
    document.getElementById('revs')!.appendChild(c);
    return c;
  });
  const steerDegEl = document.getElementById('steer-deg')!;
  const brakeEl = document.getElementById('brake')!;
  let shownTurn = -1;
  // Where each turn's label hangs in the scene: 4 m above the road at the turn's midpoint.
  const turnAnchors = new Map(
    TURNS.map((t) => {
      const dist = track.centerline.distance, mid = turnMid(t, track.centerline.length ?? dist[dist.length - 1]);
      const i = Math.max(0, dist.findIndex((d) => d >= mid));
      const c = track.centerline.points;
      return [t.n, new THREE.Vector3(c[i * 3], c[i * 3 + 1] + 4, c[i * 3 + 2])];
    }),
  );
  const projected = new THREE.Vector3();
  // The map shows the three timing sectors from the same stations the lap timing uses (S10.2).
  const minimap = new Minimap(document.getElementById('map') as HTMLCanvasElement, track.centerline.points, track.centerline.closed, {
    distance: track.centerline.distance,
    lines: SECTOR_LINES,
    length: track.centerline.length ?? track.centerline.distance[track.centerline.distance.length - 1],
    estimated: SECTORS_ESTIMATED,
  });
  // The full credit also sits in the pause menu, where it wraps instead of being cut off (S1.27: phones in
  // landscape show no credit line on the HUD).
  document.getElementById('credit')!.textContent = document.getElementById('menu-credit')!.textContent =
    // An estimated sector split leads the credit so it is never cut off (EM #21297); the map also says so.
    (SECTORS_ESTIMATED ? 'Sectors: estimated thirds · ' : '') +
    `${track.meta.name} · Elevation: ${track.meta.elevationSource.attribution} (${track.meta.elevationSource.license}) · ` +
    `Track centerline: © OpenStreetMap contributors (ODbL) · Camber: flat, estimated` +
    (ortho ? ` · ${ortho.meta.source.attribution}` : '') +
    (scenery ? ` · Trees/buildings: ${scenery.meta.sources.heights}, footprints © OpenStreetMap contributors (ODbL)` : '');
  document.getElementById('backend')!.textContent = `Renderer: ${backend}`;

  window.addEventListener('resize', () => {
    camera.aspect = window.innerWidth / window.innerHeight;
    camera.updateProjectionMatrix();
    if (csm.camera) csm.updateFrustums(); // the shadow bands follow the view's new shape
    renderer.setSize(window.innerWidth, window.innerHeight);
  });

  // Start the chase camera already behind the car, not inside it.
  const camPos = new THREE.Vector3(0, 3.2, -9).applyAxisAngle(new THREE.Vector3(0, 1, 0), spawn.yaw).add(spawn.pos);
  const camTarget = new THREE.Vector3();
  const tmp = new THREE.Vector3();
  const drawnCar = new THREE.Vector3();
  let acc = 0;
  let seenResets = 0;
  let cameraMode = 0;
  let seenCamera = 0;
  window.addEventListener('keydown', (e) => {
    if (e.code === 'KeyC' && !e.repeat) cameraMode = (cameraMode + 1) % CAMERAS.length;
  });
  // Pause menu (S1.21; Esc pause, PO #21244): while it is open, physics, lap timing, tyre smoke and
  // sound stop and the view stays drawn behind it. Its settings go through the same state and helpers
  // as the shortcut keys; held keys are let go on the way in and out, so none carries across.
  let paused = false;
  let pausedAt = 0; // the clock the wheel display and guide animate by stops here while paused
  document.getElementById('menu-circuit')!.textContent = `${CIRCUIT_NAME} · ${CAR.label}`;
  const getSettings = (): MenuSettings => ({
    photo: photoOn, trees: treesOn, buildings: buildingsOn, line: guide.mesh.visible, camera: cameraMode,
    stilts: coaster.group.visible, height: heightK, sound: !sound.muted, level: auto.level,
    ghost: ghostOn, ghostLevel: ghostCmd.level, ghostKind,
  });
  const setSettings = (s: Partial<MenuSettings>) => {
    if (s.photo !== undefined) photoOn = s.photo;
    if (s.trees !== undefined) treesOn = s.trees;
    if (s.buildings !== undefined) buildingsOn = s.buildings;
    if (s.line !== undefined) guide.mesh.visible = s.line;
    if (s.camera !== undefined) cameraMode = s.camera;
    if (s.stilts !== undefined) setStilts(s.stilts);
    if (s.height !== undefined) heightK = s.height;
    if (s.sound !== undefined) sound.setMuted(!s.sound);
    if (s.level !== undefined) auto.level = s.level;
    if (s.ghost !== undefined) setGhost(s.ghost);
    if (s.ghostLevel !== undefined) ghostCmd.level = s.ghostLevel;
    if (s.ghostKind !== undefined) setGhostKind(s.ghostKind);
    applyLayers();
    applyHeight();
  };
  // Remembered settings (S1.24, PO #21330): view, camera, stilts height, sound and autopilot aggression
  // are kept in this browser for every circuit and restored here; anything missing or out of range keeps
  // its default. The elevation view itself is not kept: each drive starts on the road. Nor is the ghost
  // car (F3): each drive starts without one, but its level and kind (bot or best lap, F4) are kept.
  const SETTINGS_KEY = 'dryve.settings';
  {
    let kept: Record<string, unknown> = {};
    try { kept = JSON.parse(load(SETTINGS_KEY) ?? '{}') ?? {}; } catch { /* unreadable: defaults */ }
    const restore: Partial<MenuSettings> = {};
    for (const k of ['photo', 'trees', 'buildings', 'line', 'sound'] as const) if (typeof kept[k] === 'boolean') restore[k] = kept[k] as boolean;
    const int = (v: unknown, lo: number, hi: number) => (Number.isInteger(v) && (v as number) >= lo && (v as number) <= hi ? (v as number) : undefined);
    restore.camera = int(kept.camera, 0, CAMERAS.length - 1);
    restore.height = int(kept.height, 1, 3);
    restore.level = int(kept.level, 1, 5);
    restore.ghostLevel = int(kept.ghostLevel, 1, 6);
    restore.ghostKind = int(kept.ghostKind, BOT, AI);
    setSettings(restore);
  }
  const persistSettings = () => {
    const { stilts: _, ghost: __, ...kept } = getSettings();
    save(SETTINGS_KEY, JSON.stringify(kept));
  };
  const releaseTouch = setupTouchDriving();
  const menu = setupMenu({
    get: getSettings,
    set: (s) => (setSettings(s), persistSettings()),
    available: { photo: !!ortho, trees: !!trees, buildings: !!buildings },
    hasBestLap: () => bestRun !== null,
    onOpenChange: (open) => {
      if (open) hideNotice();
      paused = open;
      pausedAt = performance.now();
      releaseKeys();
      releaseTouch();
      sound.setPaused(open);
    },
  });
  Object.defineProperty(sim, 'paused', { get: () => paused });
  // First drive in this browser (S1.22, PO #21330/#21331): the HUD no longer lists the keys, so a short
  // notice gives the driving keys and the menu, then fades. Touch screens get the thumb controls (S1.27)
  // in landscape, and the menu button.
  // Shortcut confirmations (S1.23, PO #21330): each settings key says what it just did, briefly, in the
  // notice line. This listener is registered after the ones that change the state, so it reads the new
  // value. Keys pressed in the menu never get here (the menu keeps them), and menu changes need no notice.
  const onOff = (name: string, on: boolean) => `${name} ${on ? 'on' : 'off'}`;
  const shortcutText: Record<string, () => string> = {
    KeyO: () => (ortho ? onOff('Aerial photo', photoOn) : 'No aerial photo for this circuit'),
    KeyT: () => (trees ? onOff('Trees', treesOn) : 'No trees for this circuit'),
    KeyB: () => (buildings ? onOff('Buildings', buildingsOn) : 'No buildings for this circuit'),
    KeyG: () => onOff('Racing line', guide.mesh.visible),
    KeyC: () => `Camera: ${CAMERAS[cameraMode].name}`,
    KeyV: () => onOff('Elevation view', coaster.group.visible),
    KeyH: () => (coaster.group.visible ? `Height ×${heightK}` : 'Height works in the elevation view: press V'),
    KeyM: () => onOff('Sound', !sound.muted),
    KeyN: () =>
      !ghostOn ? 'Ghost car off'
      : ghostKind === BOT ? `Ghost car on · level ${ghostCmd.level}`
      : ghostKind === AI ? (aiDone ? 'Ghost car on · AI driver waiting at the line' : 'Ghost car on · AI driver')
      : bestRun ? `Ghost car on · your best lap ${formatTime(bestRun.lap)}`
      : 'Ghost car on · drive a clean lap to record your best',
    Digit1: () => 'Autopilot aggression 1', Digit2: () => 'Autopilot aggression 2', Digit3: () => 'Autopilot aggression 3',
    Digit4: () => 'Autopilot aggression 4', Digit5: () => 'Autopilot aggression 5',
  };
  window.addEventListener('keydown', (e) => {
    const text = !e.repeat && shortcutText[e.code];
    if (text) (showNotice(text(), 1500), persistSettings());
  });
  const HINT_KEY = 'dryve.hint.seen';
  if (!load(HINT_KEY)) {
    const touch = matchMedia('(hover: none) and (pointer: coarse)').matches;
    showNotice(
      touch
        ? matchMedia('(orientation: landscape)').matches
          ? 'Left thumb steers · right thumb brake and gas · <kbd><span aria-hidden="true">☰</span><span class="sr">Menu</span></kbd> settings'
          : 'Tap <kbd><span aria-hidden="true">☰</span><span class="sr">Menu</span></kbd> for settings'
        : // a narrow screen wraps the notice between groups, never inside a group of keys (EM #21336)
          '<span><kbd>W</kbd><kbd>A</kbd><kbd>S</kbd><kbd>D</kbd></span> or <span><kbd>←</kbd><kbd>↑</kbd><kbd>↓</kbd><kbd>→</kbd></span> to drive · <span><kbd>Space</kbd> brake</span> · <span><kbd>Esc</kbd> menu</span>',
      8000,
    );
    save(HINT_KEY, '1');
  }
  let lapResets = 0;
  let frameDt = 1 / 60;
  let last = performance.now();
  let fpsFrames = 0;
  let fpsSince = last;

  function updateTiming() {
    const lt = lapTracker;
    lapEl.textContent = lt.lap > 0 ? (lt.invalid ? `LAP ${lt.lap} · INVALID` : `LAP ${lt.lap}`) : 'OUT LAP';
    lapTimeEl.textContent = lt.lap > 0 ? formatTime(dw.time - lt.lapStart) : '–';
    lastEl.textContent = lt.lastLap === null ? '–' : `${formatTime(lt.lastLap)}${lt.lastInvalid ? ' ✕' : ''}`;
    bestEl.textContent = formatTime(lt.bestLap);
    const record = JSON.stringify({ lap: lt.ownBestLap, sectors: lt.ownBestSectors });
    if (record !== savedRecord) save(recordKey, (savedRecord = record));
    sectorEls.forEach((el, k) => {
      // This lap's completed sectors; the running one live; later ones show last lap's time, or the
      // saved best before this session has completed a lap.
      const done = lt.lap > 0 && k < lt.sector ? lt.current[k] : null;
      const live = lt.lap > 0 && k === lt.sector;
      const shown = done ?? (live ? dw.time - lt.sectorStart : lt.last[k] ?? lt.bestSectors[k]);
      const isBest = shown !== null && !live && shown === lt.bestSectors[k];
      el.className = `sector ${live ? 'live' : shown === null ? '' : isBest ? 'best' : 'slower'}`;
      el.querySelector('span')!.textContent = formatTime(shown);
    });
  }

  renderer.setAnimationLoop(() => {
    const now = performance.now();
    frameDt = Math.min(0.1, (now - last) / 1000);
    sim.frameDt = frameDt;
    acc += frameDt;
    last = now;
    // Frames per second, averaged over half a second so the number is readable.
    fpsFrames++;
    if (now - fpsSince >= 500) {
      fpsEl.textContent = `${Math.round((fpsFrames * 1000) / (now - fpsSince))} FPS`;
      fpsFrames = 0;
      fpsSince = now;
    }
    autoEl.classList.toggle('on', auto.on);
    if (auto.on !== autoShown) {
      autoShown = auto.on;
      autoBtn.textContent = auto.on ? 'Stop autopilot' : 'Start autopilot';
      autoBtn.setAttribute('aria-pressed', String(auto.on));
    }
    autoLevelEl.textContent = String(auto.level);
    // One fixed-step simulation loop owns physics time. The autopilot (when engaged) sets its
    // inputs at each step, through the same throttle/brake/steer path as the keyboard.
    menu.settle(); // the menu may have closed natively (Esc) since the last frame
    if (paused) acc = 0; // no steps while paused, and none owed on resume
    while (acc >= PHYSICS_DT) {
      if (auto.on) lapTracker.assisted = true; // an autopilot lap is not kept as the player's best (PO #151)
      autopilot.drive(car, lapTracker, PHYSICS_DT);
      // Best-lap recording (F4): whether the lap in progress can be kept is read before the step, since
      // crossing the line clears the tracker's flags (EM #217): a lap the player drove, from the grid or
      // flying (PO #229).
      const finished = lapTracker.completed, lapStart = lapTracker.lapStart, lapNo = lapTracker.lap, crossings = lapTracker.crossings;
      const keepable = !lapTracker.assisted;
      dw.advance();
      {
        const p = car.body.translation(), q = car.body.rotation();
        if (lapTracker.completed !== finished) {
          // A lap finished at this step: its recording ends on the line. Kept if it was clean and is the
          // fastest recorded here.
          recorder.sample(lapTracker.lastLap!, p, q, lapTracker.station);
          if (keepable && !lapTracker.lastInvalid && (!bestRun || lapTracker.lastLap! < bestRun.lap)) {
            bestRun = recorder.take(lapTracker.lastLap!);
            save(replayKey, JSON.stringify(bestRun));
          }
        }
        // A new lap (or none, after a reset) starts a new recording, from its first step on the line.
        if (lapTracker.lapStart !== lapStart || lapTracker.lap !== lapNo) recorder.reset();
        if (lapTracker.lap > 0 && (recorder.empty || dw.tick % SAMPLE_STEPS === 0)) recorder.sample(dw.time - lapTracker.lapStart, p, q, lapTracker.station);
      }
      if (ghost && ghostOn && ghostKind === BOT) {
        ghost.autopilot.drive(ghost.dw.car, ghost.dw.lap, PHYSICS_DT);
        ghost.dw.advance();
      }
      if (ghost && ghostOn && ghostKind === AI && ai && !aiDone) {
        ai.drive(ghost.dw, ghostCmd, aiScale);
        ghost.dw.advance();
        if (ghost.dw.lap.completed > 0) aiDone = true; // its lap is over: it waits where it is for the player
      }
      // The player crossed the line at this step: the AI starts its next lap there at the player's speed,
      // whether or not it had finished its own (PO #1771). After both cars' steps, so their next is together.
      if (lapTracker.crossings !== crossings && ghostOn && ghostKind === AI) { const v = car.body.linvel(); startAiLine(Math.hypot(v.x, v.y, v.z)); }
      if (CAR.abs && car.tyre.some((t) => t.absActive)) absUntil = now + 100;
      acc -= PHYSICS_DT;
    }
    if (!spare && ghostOn && ghostKind === AI && ai && now > spareAfter) spare = buildGhostWorld();
    const simTime = dw.time;
    // Off the edge of the world: put the car back on the track where it left, facing along it,
    // at rest. (Manual R still returns to the grid.) Either way the lap in progress is void.
    {
      const p = car.body.translation(); // the lap tracker was updated at the last fixed step
      const i = lapTracker.index, c = track.centerline.points;
      const off = Math.hypot(p.x - c[i * 3], p.z - c[i * 3 + 2]);
      // With the surrounding ground loaded, only falling out of the world or nearing its outer edge
      // counts; without it, leaving the 14 m ribbon does.
      const gone = terrain ? off > 280 : off > 15 && p.y < c[i * 3 + 1] - 3;
      if (gone || p.y < lowestY - 30) {
        const f = roadFrame(track, lapTracker.station);
        car.placeAt({ x: f.pos.x, y: f.pos.y + 1.0, z: f.pos.z }, f.yaw);
        car.onGrid = false;
      }
    }
    // Any reset voids the lap in progress. Back on the grid, the next lap is a standing start.
    if (car.resets !== lapResets) {
      lapResets = car.resets;
      if (car.onGrid) lapTracker.armStandingStart();
      else lapTracker.voidLap();
      if (car.onGrid && ghostOn && ghostKind === AI) startAi(); // race again from the grid
    }
    car.syncVisuals(acc / PHYSICS_DT);
    const trueY = car.group.position.y; // true (interpolated) height, before any drawing correction
    // Stretched heights: keep the car its true size (counter-scale) and keep its wheels on the drawn
    // road. Mapping the car's origin, h above the road, would put it k*h above the drawn road while
    // its wheels hang only h below it; lowering it by h(1 - 1/k) closes that (k-1)*h gap.
    const k = drawn.scale.y;
    car.group.scale.y = 1 / k;
    if (k !== 1) car.group.position.y -= car.heightAboveRoad() * (1 - 1 / k);
    // The ghost's place for the map and the elevation strip (PO #204): true height, as for the player.
    let ghostMark: { x: number; z: number; station: number; altitude: number } | null = null;
    if (ghost) {
      const g = ghost.dw.car;
      const replay = ghostKind === BEST_LAP ? bestRun : null;
      // The best-lap ghost shows once there is a recording to replay.
      g.group.visible = ghostOn && (ghostKind === BOT || replay !== null || (ghostKind === AI && ai !== null));
      if (!g.group.visible || !replay) replayFrom = null; // not replaying: the next replay starts afresh
      if (g.group.visible) {
        let station = ghost.dw.lap.station;
        if (replay) {
          // In step with the player's lap clock, at the moment the player's car is drawn (the last step
          // less one, plus the blend). Before a timed lap it waits at the start of its recording; on a
          // slower lap it holds at the end of its own until the player crosses (PM #216).
          const t = lapTracker.lap > 0 ? dw.time - PHYSICS_DT + acc - lapTracker.lapStart : 0;
          const at = poseAt(replay, t, replayPos, replayQuat, lapTracker.length);
          // Its wheels turn at its speed for the replay time gone since the last frame (PO #229): none
          // while paused, waiting or held.
          g.spinWheels(at.speed, replayFrom === replay ? Math.min(Math.max(t - replayT, 0), 0.1) : 0);
          (replayT = t), (replayFrom = replay);
          station = at.station;
        }
        // Waiting at its finish, the AI's car is drawn on its body (no blend from the step before, which would drift).
        g.syncVisuals(ghostKind === AI && aiDone ? 1 : acc / PHYSICS_DT);
        if (replay) (g.group.position.copy(replayPos), g.group.quaternion.copy(replayQuat));
        ghostMark = { x: g.group.position.x, z: g.group.position.z, station, altitude: originH + g.group.position.y - 0.6 };
        g.group.scale.y = 1 / k;
        if (k !== 1) g.group.position.y -= g.heightAboveRoad() * (1 - 1 / k);
      }
    }
    drawn.updateMatrixWorld();
    const carAt = car.group.getWorldPosition(drawnCar); // where the car is drawn (stretched heights)

    // Camera (C cycles): chase sits close behind and above the car; drone hangs high behind it,
    // following the car's heading but not its pitch or roll, so corner shapes and drops read.
    // Cameras that ride with the car are placed through the car's drawn frame (its matrix includes
    // the height stretch), so they stay on their mount and aimed along the drawn nose.
    const view = CAMERAS[cameraMode];
    if (view.followPitch) car.group.localToWorld(tmp.copy(view.offset));
    else {
      const fwd = new THREE.Vector3(0, 0, 1).applyQuaternion(car.group.quaternion);
      tmp.copy(view.offset).applyAxisAngle(new THREE.Vector3(0, 1, 0), Math.atan2(fwd.x, fwd.z)).add(carAt);
    }
    // Elapsed-time smoothing; jump straight there after a reset or a camera change.
    if (car.resets !== seenResets || cameraMode !== seenCamera) {
      seenResets = car.resets;
      seenCamera = cameraMode;
      camPos.copy(tmp);
    } else camPos.lerp(tmp, 1 - Math.exp(-view.smoothing * frameDt));
    if (view.followPitch) car.group.localToWorld(camTarget.copy(view.lookAhead));
    else camTarget.copy(view.lookAhead).applyQuaternion(car.group.quaternion).add(carAt);
    camera.position.copy(camPos);
    // The nose camera rolls with the car; the others keep the horizon level.
    if (view.name === 'nose') camera.up.set(0, 1, 0).transformDirection(car.group.matrixWorld);
    else camera.up.set(0, 1, 0);
    camera.lookAt(camTarget);
    aimSun(carAt);

    const altitude = originH + trueY - 0.6;
    // Timing advanced once per frame, above, from the physics pose; the drawn (blended) pose is
    // for drawing only, so it can never move the tracker back across a line.
    speedEl.textContent = String(Math.round(Math.abs(car.speed) * SPEED_FACTOR));
    if (CAR.abs) {
      const absState = now < absUntil ? 'active' : 'idle';
      if (absEl.dataset.state !== absState) absEl.dataset.state = absState;
    }
    // Controls actually applied to the car (keyboard or autopilot), and the front-wheel angle.
    throttleEl.style.height = `${Math.round(car.applied.throttle * 100)}%`;
    brakeEl.style.height = `${Math.round(car.applied.brake * 100)}%`;
    const animNow = paused ? pausedAt : now;
    if (!paused) engine.update(car.speed, car.applied.reverse, now);
    gearEl.textContent = engine.gear === 0 ? 'R' : String(engine.gear);
    const slideMax = Math.max(...car.tyre.map((t) => (t.fz > 0 ? t.slide : 0)));
    sound.update(engine.rpm, car.applied.throttle, car.speed, car.wheelsOnKerb, car.odometer, slideMax, car.tyre.some((t) => t.fz > 0 && t.slip < -0.5) /* locked: braking slip well past the peak (EM #20798) */);
    if (!paused) smoke.update(car, frameDt);
    drawG();
    const revs = engine.revLights();
    const lit = Math.round(revs.fill * revEls.length);
    const blink = revs.flash && Math.floor(animNow / 60) % 2 === 0;
    revEls.forEach((el, i) => el.setAttribute('fill', revs.flash ? (blink ? REV_COLOURS[2] : '#1a1c22') : i < lit ? REV_COLOURS[Math.floor(i / 5)] : '#1a1c22'));
    const paddle = engine.paddle(animNow);
    paddleUpEl.setAttribute('fill', paddle === 'up' ? '#ffd23f' : '#2a2d35');
    paddleDownEl.setAttribute('fill', paddle === 'down' ? '#ffd23f' : '#2a2d35');
    wheelEl.style.transform = `rotate(${(-car.steer * STEERING_RATIO * 180) / Math.PI}deg)`;
    steerDegEl.textContent = `${Math.abs((car.steer * 180) / Math.PI).toFixed(1)}° ${car.steer > 0.002 ? 'L' : car.steer < -0.002 ? 'R' : ''}`;
    updateTiming();
    const turn = lapTracker.activeTurn();
    if ((turn?.n ?? -1) !== shownTurn) {
      shownTurn = turn?.n ?? -1;
      if (turn) {
        turnNEl.textContent = `T${turn.n}`;
        turnNameEl.textContent = turn.name;
      }
    }
    // Hang the label over its corner; hide it once the corner is behind the camera.
    let onScreen = false;
    if (turn) {
      drawn.localToWorld(projected.copy(turnAnchors.get(turn.n)!)).project(camera);
      onScreen = projected.z < 1 && Math.abs(projected.x) < 1.1 && Math.abs(projected.y) < 1.1;
      if (onScreen) {
        const sx = THREE.MathUtils.clamp((projected.x + 1) / 2, 0.12, 0.88) * window.innerWidth;
        const sy = THREE.MathUtils.clamp((1 - projected.y) / 2, 0.1, 0.8) * window.innerHeight;
        turnEl.style.left = `${sx}px`;
        turnEl.style.top = `${sy}px`;
      }
    }
    turnEl.classList.toggle('on', onScreen);
    strip.draw(lapTracker.station, altitude, ghostMark);
    if (guide.mesh.visible) guide.update(autopilot.referenceSpeed, Math.abs(car.speed), lapTracker.index, animNow / 1000);
    suspEls.forEach((el, i) => (el.style.height = `${Math.round(car.compression(i) * 100)}%`));
    minimap.draw(car.group.position.x, car.group.position.z, ghostMark);
    renderer.render(scene, camera);
  });
}

start();
