import * as THREE from 'three';
import { hash2 } from '../../../shared/core/rng';
import { GeoBuilder, ball, xf } from '../kit/builder';
import { createObjectMaterial } from '../objects/objectRenderer';
import type { TerrainField } from '../terrain/terrainField';

/**
 * The residents you see walking around.
 *
 * Who exists and what they buy is decided by the server's simulation. This
 * gives it a body: real visits send a resident to that place, and between
 * those, residents choose where to go in proportion to how busy each place
 * really is today — so a popular shop visibly draws a crowd.
 *
 * Behaviour:
 *  - They find their way on the tile grid (A*), around buildings, trees and
 *    water, and prefer roads.
 *  - At a shop they join the line outside the door and move up as the person
 *    in front is served. The server already decided which customers made a purchase.
 *  - At a landmark they gather around it, face it and linger.
 *  - Otherwise they stroll, pause, and look around.
 */

export type NavWorld = {
  /** Tiles per side. */
  size: number;
  /** 1 = cannot be walked on (water, buildings). Row-major. */
  blocked: Uint8Array;
  /** 1 = something small stands here (a tree, a bench): walked around when there is a way, never stood on. */
  soft?: Uint8Array;
  /** 1 = road tile (cheaper to walk, so paths follow streets). */
  road: Uint8Array;
};

export type Place = {
  id: string;
  /** Footprint in tiles. */
  x0: number;
  y0: number;
  w: number;
  d: number;
  kind: 'shop' | 'landmark';
  /** Relative pull for idle residents (from real visit counts, attraction, newness). */
  weight: number;
  /** People working here: they stand by the door, and the line moves faster. */
  staff?: number;
};

type ResidentSnapshot = Pick<Walker, 'x' | 'z' | 'mode' | 'goal'>;

/** Called once when a real visit reaches its destination or is cancelled. */
export type VisitArrival = (actor: number, at: { x: number; z: number } | null) => void;

export type Residents = {
  group: THREE.Group;
  setCount: (n: number) => void;
  setWorld: (world: NavWorld) => void;
  setPlaces: (places: Place[]) => void;
  /** A resident really went there (from the simulation). `buying` puts them in the line; otherwise they only come to look. */
  sendTo: (resident: number, placeId: string, buying?: boolean, onArrival?: VisitArrival) => number | null;
  update: (dt: number, time: number) => void;
  /** People currently standing in line at a place (for tests and debugging). */
  queueLength: (placeId: string) => number;
  serving: (placeId: string, resident: number) => boolean;
  /** Where everyone is, in tile space, and what they are doing (for tests and debugging). */
  snapshot: () => ResidentSnapshot[];
  residentAt: (index: number) => ResidentSnapshot | null;
  dispose: () => void;
};

type Mode = 'idle' | 'walk' | 'queue' | 'watch';
type Walker = {
  x: number;
  z: number;
  yaw: number;
  speed: number;
  phase: number;
  mode: Mode;
  timer: number;
  /** Remaining waypoints in world space. */
  path: number[];
  /** Where they are heading: a place id, or null when just strolling. */
  goal: string | null;
  moving: boolean;
  /** Distance walked out from the door along the queue, in tiles. */
  linePosition: number;
  /** Small sideways offset so people on the same street do not walk in a single file. */
  lane: number;
};

type Spot = { door: [number, number]; dir: [number, number]; line: [number, number][]; ring: [number, number][]; queue: number[]; serve: number; staff?: number };

const MAX = 40;
const QUEUE_GAP = 0.36;
const SERVE_SECONDS = 2.4;
/** A small, calm set of coat colors taken from the island's own palette. */
const COATS = ['#e2806c', '#7fb8ad', '#e9b96a', '#8f9fca', '#f3e6cf', '#9cc38f', '#d99aa9'];
const SKIN = ['#f6dcc4', '#eec9a6', '#d9a983', '#b98562', '#f9e6d3'];
const DIRS: [number, number][] = [
  [1, 0],
  [-1, 0],
  [0, 1],
  [0, -1],
];

export const createResidents = (field: TerrainField, seed: number): Residents => {
  const group = new THREE.Group();
  group.name = 'residents';
  const half = field.size / 2;

  // A wooden peg doll: one smooth body in a single color and a round head. No limbs, no face —
  // at this size anything more reads as clutter. Character comes from color and from how they move.
  const bodyGeo = (() => {
    const profile: THREE.Vector2[] = [];
    // Rounded base, widest low down, narrowing to the shoulders, closed at the neck.
    const pts: [number, number][] = [
      [0.0, 0.0],
      [0.052, 0.004],
      [0.07, 0.03],
      [0.072, 0.07],
      [0.062, 0.13],
      [0.046, 0.185],
      [0.03, 0.212],
      [0.0, 0.22],
    ];
    for (const [r, y] of pts) profile.push(new THREE.Vector2(r, y));
    const curve = new THREE.SplineCurve(profile);
    const b = new GeoBuilder();
    b.add(new THREE.LatheGeometry(curve.getPoints(18), 18), '#ffffff', undefined, { shade: [0.86, 1.04] });
    return b.build();
  })();
  const headGeo = (() => {
    const b = new GeoBuilder();
    b.add(ball(0.06, 2), '#f6dcc4', xf(0, 0.275, 0), { shade: [0.94, 1.03] });
    return b.build();
  })();
  const material = createObjectMaterial();
  const mk = (geo: THREE.BufferGeometry, capacity: number): THREE.InstancedMesh => {
    const m = new THREE.InstancedMesh(geo, material, capacity);
    m.count = 0;
    m.castShadow = true;
    m.receiveShadow = true;
    m.frustumCulled = false;
    m.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    group.add(m);
    return m;
  };
  const body = mk(bodyGeo, MAX);
  const head = mk(headGeo, MAX);
  // Shop staff: the same little people in a white coat and a coloured cap, standing by their door.
  const capGeo = (() => {
    const b = new GeoBuilder();
    b.add(ball(0.066, 2), '#ffffff', xf(0, 0.3, 0, 0, 0, 0, 1, 0.62, 1), { shade: [0.9, 1.05] });
    b.add(ball(0.03, 1), '#ffffff', xf(0, 0.3, 0.066, 0, 0, 0, 1.5, 0.3, 1), { shade: [0.9, 1.05] });
    return b.build();
  })();
  const MAX_STAFF = 48;
  const staffBody = mk(bodyGeo, MAX_STAFF);
  const staffHead = mk(headGeo, MAX_STAFF);
  const staffCap = mk(capGeo, MAX_STAFF);
  let staffAt: { x: number; z: number; yaw: number; phase: number }[] = [];
  const CAPS = ['#e58f7e', '#7fb8c9', '#f3d38a', '#9cc58a', '#c9a7e8'];
  const meshes = [body, head, staffBody, staffHead, staffCap];
  const col = new THREE.Color();
  for (let i = 0; i < MAX; i++) {
    body.setColorAt(i, col.set(COATS[Math.floor(hash2(i, 1, seed) * COATS.length)]));
    head.setColorAt(i, col.set(SKIN[Math.floor(hash2(i, 2, seed) * SKIN.length)]));
  }

  let world: NavWorld = { size: field.size, blocked: new Uint8Array(field.size * field.size).fill(1), road: new Uint8Array(field.size * field.size) };
  let component = new Int32Array(world.blocked.length);
  let componentSize: number[] = [0];
  let places: Place[] = [];
  let placesById = new Map<string, Place>();
  const spots = new Map<string, Spot>();
  const walkers: Walker[] = [];
  let count = 0;
  let requestedCount = 0;
  let salt = 1;
  const rand = (i: number): number => hash2(i, salt++, seed + 99);

  const free = (tx: number, ty: number): boolean => tx >= 0 && ty >= 0 && tx < world.size && ty < world.size && world.blocked[ty * world.size + tx] === 0;
  /** Ground to stop on: free, with nothing standing on it. */
  const clear = (tx: number, ty: number): boolean => free(tx, ty) && !world.soft?.[ty * world.size + tx];
  const toWorld = (t: number): number => t + 0.5 - half;
  const toTile = (w: number): number => Math.floor(w + half);

  /** A* over tiles. Roads are cheaper; diagonals may not cut corners. Returns tile centers in world space. */
  const findPath = (sx: number, sy: number, tx: number, ty: number): number[] | null => {
    const n = world.size;
    if (!free(sx, sy) || !free(tx, ty) || component[sy * n + sx] !== component[ty * n + tx]) return null;
    if (sx === tx && sy === ty) return [];
    const start = sy * n + sx;
    const goal = ty * n + tx;
    const g = new Float32Array(n * n).fill(Infinity);
    const from = new Int32Array(n * n).fill(-1);
    const open: number[] = [start];
    const f = new Float32Array(n * n).fill(Infinity);
    g[start] = 0;
    f[start] = Math.hypot(tx - sx, ty - sy);
    let guard = 0;
    while (open.length && guard++ < 2600) {
      let bi = 0;
      for (let i = 1; i < open.length; i++) if (f[open[i]] < f[open[bi]]) bi = i;
      const cur = open.splice(bi, 1)[0];
      if (cur === goal) break;
      const cx = cur % n;
      const cy = (cur / n) | 0;
      for (let dy = -1; dy <= 1; dy++)
        for (let dx = -1; dx <= 1; dx++) {
          if (!dx && !dy) continue;
          const nx = cx + dx;
          const ny = cy + dy;
          if (!free(nx, ny)) continue;
          if (dx && dy && (!free(cx + dx, cy) || !free(cx, cy + dy))) continue;
          const k = ny * n + nx;
          const cost = (dx && dy ? 1.414 : 1) * (world.road[k] ? 1 : 2.1) * (world.soft?.[k] ? 5 : 1);
          const ng = g[cur] + cost;
          if (ng < g[k]) {
            g[k] = ng;
            from[k] = cur;
            f[k] = ng + Math.hypot(tx - nx, ty - ny);
            if (!open.includes(k)) open.push(k);
          }
        }
    }
    if (from[goal] === -1) return null;
    const out: number[] = [];
    for (let k = goal; k !== start && k !== -1; k = from[k]) out.unshift(toWorld(k % n), toWorld((k / n) | 0));
    return out;
  };

  /** Works out where people stand at a place: the door tile and line direction for shops, a ring of tiles for landmarks. */
  const spotFor = (p: Place): Spot => {
    const border: [number, number][] = [];
    for (let x = p.x0; x < p.x0 + p.w; x++) {
      border.push([x, p.y0 - 1], [x, p.y0 + p.d]);
    }
    for (let y = p.y0; y < p.y0 + p.d; y++) border.push([p.x0 - 1, y], [p.x0 + p.w, y]);
    const open = border.filter(([x, y]) => clear(x, y));
    // The door is on a side the camera can see (south or east: the view is from the south-east), on the street if
    // that side has one. A line, and the staff at the door, are then in view instead of behind the building.
    const score = ([x, y]: [number, number]): number => (y >= p.y0 + p.d ? 4 : x >= p.x0 + p.w ? 3.5 : 0) + (world.road[y * world.size + x] ? 3 : 0) + hash2(x, y, seed) * 0.5;
    // Serve the largest connected neighborhood first. An isolated tile behind a fence
    // can face the camera or even carry road paint without having an approach.
    const catchment = ([x, y]: [number, number]) => componentSize[component[y * world.size + x]];
    const door = open.sort((a, b) => catchment(b) - catchment(a) || score(b) - score(a))[0] ?? [p.x0, p.y0];
    // The line runs along whichever direction has the most room (streets first).
    let dir: [number, number] = [0, 1];
    let bestRun = -1;
    for (const d of DIRS) {
      let run = 0;
      let roadBonus = 0;
      for (let k = 1; k <= 4 && clear(door[0] + d[0] * k, door[1] + d[1] * k); k++) {
        run++;
        if (world.road[(door[1] + d[1] * k) * world.size + door[0] + d[0] * k]) roadBonus += 0.5;
      }
      // Never line up into the building itself.
      const into = door[0] + d[0] >= p.x0 && door[0] + d[0] < p.x0 + p.w && door[1] + d[1] >= p.y0 && door[1] + d[1] < p.y0 + p.d;
      if (!into && run + roadBonus > bestRun) {
        bestRun = run + roadBonus;
        dir = d;
      }
    }
    // A full day's reports can put more than seven actual buyers in line. Follow free
    // ground around corners so the tail of the line does not extend into a building.
    const line: [number, number][] = [door as [number, number]];
    const used = new Set([door[1] * world.size + door[0]]);
    let heading = dir;
    while (line.length < 1 + Math.ceil(MAX * QUEUE_GAP)) {
      const [x, z] = line[line.length - 1];
      const step = [heading, ...DIRS].find(([dx, dz]) => {
        const nx = x + dx, nz = z + dz;
        const inside = nx >= p.x0 && nx < p.x0 + p.w && nz >= p.y0 && nz < p.y0 + p.d;
        return !inside && clear(nx, nz) && !used.has(nz * world.size + nx);
      });
      if (!step) break;
      heading = step;
      const next: [number, number] = [x + step[0], z + step[1]];
      line.push(next);
      used.add(next[1] * world.size + next[0]);
    }
    const ring: [number, number][] = [];
    for (let y = p.y0 - 2; y <= p.y0 + p.d + 1; y++)
      for (let x = p.x0 - 2; x <= p.x0 + p.w + 1; x++) {
        const inside = x >= p.x0 && x < p.x0 + p.w && y >= p.y0 && y < p.y0 + p.d;
        if (!inside && clear(x, y)) ring.push([x, y]);
      }
    return { door: door as [number, number], dir, line, ring, queue: [], serve: 0 };
  };

  /** Residents on their way to buy, or standing in a line to buy. */
  const buyers = new Set<number>();
  const arrivals = new Map<number, VisitArrival>();
  const finishVisit = (i: number, at: { x: number; z: number } | null): void => {
    const notify = arrivals.get(i);
    if (!notify) return;
    arrivals.delete(i);
    notify(i, at);
  };

  const leave = (i: number): void => {
    for (const s of spots.values()) {
      const at = s.queue.indexOf(i);
      if (at >= 0) s.queue.splice(at, 1);
      if (at === 0) s.serve = 0;
    }
  };

  /** Starts a walk to a tile; returns false if there is no way there. */
  const walkTo = (i: number, tx: number, ty: number, goal: string | null, endX?: number, endZ?: number): boolean => {
    const w = walkers[i];
    const path = findPath(toTile(w.x), toTile(w.z), tx, ty);
    if (!path) return false;
    if (endX !== undefined && endZ !== undefined) path.push(endX, endZ);
    w.path = path;
    w.goal = goal;
    w.mode = 'walk';
    return true;
  };

  const randomFreeTile = (i: number): [number, number] | null => {
    for (let k = 0; k < 40; k++) {
      const x = Math.floor(rand(i) * world.size);
      const y = Math.floor(rand(i) * world.size);
      // Mostly keep to the streets.
      if (clear(x, y) && (k > 25 || world.road[y * world.size + x] || rand(i) < 0.2)) return [x, y];
    }
    return null;
  };

  const goToPlace = (i: number, id: string, buying = false): boolean => {
    const place = placesById.get(id);
    const spot = spots.get(id);
    if (!place || !spot) return false;
    leave(i);
    buyers.delete(i);
    // Only someone who is really buying goes to the door and joins the line.
    // Everyone else who drifts towards a shop just stands near it and looks.
    if (place.kind === 'shop' && buying) {
      if (!walkTo(i, spot.door[0], spot.door[1], id)) return false;
      buyers.add(i);
      return true;
    }
    if (spot.ring.length === 0) return false;
    const w = walkers[i];
    const area = component[toTile(w.z) * world.size + toTile(w.x)];
    const accessible = spot.ring.filter(([x, y]) => component[y * world.size + x] === area);
    if (!accessible.length) return false;
    const [rx, ry] = accessible[Math.floor(rand(i) * accessible.length)];
    return walkTo(i, rx, ry, id, toWorld(rx) + (rand(i) - 0.5) * 0.5, toWorld(ry) + (rand(i) - 0.5) * 0.5);
  };

  /** What an idle resident does next: usually visit somewhere, in proportion to how busy places really are. */
  const decide = (i: number): void => {
    const w = walkers[i];
    const total = places.reduce((s, p) => s + p.weight, 0);
    if (total > 0 && rand(i) < 0.6) {
      let r = rand(i) * total;
      for (const p of places) {
        r -= p.weight;
        if (r <= 0) {
          if (goToPlace(i, p.id)) return;
          break;
        }
      }
    }
    const t = randomFreeTile(i);
    if (t && walkTo(i, t[0], t[1], null)) return;
    w.mode = 'idle';
    w.timer = 1 + rand(i) * 2;
  };

  const place = (i: number): void => {
    let t = randomFreeTile(i);
    if (!t) {
      const cell = world.blocked.indexOf(0);
      if (cell >= 0) t = [cell % world.size, Math.floor(cell / world.size)];
    }
    const w = walkers[i];
    if (t) {
      w.x = toWorld(t[0]);
      w.z = toWorld(t[1]);
    }
    w.path = [];
    w.goal = null;
    w.mode = 'idle';
    w.timer = rand(i) * 3;
  };

  const ensure = (n: number): void => {
    while (walkers.length < n) {
      const i = walkers.length;
      walkers.push({ x: 0, z: 0, yaw: hash2(i, 7, seed) * 6.28, speed: 0.42 + hash2(i, 3, seed) * 0.36, phase: hash2(i, 5, seed) * 6, mode: 'idle', timer: 0, path: [], goal: null, moving: false, linePosition: 0, lane: (hash2(i, 6, seed) - 0.5) * 0.3 });
      place(i);
    }
  };

  const syncCount = (): void => {
    count = componentSize.length > 1 ? requestedCount : 0;
    if (walkers.length > count) {
      for (let i = count; i < walkers.length; i++) {
        finishVisit(i, null);
        leave(i);
        buyers.delete(i);
      }
      walkers.length = count;
    }
    ensure(count);
    body.count = head.count = count;
  };

  const face = (w: Walker, tx: number, tz: number, dt: number): void => {
    let d = Math.atan2(tx - w.x, tz - w.z) - w.yaw;
    d = Math.atan2(Math.sin(d), Math.cos(d));
    w.yaw += d * Math.min(1, dt * 7);
  };

  /** Moves toward a point; returns true once there. */
  const stepTo = (w: Walker, tx: number, tz: number, speed: number, dt: number): boolean => {
    const dx = tx - w.x;
    const dz = tz - w.z;
    const dist = Math.hypot(dx, dz);
    if (dist < 0.05) return true;
    const step = Math.min(dist, speed * dt);
    w.x += (dx / dist) * step;
    w.z += (dz / dist) * step;
    w.moving = true;
    face(w, tx, tz, dt);
    return false;
  };

  const m = new THREE.Matrix4();
  const q = new THREE.Quaternion();
  const euler = new THREE.Euler();
  const pos = new THREE.Vector3();
  // Slightly larger than life so they read at island scale.
  const one = new THREE.Vector3(1.25, 1.25, 1.25);
  const tileSnapshot = (w: Walker): ResidentSnapshot => ({ x: w.x + half, z: w.z + half, mode: w.mode, goal: w.goal });

  return {
    group,
    setCount: (n) => {
      requestedCount = Math.min(MAX, Math.max(0, Math.floor(n)));
      syncCount();
    },
    setWorld: (next) => {
      world = next;
      // Four-way connectivity also covers legal diagonal steps, which cannot cut corners.
      component = new Int32Array(world.blocked.length);
      componentSize = [0];
      const queue = new Int32Array(component.length);
      for (let start = 0; start < component.length; start++) {
        if (world.blocked[start] || component[start]) continue;
        const id = componentSize.length;
        queue[0] = start;
        component[start] = id;
        let end = 1;
        for (let at = 0; at < end; at++) {
          const cell = queue[at], x = cell % world.size, y = Math.floor(cell / world.size);
          for (const [dx, dy] of DIRS) {
            const nx = x + dx, ny = y + dy, n = ny * world.size + nx;
            if (!free(nx, ny) || component[n]) continue;
            component[n] = id;
            queue[end++] = n;
          }
        }
        componentSize.push(end);
      }
      for (const p of places) {
        const old = spots.get(p.id);
        const fresh = spotFor(p);
        fresh.queue = old?.queue ?? [];
        if (old && old.door[0] === fresh.door[0] && old.door[1] === fresh.door[1]) fresh.serve = old.serve;
        spots.set(p.id, fresh);
      }
      // Anyone now standing inside something that was just built steps out and replans.
      for (let i = 0; i < walkers.length; i++) {
        const w = walkers[i];
        if (!free(toTile(w.x), toTile(w.z))) {
          finishVisit(i, null);
          buyers.delete(i);
          leave(i);
          place(i);
        } else if (w.mode === 'walk') {
          if (w.goal && (buyers.has(i) || arrivals.has(i)) && goToPlace(i, w.goal, buyers.has(i))) continue;
          finishVisit(i, null);
          buyers.delete(i);
          w.goal = null;
          w.path = [];
          w.mode = 'idle';
          w.timer = 0;
        }
      }
      syncCount();
    },
    setPlaces: (next) => {
      const previous = placesById;
      places = next;
      placesById = new Map(next.map((p) => [p.id, p]));
      walkers.forEach((w, i) => {
        if (!w.goal) return;
        const target = placesById.get(w.goal);
        if (target && (target.kind === 'shop' || !buyers.has(i))) return;
        finishVisit(i, null);
        leave(i);
        buyers.delete(i);
        w.mode = 'idle';
        w.path = [];
        w.goal = null;
        w.timer = 0;
      });
      for (const id of spots.keys()) if (!placesById.has(id)) spots.delete(id);
      for (const p of next) {
        const old = spots.get(p.id);
        const last = previous.get(p.id);
        const fresh = old && last && last.x0 === p.x0 && last.y0 === p.y0 && last.w === p.w && last.d === p.d ? old : spotFor(p);
        if (old && old !== fresh) {
          fresh.queue = old.queue;
          fresh.serve = old.serve;
        }
        fresh.staff = p.kind === 'shop' ? Math.max(0, Math.floor(p.staff ?? 0)) : 0;
        spots.set(p.id, fresh);
      }
      // Put each shop's staff by its door: to both sides of where the line starts, a step back towards the wall.
      staffAt = [];
      let made = 0;
      for (const p of next) {
        const sp = spots.get(p.id);
        if (!sp || !sp.staff) continue;
        const [dx, dz] = sp.dir;
        for (let k = 0; k < sp.staff && made < MAX_STAFF; k++, made++) {
          const side = (k % 2 === 0 ? 1 : -1) * (0.36 + Math.floor(k / 2) * 0.3);
          staffAt.push({ x: toWorld(sp.door[0]) - dx * 0.34 + -dz * side, z: toWorld(sp.door[1]) - dz * 0.34 + dx * side, yaw: Math.atan2(dx, dz), phase: made * 1.7 });
          const c = made;
          staffBody.setColorAt(c, col.set('#fbf7ee'));
          staffHead.setColorAt(c, col.set(SKIN[(c * 3 + p.id.length) % SKIN.length]));
          staffCap.setColorAt(c, col.set(CAPS[(p.id.length + p.x0 + p.y0) % CAPS.length]));
        }
      }
      for (const mesh of [staffBody, staffHead, staffCap]) {
        mesh.count = staffAt.length;
        if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
      }
    },
    sendTo: (resident, placeId, buying = false, onArrival) => {
      const target = placesById.get(placeId);
      if (!target || (buying && target.kind !== 'shop')) return null;
      // On low detail, many simulated residents share a few visible actors. Keep every
      // active visit, then try the remaining actors in case the first cannot get there.
      for (let offset = 0; offset < count; offset++) {
        const actor = (resident + offset) % count;
        if (buyers.has(actor) || arrivals.has(actor) || !goToPlace(actor, placeId, buying)) continue;
        if (onArrival) arrivals.set(actor, onArrival);
        return actor;
      }
      return null;
    },
    queueLength: (placeId) => spots.get(placeId)?.queue.length ?? 0,
    serving: (placeId, resident) => {
      const spot = spots.get(placeId);
      return spot?.queue[0] === resident && spot.serve > 0;
    },
    snapshot: () => walkers.slice(0, count).map(tileSnapshot),
    residentAt: (index) => index < count && walkers[index] ? tileSnapshot(walkers[index]) : null,
    update: (dt, time) => {
      // Shops serve the person at the front of each line.
      for (const s of spots.values()) {
        if (s.queue.length === 0) {
          s.serve = 0;
          continue;
        }
        const front = walkers[s.queue[0]];
        const fx = toWorld(s.door[0]);
        const fz = toWorld(s.door[1]);
        if (front && Math.hypot(front.x - fx, front.z - fz) < 0.12) {
          // More hands, quicker service: each member of staff takes half as long again off the wait.
          s.serve += dt * (1 + 0.5 * (s.staff ?? 0));
          if (arrivals.has(s.queue[0])) finishVisit(s.queue[0], { x: front.x + half, z: front.z + half });
          if (s.serve >= SERVE_SECONDS) {
            s.serve = 0;
            const done = s.queue.shift();
            if (done !== undefined) {
              buyers.delete(done);
              walkers[done].mode = 'idle';
              walkers[done].timer = 0.2;
              walkers[done].goal = null;
            }
          }
        }
      }

      for (let i = 0; i < count; i++) {
        const w = walkers[i];
        w.moving = false;
        if (w.mode === 'idle') {
          w.timer -= dt;
          // Look around a little while standing.
          w.yaw += Math.sin(time * 0.7 + w.phase) * dt * 0.5;
          if (w.timer <= 0) decide(i);
        } else if (w.mode === 'walk') {
          if (w.path.length === 0) {
            const spot = w.goal ? spots.get(w.goal) : undefined;
            const target = w.goal ? placesById.get(w.goal) : undefined;
            if (spot && target?.kind === 'shop' && buyers.has(i)) {
              spot.queue.push(i);
              w.linePosition = 0;
              w.mode = 'queue';
            } else if (spot && target) {
              w.mode = 'watch';
              if (arrivals.has(i)) finishVisit(i, { x: w.x + half, z: w.z + half });
              w.timer = 3.5 + rand(i) * 4;
            } else {
              w.mode = 'idle';
              w.timer = 0.8 + rand(i) * 3;
            }
          } else {
            // Keep slightly to one side of the path so streets look lived-in, not like rails.
            const last = w.path.length <= 2;
            const tx = w.path[0] + (last ? 0 : w.lane * Math.cos(w.yaw));
            const tz = w.path[1] - (last ? 0 : w.lane * Math.sin(w.yaw));
            if (stepTo(w, tx, tz, w.speed * (w.goal ? 1.25 : 1), dt)) w.path.splice(0, 2);
          }
        } else if (w.mode === 'queue') {
          const spot = w.goal ? spots.get(w.goal) : undefined;
          const at = spot ? spot.queue.indexOf(i) : -1;
          if (!spot || at < 0) {
            w.mode = 'idle';
            w.timer = 0.3;
          } else {
            const target = Math.min(spot.line.length - 1, QUEUE_GAP * at);
            const step = w.speed * dt;
            w.linePosition += Math.max(-step, Math.min(step, target - w.linePosition));
            const along = Math.min(spot.line.length - 1, w.linePosition);
            const a = spot.line[Math.floor(along)];
            const b = spot.line[Math.ceil(along)];
            const fraction = along - Math.floor(along);
            const sx = toWorld(a[0]) + (b[0] - a[0]) * fraction;
            const sz = toWorld(a[1]) + (b[1] - a[1]) * fraction;
            if (stepTo(w, sx, sz, w.speed, dt)) {
              // Standing in line: face the person in front (or the door).
              face(w, sx - spot.dir[0], sz - spot.dir[1], dt);
            }
          }
        } else {
          const target = w.goal ? placesById.get(w.goal) : undefined;
          if (target) face(w, target.x0 + target.w / 2 - half, target.y0 + target.d / 2 - half, dt);
          w.timer -= dt;
          if (w.timer <= 0 || !target) {
            w.mode = 'idle';
            w.timer = 0.3;
            w.goal = null;
          }
        }

        // Waddle: rock from side to side with a small hop on each step; breathe gently when standing.
        const stride = w.moving ? Math.sin(time * 9 + w.phase) : 0;
        const hop = w.moving ? Math.abs(stride) * 0.02 : Math.sin(time * 2 + w.phase) * 0.003;
        const y = Math.max(0, field.heightAt(w.x, w.z)) + hop;
        euler.set(w.moving ? 0.06 : 0, w.yaw, stride * 0.13, 'YXZ');
        q.setFromEuler(euler);
        m.compose(pos.set(w.x, y, w.z), q, one);
        body.setMatrixAt(i, m);
        head.setMatrixAt(i, m);
      }
      // Staff stay at their post, shifting their weight a little.
      staffAt.forEach((st, k) => {
        const y = Math.max(0, field.heightAt(st.x, st.z)) + Math.sin(time * 2 + st.phase) * 0.004;
        euler.set(0, st.yaw + Math.sin(time * 0.7 + st.phase) * 0.25, 0, 'YXZ');
        q.setFromEuler(euler);
        m.compose(pos.set(st.x, y, st.z), q, one);
        staffBody.setMatrixAt(k, m);
        staffHead.setMatrixAt(k, m);
        staffCap.setMatrixAt(k, m);
      });
      for (const mesh of meshes) {
        if (!mesh.count) continue;
        mesh.instanceMatrix.clearUpdateRanges();
        mesh.instanceMatrix.addUpdateRange(0, mesh.count * 16);
        mesh.instanceMatrix.needsUpdate = true;
      }
    },
    dispose: () => {
      for (const actor of arrivals.keys()) finishVisit(actor, null);
      bodyGeo.dispose();
      capGeo.dispose();
      headGeo.dispose();
      material.dispose();
      for (const mesh of meshes) mesh.dispose();
    },
  };
};
