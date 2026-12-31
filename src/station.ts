// The car's station along the lap, continuous (used by the gym's observations and by the AI ghost driver).
import type { Track } from './surface';

// Returns station(index, x, z): the station (m along the lap) of a car centre at (x, z) whose nearest
// centreline sample is `index`. The car lies on the line swept by the centreline's vertex normals,
// interpolated along the segment either side of the nearest 2 m sample
// (P - A - u E = t (Na + u (Nb - Na)), solved for u). A perpendicular foot would jump between
// segments on the inside of a tight curve (La Source: car ~7 m inside an ~11 m centreline radius).
// `fallbackLength`: the lap length to use when the centreline does not carry one (the lap tracker's).
export function makeStation(track: Track, fallbackLength: number) {
  const c = track.centerline.points, D = track.centerline.distance, N = D.length, L = track.centerline.length ?? fallbackLength;
  const nx = new Float32Array(N), nz = new Float32Array(N); // centreline vertex normals (plan view)
  for (let i = 0; i < N; i++) {
    const a = (i + N - 1) % N, b = (i + 1) % N, dx = c[b * 3] - c[a * 3], dz = c[b * 3 + 2] - c[a * 3 + 2], l = Math.hypot(dx, dz) || 1;
    nx[i] = dz / l;
    nz[i] = -dx / l;
  }
  const cross = (ax: number, az: number, bx: number, bz: number) => ax * bz - az * bx;
  return (i: number, x: number, z: number) => {
    for (const a of [i, (i + N - 1) % N]) {
      const b = (a + 1) % N, ex = c[b * 3] - c[a * 3], ez = c[b * 3 + 2] - c[a * 3 + 2];
      const qx = x - c[a * 3], qz = z - c[a * 3 + 2];
      const nax = nx[a], naz = nz[a], dnx = nx[b] - nax, dnz = nz[b] - naz;
      // cross(Q - uE, Na + u dN) = 0  ->  k2 u^2 + k1 u + k0 = 0
      const k0 = cross(qx, qz, nax, naz), k1 = cross(qx, qz, dnx, dnz) - cross(ex, ez, nax, naz), k2 = -cross(ex, ez, dnx, dnz);
      let u: number;
      if (Math.abs(k2) < 1e-12) u = -k0 / k1;
      else {
        const disc = k1 * k1 - 4 * k2 * k0;
        if (disc < 0) continue;
        const r1 = (-k1 + Math.sqrt(disc)) / (2 * k2), r2 = (-k1 - Math.sqrt(disc)) / (2 * k2);
        u = Math.abs(r1 - 0.5) < Math.abs(r2 - 0.5) ? r1 : r2;
      }
      if (u >= -1e-9 && u <= 1 + 1e-9) {
        const s = D[a] + Math.max(0, Math.min(1, u)) * (b > a ? D[b] - D[a] : L - D[a]);
        return ((s % L) + L) % L;
      }
    }
    return D[i];
  };
}
