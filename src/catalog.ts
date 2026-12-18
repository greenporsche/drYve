// Landing page (S10.1, PO #21273/#21281): every circuit as an outline on the dark page, playable ones
// bright and linked to their drive, the rest dimmed with "Coming soon". Data: public/data/catalog.json
// (scripts/bake-catalog.ts). Nothing of the game is loaded here.
import './catalog.css';
import { SECTOR_COLOURS } from './sectors';
import { load, save } from './store';
import { parseRecording, type Recording } from './replay';

interface Circuit {
  id: string; name: string; city: string; country: string; flag: string;
  round: number | null; playable: string | null; aspect: number; d: string;
  // Playable circuits: the outline by timing sector, label spots and the start/finish bar (S10.2).
  sectors: { runs: { sector: number; d: string }[]; labels: { text: string; x: number; y: number }[]; start: number[]; estimated: boolean } | null;
}

// The game's own best lap and sector times, one record per circuit and driving mode (F2: main.ts
// recordKey). Read only; the catalog never writes them.
interface BestRecord { lap: number | null; sectors: (number | null)[] }
const MODES = [{ id: 'accessible', label: 'Accessible' }, { id: 'simulation', label: 'Simulation' }];
function readRecord(circuit: string, mode: string): BestRecord | null {
  try {
    const r = JSON.parse(load(`dryve.best.${circuit}.${mode}`) ?? 'null');
    return r && typeof r === 'object' ? { lap: num(r.lap), sectors: Array.isArray(r.sectors) ? r.sectors.map(num) : [] } : null;
  } catch {
    return null;
  }
}
const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
// Same form as the game's HUD (lap.ts formatTime), kept here so the catalog loads no game code.
function formatTime(s: number | null) {
  if (s === null) return '–';
  const m = Math.floor(s / 60);
  return m > 0 ? `${m}:${(s - m * 60).toFixed(3).padStart(6, '0')}` : s.toFixed(3);
}

const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);

export async function showCatalog() {
  document.title = 'dryve · circuits';
  const data: { box: number; attribution: string; circuits: Circuit[] } = await (await fetch('/data/catalog.json')).json();
  const open = data.circuits.filter((c) => c.playable).length;
  const card = (c: Circuit) => {
    const s = c.sectors;
    const art = s
      ? s.runs.map((r) => `<path class="sector" style="stroke:${SECTOR_COLOURS[r.sector]}" d="${r.d}"/>`).join('') +
        `<line class="start" x1="${s.start[0]}" y1="${s.start[1]}" x2="${s.start[2]}" y2="${s.start[3]}"/>` +
        s.labels.map((l, k) => `<text x="${l.x}" y="${l.y}" fill="${SECTOR_COLOURS[k]}">${l.text}</text>`).join('')
      : `<path d="${c.d}"/>`;
    const outline = `<svg viewBox="0 0 ${data.box} ${data.box}" aria-hidden="true" focusable="false">${art}</svg>`;
    const where = `<span class="where"><span class="flag" aria-hidden="true">${c.flag}</span>${esc(c.city)} · ${esc(c.country)}</span>`;
    if (c.playable) {
      const note = s?.estimated ? '<span class="note">Sector split estimated</span>' : '';
      return `<li><a class="card open" href="/?track=${encodeURIComponent(c.playable)}">${outline}<span class="name">${esc(c.name)}</span>${where}${note}<span class="status">Drive now</span></a></li>`;
    }
    const round = c.round ? `Round ${c.round} · ` : '';
    return `<li><div class="card soon">${outline}<span class="name">${esc(c.name)}</span>${where}<span class="status">${round}Coming soon</span></div></li>`;
  };
  const root = document.createElement('main');
  root.id = 'catalog';
  root.innerHTML = `
    <header>
      <h1>dryve</h1>
      <p>Drive Formula 1 circuits rebuilt from public survey data: real elevation, real kerbs, real corners.
      A new circuit opens as each one is finished.</p>
      <div class="bar">
        <p class="count">${open} of ${data.circuits.length} circuits open</p>
        <button type="button" class="times-open" aria-haspopup="dialog">My times</button>
      </div>
    </header>
    <ul class="grid">${data.circuits.map(card).join('')}</ul>
    <footer>
      <p>Circuits of the 2026 Formula 1 calendar, plus the Nürburgring GP.</p>
      <p>${esc(data.attribution)}</p>
    </footer>`;
  document.body.appendChild(root);
  setupTimes(root, data.circuits.filter((c) => c.playable));
}

// My times (F14, PO #958/#961): every open circuit's best lap and sector times from this browser, one
// driving mode at a time. Starts on Accessible, the mode a card opens in. Inside #catalog, since
// style.css hides everything else in the body on this page.
function setupTimes(root: HTMLElement, circuits: Circuit[]) {
  const dialog = document.createElement('dialog');
  dialog.className = 'times';
  dialog.setAttribute('aria-labelledby', 'times-title');
  dialog.innerHTML = `
    <div class="times-head">
      <h2 id="times-title">My Times</h2>
      <button type="button" class="times-close" aria-label="Close">×</button>
    </div>
    <div class="modes" role="group" aria-label="Driving mode">
      ${MODES.map((m) => `<button type="button" data-mode="${m.id}">${m.label}</button>`).join('')}
    </div>
    <div class="times-scroll"><table>
      <thead><tr><th scope="col">Circuit</th><th scope="col">Best lap</th>${SECTOR_COLOURS.map((c, k) => `<th scope="col" class="sec" style="--sec:${c}">S${k + 1}</th>`).join('')}</tr></thead>
      <tbody></tbody>
    </table></div>
    <div class="times-foot">
      <p class="times-note">Saved in this browser. Autopilot laps aren't kept.</p>
      <div class="times-actions">
        <button type="button" class="times-export">Export</button>
        <button type="button" class="times-import">Import</button>
        <input type="file" accept=".json,application/json" hidden>
      </div>
    </div>
    <p class="times-status" role="status"></p>`;
  root.appendChild(dialog);
  const body = dialog.querySelector('tbody')!;
  const modeButtons = [...dialog.querySelectorAll<HTMLButtonElement>('.modes button')];
  const status = dialog.querySelector<HTMLElement>('.times-status')!;
  let shown = MODES[0].id;
  const show = (mode: string) => {
    shown = mode;
    for (const b of modeButtons) b.setAttribute('aria-pressed', String(b.dataset.mode === mode));
    body.innerHTML = circuits.map((c) => {
      const r = readRecord(c.playable!, mode);
      const cells = [r?.lap ?? null, ...SECTOR_COLOURS.map((_, k) => r?.sectors[k] ?? null)];
      return `<tr><th scope="row">${esc(c.name)}</th>${cells.map((t) => `<td${t === null ? ' class="none"' : ''}>${formatTime(t)}</td>`).join('')}</tr>`;
    }).join('');
  };
  for (const b of modeButtons) b.addEventListener('click', () => show(b.dataset.mode!));
  root.querySelector('.times-open')!.addEventListener('click', () => {
    status.textContent = '';
    show(MODES[0].id);
    dialog.showModal();
  });
  dialog.querySelector('.times-close')!.addEventListener('click', () => dialog.close());
  const ids = circuits.map((c) => c.playable!);
  dialog.querySelector('.times-export')!.addEventListener('click', () => {
    const file = exportTimes(ids);
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([JSON.stringify(file)], { type: 'application/json' }));
    a.download = `dryve-times-${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 0);
    const n = Object.keys(file.best).length;
    status.textContent = n ? `Exported ${n} ${n === 1 ? 'record' : 'records'}.` : 'Nothing to export yet: no times saved in this browser.';
  });
  const picker = dialog.querySelector<HTMLInputElement>('input[type=file]')!;
  dialog.querySelector('.times-import')!.addEventListener('click', () => picker.click());
  picker.addEventListener('change', async () => {
    const f = picker.files?.[0];
    picker.value = '';
    status.textContent = '';
    if (!f) return;
    let data: unknown;
    try { data = JSON.parse(await f.text()); } catch { data = null; }
    const n = importTimes(ids, data);
    status.textContent = n === null ? "That file isn't a dryve times export." : n === 0 ? 'Nothing new: your times here were already as fast.' : `Imported: ${n} ${n === 1 ? 'record' : 'records'} improved.`;
    show(shown);
  });
  // A click on the backdrop lands on the dialog element itself, outside its content box.
  dialog.addEventListener('click', (e) => {
    const r = dialog.getBoundingClientRect();
    if (e.target === dialog && (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom)) dialog.close();
  });
}

// Export / import (F14 S14.2, PO #966/#969, PM #968): one file with this browser's best lap and sector
// times and best-lap recordings, every open circuit and both modes; settings stay on the device. Import
// keeps the faster of each lap, each sector and each recording, so an older file never loses a better
// time. A recording is judged by its own lap time, as the game keeps it (main.ts replayKey).
interface TimesFile { app: 'dryve'; kind: 'times'; version: 1; best: { [key: string]: BestRecord }; replay: { [key: string]: Recording } }
function exportTimes(ids: string[]): TimesFile {
  const file: TimesFile = { app: 'dryve', kind: 'times', version: 1, best: {}, replay: {} };
  for (const id of ids) for (const m of MODES) {
    const key = `${id}.${m.id}`;
    const r = readRecord(id, m.id);
    if (r) file.best[key] = r;
    const run = parseRecording(load(`dryve.replay.${key}`));
    if (run) file.replay[key] = run;
  }
  return file;
}
// The number of records improved, or null when the data is not a dryve times file.
function importTimes(ids: string[], data: unknown): number | null {
  const f = data as Partial<TimesFile> | null;
  if (!f || f.app !== 'dryve' || f.kind !== 'times' || typeof f.best !== 'object' || !f.best) return null;
  const faster = (a: number | null, b: number | null) => (b !== null && b > 0 && (a === null || b < a) ? b : a);
  let improved = 0;
  for (const id of ids) for (const m of MODES) {
    const key = `${id}.${m.id}`;
    const theirs = f.best[key];
    if (theirs && typeof theirs === 'object') {
      const mine = readRecord(id, m.id) ?? { lap: null, sectors: [] };
      const lap = faster(mine.lap, num(theirs.lap));
      const their = Array.isArray(theirs.sectors) ? theirs.sectors.map(num) : [];
      const sectors = SECTOR_COLOURS.map((_, k) => faster(mine.sectors[k] ?? null, their[k] ?? null));
      if (lap !== mine.lap || sectors.some((t, k) => t !== (mine.sectors[k] ?? null))) {
        save(`dryve.best.${key}`, JSON.stringify({ lap, sectors }));
        improved++;
      }
    }
    const run = f.replay && typeof f.replay === 'object' ? parseRecording(JSON.stringify(f.replay[key] ?? null)) : null;
    if (run) {
      const local = parseRecording(load(`dryve.replay.${key}`));
      if (!local || run.lap < local.lap) save(`dryve.replay.${key}`, JSON.stringify(run));
    }
  }
  return improved;
}
