import { MAX_POPULATION } from '../../../shared/economy/sim';
import * as THREE from 'three';
import type { SeatRest } from '../../../shared/economy/seating';
import type { Meeting } from '../../../shared/economy/meetings';
import { hash2, hashString } from '../../../shared/core/rng';
import { chibiLook, type Look } from '../kit/chibiKit';
import { chibiCrowd } from './chibiCrowd';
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
  light?: Uint8Array;
};

export type Place = {
  id: string;
  /** Footprint in tiles. */
  x0: number;
  y0: number;
  w: number;
  d: number;
  kind: 'shop' | 'landmark';
  advertises?: string;
  seat?: { x: number; z: number; height: number; yaw: number; baseX: number; baseZ: number };
  /** Relative pull for idle residents (from real visit counts, attraction, newness). */
  weight: number;
  /** People working here: they stand by the door, and the line moves faster. */
  staff?: number;
};

export type StreetActivity =
  | { kind: 'reading' | 'following' | 'browsing'; shopId: string }
  | { kind: 'greeting' | 'recommending' | 'listening'; peer: number; shopId?: string };

type ResidentSnapshot = Pick<Walker, 'x' | 'z' | 'yaw' | 'mode' | 'goal'> & { visible: boolean; lift?: number; likedShop?: string; activity?: StreetActivity };

/** Called once when a real visit reaches its destination or is cancelled. */
export type VisitArrival = (actor: number, at: { x: number; z: number } | null) => void;

export type Residents = {
  group: THREE.Group;
  setCount: (n: number) => void;
  setWorld: (world: NavWorld) => void;
  setPlaces: (places: Place[]) => void;
  setRests: (rests: readonly SeatRest[]) => void;
  setNight: (night: boolean) => void;
  setMeeting: (meeting: Meeting) => void;
  /** A resident really went there (from the simulation). `buying` puts them in the line; otherwise they only come to look. */
  sendTo: (resident: number, placeId: string, buying?: boolean, onArrival?: VisitArrival) => number | null;
  update: (dt: number, time: number) => void;
  /** People currently standing in line at a place (for tests and debugging). */
  queueLength: (placeId: string) => number;
  serving: (placeId: string, resident: number) => boolean;
  /** Where everyone is, in tile space, and what they are doing (for tests and debugging). */
  snapshot: () => ResidentSnapshot[];
  residentAt: (index: number) => ResidentSnapshot | null;
  spotlight: (id: number | null) => void;
  ready: Promise<void>;
  dispose: () => void;
};

type Mode = 'idle' | 'walk' | 'queue' | 'watch' | 'sit';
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
  stepPhase: number;
  stride: number;
  /** Distance walked out from the door along the queue, in tiles. */
  linePosition: number;
  /** Small sideways offset so people on the same street do not walk in a single file. */
  lane: number;
};

type Spot = { door: [number, number]; dir: [number, number]; line: [number, number][]; ring: [number, number][]; queue: number[]; serve: number; staff?: number };

const QUEUE_GAP = 0.36;
const SERVE_SECONDS = 2.4;
const DIRS: [number, number][] = [
  [1, 0],
  [-1, 0],
  [0, 1],
  [0, -1],
];

export const createResidents = (field: TerrainField, seed: number, maxResidents = 40): Residents => {
  const group = new THREE.Group();
  group.name = 'residents';
  const half = field.size / 2;

  const MAX_STAFF = 48;
  const crowd = chibiCrowd(group, maxResidents, MAX_STAFF);
  const appearances: Look[] = [];
  const visible = new Set<number>();
  let spotlight: number | null = null;
  let staffAt: { x: number; z: number; yaw: number; phase: number; look: Look }[] = [];

  let world: NavWorld = { size: field.size, blocked: new Uint8Array(field.size * field.size).fill(1), road: new Uint8Array(field.size * field.size) };
  let component = new Int32Array(world.blocked.length);
  let componentSize: number[] = [0];
  let places: Place[] = [];
  let signs: Place[] = [];
  let placesById = new Map<string, Place>();
  const spots = new Map<string, Spot>();
  const walkers: Walker[] = [];
  let night = false;
  let clock = 0;
  let lastMeeting = -Infinity;
  let gathering: { plan: Meeting; deadline: number; talking: number } | undefined;
  const activities = new Map<number, StreetActivity>();
  const nextSign = new Map<number, number>();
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
          const ng = g[cur] + cost * (night && world.light && !world.light[k] ? 1.3 : 1);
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
    while (line.length < 1 + Math.ceil(maxResidents * QUEUE_GAP)) {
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
  const resting = new Map<number, SeatRest>();
  let lastRestSlice = -Infinity;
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

  const endGathering = (except?: number) => {
    if (!gathering) return;
    const { speaker, listener, siteId } = gathering.plan;
    gathering = undefined;
    for (const i of [speaker, listener]) {
      activities.delete(i);
      const w = walkers[i];
      if (i !== except && w?.goal === siteId) {
        w.path = []; w.goal = null; w.mode = 'idle'; w.timer = .6;
      }
    }
  };
  const meetingMember = (i: number) => gathering?.plan.speaker === i || gathering?.plan.listener === i;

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
    if (place.advertises) {
      // A sign has one reading position. Other passers-by continue their outing.
      if (walkers.some((w, other) => other !== i && w.goal === id && (w.mode === 'watch' || w.mode === 'walk'))) return false;
      const [x, z] = spot.door;
      const towardX = Math.sign(place.x0 + place.w/2 - (x+.5)) * .3;
      const towardZ = Math.sign(place.y0 + place.d/2 - (z+.5)) * .3;
      return clear(x, z) && walkTo(i, x, z, id, toWorld(x)+towardX, toWorld(z)+towardZ);
    }
    if (spot.ring.length === 0) return false;
    const w = walkers[i];
    const area = component[toTile(w.z) * world.size + toTile(w.x)];
    const accessible = spot.ring.filter(([x, y]) => component[y * world.size + x] === area);
    if (!accessible.length) return false;
    const [rx, ry] = accessible[Math.floor(rand(i) * accessible.length)];
    return walkTo(i, rx, ry, id, toWorld(rx) + (rand(i) - 0.5) * 0.5, toWorld(ry) + (rand(i) - 0.5) * 0.5);
  };

  /** A browser looks in from the street, leaving the door and the active queue to customers. */
  const storefront = (w: Walker, id: string): [number, number] | undefined => {
    const target = placesById.get(id), spot = spots.get(id);
    if (!spot || target?.kind !== 'shop') return;
    const area = component[toTile(w.z) * world.size + toTile(w.x)];
    let best: [number, number] | undefined, bestScore = Infinity;
    for (const tile of spot.ring) {
      const [x,z] = tile;
      const dx = Math.max(0, target.x0-x, x-(target.x0+target.w-1));
      const dz = Math.max(0, target.y0-z, z-(target.y0+target.d-1));
      if (dx+dz !== 1 || component[z*world.size+x] !== area) continue;
      const atDoor = x === spot.door[0] && z === spot.door[1];
      const inLine = spot.queue.length && spot.line.slice(0, 1+Math.ceil(spot.queue.length*QUEUE_GAP)).some(([lx,lz])=>lx===x && lz===z);
      const score = Math.hypot(toWorld(x)-w.x,toWorld(z)-w.z) + (atDoor || inLine ? world.size : 0);
      if (score < bestScore) { best = tile; bestScore = score; }
    }
    return best;
  };

  /** What an idle resident does next: usually visit somewhere, in proportion to how busy places really are. */
  const decide = (i: number): void => {
    const w = walkers[i];
    if (signs.length && clock >= (nextSign.get(i) ?? 0) && rand(i) < .32) {
      const sign = signs.find(p => Math.hypot(w.x + half - p.x0 - p.w/2, w.z + half - p.y0 - p.d/2) <= 4);
      if (sign && goToPlace(i, sign.id)) return;
    }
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
      appearances[i] ??= chibiLook(seed, i);
      const phase = hash2(i, 5, seed) * 6;
      walkers.push({ x: 0, z: 0, yaw: hash2(i, 7, seed) * 6.28, speed: 0.42 + hash2(i, 3, seed) * 0.36, phase, mode: 'idle', timer: 0, path: [], goal: null, moving: false, stepPhase: phase, stride: 0, linePosition: 0, lane: (hash2(i, 6, seed) - 0.5) * 0.3 });
      place(i);
    }
  };

  const syncCount = (): void => {
    count = componentSize.length > 1 ? requestedCount : 0;
    if (gathering && (gathering.plan.speaker >= count || gathering.plan.listener >= count)) endGathering();
    if (walkers.length > count) {
      for (let i = count; i < walkers.length; i++) {
        finishVisit(i, null);
        leave(i);
        buyers.delete(i);
        resting.delete(i);
        activities.delete(i);
        nextSign.delete(i);
      }
      walkers.length = count;
    }
    ensure(count);
    if (!count) crowd.reset();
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
    // One complete toy stride per .46 world units, including short moves in a queue.
    w.stepPhase = (w.stepPhase + step * (Math.PI * 2 / .46)) % (2 * Math.PI);
    face(w, tx, tz, dt);
    return false;
  };

  const seatLift = (w: Walker, id: number) => {
    const seat = w.mode === 'sit' && w.goal && placesById.get(w.goal)?.seat;
    if (!seat) return 0;
    // Objects rest on the terrain under their centre. The model's seated hips start .112 above its origin.
    return field.heightAt(seat.baseX-half, seat.baseZ-half) - .015 + seat.height -
      .112 * appearances[id].scale - Math.max(0,field.heightAt(w.x,w.z));
  };
  const tileSnapshot = (w: Walker, id: number): ResidentSnapshot => ({ x: w.x + half, z: w.z + half, yaw: w.yaw, mode: w.mode, goal: w.goal, visible: visible.has(id),
    activity: activities.get(id),
    ...(w.mode === 'sit' ? { lift: seatLift(w,id), likedShop: resting.get(id)?.shopId } : {}) });

  return {
    group,
    ready: crowd.ready,
    spotlight: id => { spotlight = id; },
    setCount: (n) => {
      requestedCount = Math.min(MAX_POPULATION, Math.max(0, Math.floor(n)));
      syncCount();
    },
    setNight: value => { night = value; },
    setWorld: (next) => {
      endGathering();
      activities.clear();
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
      signs = places.filter(p => p.advertises);
      placesById = new Map(next.map((p) => [p.id, p]));
      if (gathering) {
        const { siteId, shopId } = gathering.plan;
        if (!placesById.has(siteId) || (shopId && placesById.get(shopId)?.kind !== 'shop')) endGathering();
      }
      walkers.forEach((w, i) => {
        const activity = activities.get(i);
        if (activity?.shopId && (placesById.get(activity.shopId)?.kind !== 'shop' ||
            (activity.kind === 'reading' && placesById.get(w.goal ?? '')?.advertises !== activity.shopId))) {
          activities.delete(i);
        }
        const rest = resting.get(i);
        if (rest) {
          const seat = placesById.get(rest.seatId)?.seat;
          if (!seat || seat.baseX !== rest.x || seat.baseZ !== rest.z) {
            resting.delete(i);
            if (w.goal === rest.seatId) { w.goal = null; w.mode = 'idle'; w.path = []; w.timer = 0; }
          } else if (w.mode === 'sit' && w.goal === rest.seatId) {
            w.x = seat.x-half; w.z = seat.z-half; w.yaw = seat.yaw;
          }
        }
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
          staffAt.push({ x: toWorld(sp.door[0]) - dx * 0.34 + -dz * side, z: toWorld(sp.door[1]) - dz * 0.34 + dx * side,
            yaw: Math.atan2(dx, dz), phase: made * 1.7, look: { ...chibiLook(seed ^ hashString(p.id), k, true), shop: p.id } });
        }
      }
    },
    setRests: (rests) => {
      const reserved = new Set(Array.from(resting.values(), r => r.seatId));
      for (const rest of rests) {
        const seat = placesById.get(rest.seatId)?.seat;
        if (rest.slice <= lastRestSlice || !seat || seat.baseX !== rest.x || seat.baseZ !== rest.z ||
            !walkers[rest.resident] || resting.has(rest.resident) || reserved.has(rest.seatId)) continue;
        if (meetingMember(rest.resident)) endGathering();
        activities.delete(rest.resident);
        resting.set(rest.resident, rest);
        reserved.add(rest.seatId);
      }
      for (const rest of rests) lastRestSlice = Math.max(lastRestSlice, rest.slice);
    },
    setMeeting: plan => {
      if (gathering || plan.slice <= lastMeeting || plan.speaker === plan.listener ||
          !placesById.has(plan.siteId) || !clear(plan.x, plan.z) ||
          (plan.shopId && placesById.get(plan.shopId)?.kind !== 'shop')) return;
      const pair = [plan.speaker, plan.listener];
      if (pair.some(i => !walkers[i] || resting.has(i) || arrivals.has(i) || buyers.has(i))) return;
      const paths = pair.map(i => findPath(toTile(walkers[i].x), toTile(walkers[i].z), plan.x, plan.z));
      if (!paths[0] || !paths[1]) return;
      pair.forEach((id, side) => {
        activities.delete(id);
        const w = walkers[id];
        w.path = [...paths[side]!, toWorld(plan.x) + (side ? .29 : -.29), toWorld(plan.z)];
        w.goal = plan.siteId;
        w.mode = 'walk';
      });
      lastMeeting = plan.slice;
      gathering = { plan, deadline: clock + 90, talking: 0 };
    },
    sendTo: (resident, placeId, buying = false, onArrival) => {
      const target = placesById.get(placeId);
      if (!target || (buying && target.kind !== 'shop')) return null;
      if (!Number.isInteger(resident) || resident < 0 || resident >= count || buyers.has(resident) || arrivals.has(resident)) return null;
      const wasSeated = walkers[resident].mode === 'sit';
      if (!goToPlace(resident, placeId, buying)) return null;
      if (meetingMember(resident)) endGathering(resident);
      activities.delete(resident);
      if (wasSeated) resting.delete(resident);
      if (onArrival) arrivals.set(resident, onArrival);
      return resident;
    },
    queueLength: (placeId) => spots.get(placeId)?.queue.length ?? 0,
    serving: (placeId, resident) => {
      const spot = spots.get(placeId);
      return spot?.queue[0] === resident && spot.serve > 0;
    },
    snapshot: () => walkers.slice(0, count).map(tileSnapshot),
    residentAt: (index) => index < count && walkers[index] ? tileSnapshot(walkers[index], index) : null,
    update: (dt, time) => {
      clock += dt;
      if (gathering) {
        const { speaker, listener, shopId } = gathering.plan;
        const a = walkers[speaker], b = walkers[listener];
        if (clock >= gathering.deadline || gathering.talking >= 6) endGathering();
        else if (a.mode === 'watch' && b.mode === 'watch' && Math.hypot(a.x-b.x, a.z-b.z) < 1) {
          if (!gathering.talking) {
            activities.set(speaker, { kind: shopId ? 'recommending' : 'greeting', peer: listener, shopId });
            activities.set(listener, { kind: shopId ? 'listening' : 'greeting', peer: speaker, shopId });
          }
          gathering.talking += dt;
        }
      }
      crowd.reset();
      // Keep an actual position for every islander. Reserve a draw slot for the person being
      // inspected, then for live transactions. Unseen bystanders rest where they last stood.
      visible.clear();
      if (spotlight !== null && spotlight < count) visible.add(spotlight);
      for (const id of buyers) if (visible.size < maxResidents) visible.add(id);
      for (const id of arrivals.keys()) if (visible.size < maxResidents) visible.add(id);
      if (gathering) {
        const pair = [gathering.plan.speaker, gathering.plan.listener];
        if (visible.size + pair.filter(id => !visible.has(id)).length <= maxResidents)
          for (const id of pair) visible.add(id);
      }
      for (const id of resting.keys()) if (visible.size < maxResidents) visible.add(id);
      for (let id = 0; id < count && visible.size < maxResidents; id++) visible.add(id);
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
        const rest = resting.get(i);
        if (!visible.has(i) && !buyers.has(i) && !arrivals.has(i) && !rest && !meetingMember(i) &&
            !activities.has(i) && !(w.goal && placesById.get(w.goal)?.advertises)) continue;
        const seat = rest && placesById.get(rest.seatId)?.seat;
        if (rest && seat && w.goal !== rest.seatId && !buyers.has(i) && !arrivals.has(i)) {
          // Approach the front edge on foot before turning to sit against the backrest.
          const ax = seat.x + Math.sin(seat.yaw)*.34, az = seat.z + Math.cos(seat.yaw)*.34;
          const canApproach = free(Math.floor(ax),Math.floor(az)) && free(Math.floor(seat.x),Math.floor(seat.z));
          if (canApproach && walkTo(i, Math.floor(ax),Math.floor(az),rest.seatId,ax-half,az-half)) {
            w.path.push(seat.x-half,seat.z-half);
          } else if (!walkTo(i,Math.floor(seat.x),Math.floor(seat.z),rest.seatId,seat.x-half,seat.z-half)) resting.delete(i);
        }
        if (w.mode === 'sit') {
          w.timer -= dt;
          if (w.timer <= 0 || !seat) {
            resting.delete(i);
            w.mode = 'idle';
            w.timer = 0;
            w.goal = null;
          }
        } else if (w.mode === 'idle') {
          w.timer -= dt;
          // Look around a little while standing.
          w.yaw += Math.sin(time * 0.7 + w.phase) * dt * 0.5;
          if (w.timer <= 0) decide(i);
        } else if (w.mode === 'walk') {
          if (w.path.length === 0) {
            const spot = w.goal ? spots.get(w.goal) : undefined;
            const target = w.goal ? placesById.get(w.goal) : undefined;
            if (rest && seat && w.goal === rest.seatId && !arrivals.has(i) && !buyers.has(i)) {
              w.x = seat.x-half;
              w.z = seat.z-half;
              w.yaw = seat.yaw;
              w.mode = 'sit';
              w.stride = 0;
              w.timer = 7 + 5 * rand(i);
            } else if (spot && target?.kind === 'shop' && buyers.has(i)) {
              spot.queue.push(i);
              w.linePosition = 0;
              w.mode = 'queue';
            } else if (spot && target) {
              w.mode = 'watch';
              w.timer = 3.5 + rand(i) * 4;
              if (arrivals.has(i)) finishVisit(i, { x: w.x + half, z: w.z + half });
              else if (!meetingMember(i) && target.advertises && clock >= (nextSign.get(i) ?? 0)) {
                if (storefront(w, target.advertises)) {
                  activities.set(i, { kind: 'reading', shopId: target.advertises });
                  nextSign.set(i, clock + 65);
                  w.timer = 3;
                }
              } else if (activities.get(i)?.kind === 'following') {
                activities.set(i, { kind: 'browsing', shopId: target.id });
              }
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
          const activity = activities.get(i);
          if (activity && 'peer' in activity) {
            const other = walkers[activity.peer];
            face(w, other.x, other.z, dt);
          } else if (target) face(w, target.x0 + target.w / 2 - half, target.y0 + target.d / 2 - half, dt);
          if (!meetingMember(i)) w.timer -= dt;
          if (w.timer <= 0 || !target) {
            activities.delete(i);
            const windowTile = activity?.kind === 'reading' && target?.advertises === activity.shopId ? storefront(w,activity.shopId) : null;
            if (windowTile && activity?.shopId && walkTo(i, ...windowTile, activity.shopId)) {
              activities.set(i, { kind: 'following', shopId: activity.shopId });
            } else {
              w.mode = 'idle';
              w.timer = 0.3;
              w.goal = null;
            }
          }
        }

        w.stride = w.moving ? Math.min(1, w.stride + dt * 10) : Math.max(0, w.stride - dt * 8);
        const y = Math.max(0, field.heightAt(w.x, w.z));
        if (visible.has(i)) crowd.draw(appearances[i], w.x, y + seatLift(w,i), w.z, w.yaw, w.stride ? w.stepPhase : null, w.mode === 'sit', w.stride);
      }
      for (const st of staffAt) {
        const idle = Math.sin(time * 2 + st.phase);
        const y = Math.max(0, field.heightAt(st.x, st.z)) + .002 * idle;
        crowd.draw(st.look, st.x, y, st.z, st.yaw + Math.sin(time * .7 + st.phase) * .25, null);
      }
      crowd.upload();
    },
    dispose: () => {
      for (const actor of arrivals.keys()) finishVisit(actor, null);
      crowd.dispose();
    },
  };
};
