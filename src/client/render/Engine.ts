import * as THREE from 'three';
import { registerAssets, type AssetDef } from '../../shared/assets/catalog';
import { AMENITIES, amenityOf } from '../../shared/economy/amenity';
import type { PlacedObject } from '../../shared/world/islandGenerator';
import type { TerrainGrid } from '../../shared/world/terrain';
import { createCameraRig, type CameraRig } from './camera/cameraRig';
import { MOODS, lerpMood, moodAtHour, moodNameAtHour, sunDirection, type Mood, type MoodName } from './lighting/moods';
import { buildObjects, getKitModel, isViewTarget, terrainHintsFor, type ObjectRenderer } from './objects/objectRenderer';
import { createThumbnailer, type Thumbnailer } from './objects/thumbnail';
import { createLotFx } from './fx/lotFx';
import { createSmoke } from './fx/smoke';
import { createSpray } from './fx/spray';
import { ownerColor } from './landColors';
import { blocksWalking, getBuiltinAsset } from '../../shared/assets/catalog';
import { rectOf } from '../../shared/world/editor';
import { Terrain } from '../../shared/world/terrain';
import { createResidents, type NavWorld, type Residents, type VisitArrival } from './residents/residents';
import { createPostFx, type PostFx } from './post/postFx';
import { QUALITY, type QualitySettings, type QualityTier } from './quality';
import { sharedUniforms } from './shader/common';
import { buildTerrainField, type TerrainField } from './terrain/terrainField';
import { buildTerrainMesh, type TerrainMesh } from './terrain/terrainMesh';
import { buildVegetation, type Vegetation } from './vegetation/grass';
import { buildWater, type Water } from './water/water';

export type IslandScene = {
  seed: number;
  grid: TerrainGrid;
  objects: PlacedObject[];
};

export type EngineOptions = {
  quality: QualityTier;
  /** False for the inline feed view: no input capture, slow auto-orbit. */
  interactive: boolean;
  adaptiveResolution?: boolean;
  initialMood?: MoodName;
};

/** How pointer input is split between the camera and the editor. */
export type InputMode = 'view' | 'edit-hand' | 'edit-draw';

export type Ghost = {
  assetId: string;
  /** Tile-space center. */
  x: number;
  z: number;
  rot: number;
  scale: number;
  valid: boolean;
};

export type EngineStats = {
  fps: number;
  drawCalls: number;
  triangles: number;
  pixelRatio: number;
  tufts: number;
  quality: QualityTier;
  frameMs: number;
  buildMs: number;
  maxBuildMs: number;
};

/**
 * The rendering engine. It knows nothing about gameplay rules: it is handed an
 * island (tiles + placed objects) and draws it. Simulation lives in src/shared.
 */
export class Engine {
  readonly renderer: THREE.WebGLRenderer;
  readonly scene = new THREE.Scene();
  readonly rig: CameraRig;
  readonly settings: QualitySettings;
  onSelect: ((object: PlacedObject | null, ground: { x: number; z: number } | null) => void) | null = null;
  /** Number of frames rendered; tests wait on this. */
  frames = 0;
  /** Changes when the camera, canvas size, or sampled ground heights change. */
  groundProjectionRevision = 0;

  private readonly canvas: HTMLCanvasElement;
  private readonly sun = new THREE.DirectionalLight('#ffffff', 3);
  private readonly hemi = new THREE.HemisphereLight('#ffffff', '#ffffff', 1.5);
  private readonly post: PostFx;
  private last = 0;
  private readonly raycaster = new THREE.Raycaster();
  private readonly background = new THREE.Color();
  private field: TerrainField | null = null;
  private terrain: TerrainMesh | null = null;
  private water: Water | null = null;
  private vegetation: Vegetation | null = null;
  private objects: ObjectRenderer | null = null;
  private removalEffects = new Map<string, ObjectRenderer>();
  private mood: Mood;
  private moodName: MoodName;
  private moodTween: { from: Mood; to: Mood; t: number; dur: number } | null = null;
  private gridTarget = 0;
  private inputMode: InputMode = 'view';
  private ghostMesh: THREE.Mesh | null = null;
  private readonly ghostMaterial = new THREE.MeshBasicMaterial({ color: '#8fe3a0', transparent: true, opacity: 0.6, depthWrite: false });
  private readonly cursorMaterial = new THREE.MeshBasicMaterial({ color: '#ffffff', transparent: true, opacity: 0.45, depthTest: false, depthWrite: false });
  private readonly cursor: THREE.InstancedMesh;
  private readonly landMine: THREE.InstancedMesh;
  private readonly landOthers: THREE.InstancedMesh;
  /** Bright border around the player's own land. */
  private readonly landEdge: THREE.InstancedMesh;
  /** Milliseconds the last island rebuild took (profiling). */
  lastBuildMs = 0;
  /** Slowest rebuild since this was last reset (profiling). */
  maxBuildMs = 0;
  private shownObjects: PlacedObject[] | null = null;
  private shownTiles: Uint8Array | null = null;
  private seatingPending = false;
  private thumbnailer: Thumbnailer | null = null;
  private readonly lotFx = createLotFx();
  private readonly frameListeners = new Set<() => void>();
  private readonly smoke = createSmoke();
  private readonly spray = createSpray();
  private residents: Residents | null = null;
  private population = 0;
  private shadowClock = 0;
  private lastPlaces: { objectId: string; licensed: boolean; attraction: number; visitorsToday: number; isNew: boolean }[] = [];
  private lotRect: { x0: number; y0: number; w: number; d: number } | null = null;
  private lotBusy = false;
  /** How dark the surroundings of the lot are right now, and where that is heading. */
  private spot = 0;
  private spotTarget = 0;
  private spotHold = 0;
  private lotActive: { x0: number; y0: number; w: number; d: number } | null = null;
  private choosing = false;
  /** True when the active rectangle is only the tile under the pointer, not a marked lot. */
  hoverOnly = false;
  private buildLand: { x0: number; y0: number; w: number; d: number }[] = [];
  private lightLandWhileChoosing = false;
  private skipPacing = 0;
  private raf = 0;
  private running = false;
  private visible = true;
  private width = 1;
  private height = 1;
  private resScale = 1;
  private frameEma = 1 / 60;
  private adaptTimer = 0;
  private readonly adaptive: boolean;
  private readonly cleanup: (() => void)[] = [];
  private fps = 60;

  constructor(canvas: HTMLCanvasElement, opts: EngineOptions, islandTiles = 40) {
    this.canvas = canvas;
    this.settings = QUALITY[opts.quality];
    this.adaptive = opts.adaptiveResolution ?? true;
    this.moodName = opts.initialMood ?? 'day';
    this.mood = MOODS[this.moodName];

    this.renderer = new THREE.WebGLRenderer({
      canvas,
      antialias: false,
      alpha: false,
      powerPreference: 'high-performance',
      stencil: false,
    });
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.NeutralToneMapping;
    this.renderer.shadowMap.enabled = this.settings.shadows;
    this.renderer.shadowMap.type = THREE.PCFShadowMap;
    this.renderer.shadowMap.autoUpdate = false;
    // The composer renders several passes per frame; count them all.
    this.renderer.info.autoReset = false;

    this.rig = createCameraRig(canvas, islandTiles);
    const projectionChanged = (): void => { this.groundProjectionRevision++; };
    this.rig.controls.addEventListener('change', projectionChanged);
    this.cleanup.push(() => this.rig.controls.removeEventListener('change', projectionChanged));
    this.rig.setInteractive(opts.interactive);
    this.rig.setCinematic(!opts.interactive);

    // Light rig: one warm shadow-casting sun + sky/ground hemisphere fill.
    const s = islandTiles * 0.4;
    this.sun.castShadow = this.settings.shadows;
    this.sun.shadow.mapSize.setScalar(this.settings.shadowMapSize);
    const sc = this.sun.shadow.camera;
    sc.left = -s;
    sc.right = s;
    sc.top = s;
    sc.bottom = -s;
    sc.near = 1;
    sc.far = 160;
    this.sun.shadow.bias = -0.0005;
    this.sun.shadow.normalBias = 0.035;
    this.sun.shadow.radius = 3.2;
    this.scene.add(this.sun, this.sun.target, this.hemi);
    this.scene.background = this.background;

    this.post = createPostFx(this.renderer, this.scene, this.rig.camera, {
      bloom: this.settings.bloom,
      tiltShift: this.settings.tiltShift,
      msaa: this.settings.msaa,
    });

    const tile = new THREE.PlaneGeometry(0.94, 0.94);
    tile.rotateX(-Math.PI / 2);
    this.cursor = new THREE.InstancedMesh(tile, this.cursorMaterial, 36);
    this.cursor.count = 0;
    this.cursor.renderOrder = 6;
    this.cursor.frustumCulled = false;
    this.scene.add(this.cursor);
    // Land ownership overlay (build mode): the player's tiles in soft white, other players' in coral.
    const landTile = new THREE.PlaneGeometry(0.98, 0.98);
    landTile.rotateX(-Math.PI / 2);
    const landMesh = (color: string, opacity: number): THREE.InstancedMesh => {
      const mesh = new THREE.InstancedMesh(landTile, // Drawn on the ground, behind whatever stands on it: the tint and the border never cover what is being built.
      new THREE.MeshBasicMaterial({ color, transparent: true, opacity, depthTest: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 }), 700);
      mesh.count = 0;
      mesh.renderOrder = 4;
      mesh.frustumCulled = false;
      this.scene.add(mesh);
      return mesh;
    };
    this.landMine = landMesh('#fff7dc', 0.07);
    this.landOthers = landMesh('#ffffff', 0.4);
    const edgeStrip = new THREE.PlaneGeometry(1.06, 0.05);
    edgeStrip.rotateX(-Math.PI / 2);
    this.landEdge = new THREE.InstancedMesh(edgeStrip, new THREE.MeshBasicMaterial({ color: '#fff3c2', transparent: true, opacity: 0.8, depthTest: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -3, polygonOffsetUnits: -3 }), 480);
    this.landEdge.count = 0;
    this.landEdge.renderOrder = 5;
    this.landEdge.frustumCulled = false;
    this.scene.add(this.landEdge);

    this.scene.add(this.lotFx.group);
    this.scene.add(this.smoke.mesh);
    this.scene.add(this.spray.mesh);

    this.applyMood(this.mood);
    this.bindEvents(opts.interactive);
  }

  /**
   * Shows an island. Everything is created once; later calls only update what
   * changed: the terrain field recomputes a window around the edited tiles and
   * animates toward it, grass is re-scattered for those tiles only, and
   * objects are rebuilt only when the object list changed.
   *
   * `midStroke` skips re-seating objects on the terrain while a brush stroke
   * is still in progress (done once when the stroke ends).
   */
  setIsland(island: IslandScene, midStroke = false): void {
    const t0 = performance.now();
    const { grid } = island;
    // Undo or Cancel can put the object back before its exit animation finishes.
    for (const id of this.removalEffects.keys()) {
      if (island.objects.some(object => object.id === id)) this.endRemovalEffect(id);
    }
    const reuse =
      this.field !== null &&
      this.terrain !== null &&
      this.vegetation !== null &&
      this.shownTiles !== null &&
      this.field.size === grid.width &&
      this.field.seed === island.seed;
    const previousObjects = this.shownObjects;
    const samePlacements = island.objects === previousObjects || (previousObjects?.length === island.objects.length &&
      island.objects.every((o, i) => {
        const p = previousObjects[i];
        return o === p || (o.id === p.id && o.assetId === p.assetId && o.x === p.x && o.z === p.z &&
          o.rot === p.rot && o.scale === p.scale && o.floors === p.floors && o.owner === p.owner);
      }));
    const objectsChanged = !samePlacements || !!this.objects?.assetsChanged();
    let spawned: Set<string> | undefined;

    if (reuse && this.field && this.vegetation && this.shownTiles) {
      // Bounding box of the tiles that differ from what is on screen.
      const prev = this.shownTiles;
      const next = grid.tiles;
      let x0 = grid.width;
      let y0 = grid.height;
      let x1 = -1;
      let y1 = -1;
      for (let i = 0; i < next.length; i++) {
        if (next[i] === prev[i]) continue;
        const x = i % grid.width;
        const y = (i / grid.width) | 0;
        if (x < x0) x0 = x;
        if (x > x1) x1 = x;
        if (y < y0) y0 = y;
        if (y > y1) y1 = y;
      }
      const dirty = x1 >= 0 ? { x0, y0, x1, y1 } : null;
      if (dirty || objectsChanged) {
        this.seatingPending = true;
        this.field.update(grid, terrainHintsFor(island.objects), dirty, objectsChanged);
        // Occlusion under objects affects grass everywhere near them.
        this.vegetation.refresh(objectsChanged ? null : dirty && { x0: dirty.x0 - 2, y0: dirty.y0 - 2, x1: dirty.x1 + 2, y1: dirty.y1 + 2 });
      } else if (midStroke || !this.seatingPending) return;
      if (dirty) prev.set(next);
      if (objectsChanged && this.shownObjects) {
        const before = new Set(this.shownObjects.map((o) => o.id));
        spawned = new Set(island.objects.filter((o) => !before.has(o.id)).map((o) => o.id));
        // A wholesale replacement (load, undo of many things) should not pop every object.
        if (spawned.size > 12) spawned = undefined;
      }
    } else {
      this.disposeIsland();
      this.seatingPending = true;
      const hints = terrainHintsFor(island.objects);
      this.field = buildTerrainField(grid, { res: this.settings.fieldResolution, seed: island.seed, flatten: hints.flatten, occluders: hints.occluders });
      this.terrain = buildTerrainMesh(this.field, this.settings.terrainSubdivisions);
      this.terrain.grid.value = this.gridTarget;
      this.water = buildWater(this.field);
      this.vegetation = buildVegetation(this.field, {
        seed: island.seed,
        grid: this.terrain.grid,
        spacing: this.settings.grassSpacing,
        flowers: this.settings.flowers,
      });
      this.residents = createResidents(this.field, island.seed);
      this.residents.setCount(this.population);
      this.scene.add(this.terrain.mesh, this.water.mesh, this.vegetation.group, this.residents.group);
      this.shownTiles = grid.tiles.slice();
    }
    this.groundProjectionRevision++;
    const field = this.field;
    if (!field) return;

    if (!this.objects || objectsChanged || (!midStroke && this.seatingPending)) {
      if (this.objects) {
        this.scene.remove(this.objects.group);
        this.objects.dispose();
      }
      this.objects = buildObjects(island.objects, field, spawned);
      this.shownObjects = island.objects;
      this.scene.add(this.objects.group);
      this.smoke.setEmitters(this.objects.smokePoints);
      this.spray.setEmitters(this.objects.sprayPoints);
      this.renderer.shadowMap.needsUpdate = true;
    }
    // People walk around whatever now stands on the island (not while a brush stroke is still going).
    if (this.residents && !midStroke) {
      this.residents.setWorld(this.navWorld(island));
      this.setPlaces(this.lastPlaces);
      this.seatingPending = false;
    }
    this.applyMood(this.mood);
    this.lastBuildMs = Math.round((performance.now() - t0) * 10) / 10;
    this.maxBuildMs = Math.max(this.maxBuildMs, this.lastBuildMs);
    // A rebuild is a one-off hitch, not a sign that the device is slow.
    this.skipPacing = 3;
  }

  setMood(name: MoodName, seconds = 1.6): void {
    if (name === this.moodName && !this.moodTween) return;
    this.moodName = name;
    this.moodTween = { from: this.mood, to: MOODS[name], t: 0, dur: Math.max(0.001, seconds) };
  }

  /** Sets the light for an hour of the island day (0..24). Meant to be called every second or so. */
  setTimeOfDay(hour: number): void {
    this.moodTween = null;
    this.moodName = moodNameAtHour(hour);
    this.mood = moodAtHour(hour);
    this.applyMood(this.mood);
    this.renderer.shadowMap.needsUpdate = true;
  }

  getMood(): MoodName {
    return this.moodName;
  }

  setGridVisible(on: boolean): void {
    this.gridTarget = on ? 1 : 0;
  }

  setCinematic(on: boolean): void {
    this.rig.setCinematic(on);
    if (on) this.rig.overview(1.6);
  }

  focusObject(id: string): void {
    const pos = this.objects?.worldPositionOf(id);
    if (!pos || !this.objects) return;
    const h = this.objects.heightOf(id);
    const object = this.shownObjects?.find(o => o.id === id);
    const asset = object && getBuiltinAsset(object.assetId);
    const radius = asset ? AMENITIES[amenityOf(asset)].radius : 0;
    const detailZoom = THREE.MathUtils.clamp(5.2 / Math.max(1, h), 2.2, 4.2);
    const { right, top } = this.rig.camera;
    const zoom = radius ? Math.min(detailZoom, right * .88 / radius, top * .78 / radius) : detailZoom;
    this.rig.focus(new THREE.Vector3(pos.x, pos.y + h * 0.4, pos.z), Math.max(this.rig.controls.minZoom, zoom));
  }

  overview(): void {
    this.rig.overview();
  }

  /**
   * 'view': drag pans, click selects buildings.
   * 'edit-hand': same camera, but clicks are left to the editor.
   * 'edit-draw': one-finger / left-button drags belong to the editor (brush,
   * placement); the camera keeps wheel zoom, right-drag turn, two-finger pan.
   */
  setInputMode(mode: InputMode): void {
    this.inputMode = mode;
    const c = this.rig.controls;
    const draw = mode === 'edit-draw';
    c.mouseButtons = {
      LEFT: draw ? (null as unknown as THREE.MOUSE) : THREE.MOUSE.PAN,
      MIDDLE: THREE.MOUSE.PAN,
      RIGHT: THREE.MOUSE.ROTATE,
    };
    c.touches = {
      ONE: draw ? (null as unknown as THREE.TOUCH) : THREE.TOUCH.PAN,
      TWO: draw ? THREE.TOUCH.DOLLY_PAN : THREE.TOUCH.DOLLY_ROTATE,
    };
  }

  /** Tile-space point on the ground under a screen position, or null off the map. */
  groundAt(clientX: number, clientY: number): { x: number; z: number } | null {
    if (!this.field) return null;
    const rect = this.canvas.getBoundingClientRect();
    const ndc = new THREE.Vector2(((clientX - rect.left) / rect.width) * 2 - 1, -((clientY - rect.top) / rect.height) * 2 + 1);
    this.raycaster.setFromCamera(ndc, this.rig.camera);
    const { origin, direction } = this.raycaster.ray;
    if (direction.y >= -1e-4) return null;
    // Fixed-point iteration against the height field (cheaper than a mesh raycast).
    let h = 0.15;
    let x = 0;
    let z = 0;
    for (let i = 0; i < 4; i++) {
      const t = (h - origin.y) / direction.y;
      x = origin.x + direction.x * t;
      z = origin.z + direction.z * t;
      h = Math.max(0, this.field.heightAt(x, z));
    }
    const half = this.field.size / 2;
    const tx = x + half;
    const tz = z + half;
    if (tx < 0 || tz < 0 || tx >= this.field.size || tz >= this.field.size) return null;
    return { x: tx, z: tz };
  }

  /** Which tiles can be walked on right now: land that nothing solid stands on. */
  private navWorld(island: IslandScene): NavWorld {
    const size = island.grid.width;
    const blocked = new Uint8Array(size * size);
    const road = new Uint8Array(size * size);
    const soft = new Uint8Array(size * size);
    for (let i = 0; i < blocked.length; i++) {
      if (island.grid.tiles[i] === Terrain.Sea) blocked[i] = 1;
      if (island.grid.tiles[i] === Terrain.Road) road[i] = 1;
    }
    for (const o of island.objects) {
      const def = getBuiltinAsset(o.assetId);
      if (!def || def.walkable || def.onWater) continue;
      // The same rule as the economy's (blocksWalking): walls block, a tree or a bench is walked around.
      const layer = blocksWalking(def) ? blocked : soft;
      const r = rectOf(o, def);
      for (let y = r.y0; y < r.y0 + r.d; y++)
        for (let x = r.x0; x < r.x0 + r.w; x++) if (x >= 0 && y >= 0 && x < size && y < size) layer[y * size + x] = 1;
    }
    return { size, blocked, road, soft };
  }

  /**
   * Tells the residents which places draw them and how strongly (from the
   * island's real books: today's visits, attraction, and whether it just opened).
   */
  setPlaces(places: { objectId: string; licensed: boolean; attraction: number; visitorsToday: number; isNew: boolean; staff?: number }[]): void {
    if (!this.residents || !this.shownObjects) return;
    const byId = new Map(this.shownObjects.map((o) => [o.id, o]));
    const out = [];
    for (const p of places) {
      const o = byId.get(p.objectId);
      const def = o && getBuiltinAsset(o.assetId);
      if (!o || !def) continue;
      const r = rectOf(o, def);
      const weight = p.licensed ? (1.5 + p.visitorsToday * 0.25) * (p.isNew ? 2.5 : 1) : p.attraction / 28 + p.visitorsToday * 0.12;
      out.push({ id: p.objectId, x0: r.x0, y0: r.y0, w: r.w, d: r.d, kind: p.licensed ? ('shop' as const) : ('landmark' as const), weight, staff: p.licensed ? (p.staff ?? 0) : 0 });
    }
    // Benches, fountains, statues and the like: idle residents stop by them too (see shared/economy/amenity.ts).
    const listed = new Set(out.map((x) => x.id));
    for (const o of this.shownObjects) {
      if (listed.has(o.id)) continue;
      const def = getBuiltinAsset(o.assetId);
      const linger = def ? AMENITIES[amenityOf(def)].linger : 0;
      if (!def || linger <= 0) continue;
      const r = rectOf(o, def);
      out.push({ id: o.id, x0: r.x0, y0: r.y0, w: r.w, d: r.d, kind: 'landmark' as const, weight: linger });
    }
    this.lastPlaces = places;
    this.residents.setPlaces(out);
  }

  /** The object was tapped: give it a quick wobble. */
  bounceObject(id: string): void {
    this.objects?.bounce(id);
  }

  /** Animates a temporary copy so Save, Undo and Cancel always act on the current draft. */
  vanishObject(object: PlacedObject): void {
    if (!this.field) return;
    this.endRemovalEffect(object.id);
    const effect = buildObjects([object], this.field);
    effect.glow.value = this.mood.glow;
    this.removalEffects.set(object.id, effect);
    this.scene.add(effect.group);
    effect.vanish(object.id, () => this.endRemovalEffect(object.id));
  }

  private endRemovalEffect(id: string): void {
    const effect = this.removalEffects.get(id);
    if (!effect) return;
    this.removalEffects.delete(id);
    this.scene.remove(effect.group);
    effect.dispose();
  }

  /** Where the residents are and what they are doing (for tests and debugging). */
  residentsSnapshot(): { x: number; z: number; mode: string; goal: string | null }[] {
    return this.residents?.snapshot() ?? [];
  }

  residentAt(index: number): ReturnType<Residents['residentAt']> {
    return this.residents?.residentAt(index) ?? null;
  }

  /** How many residents are out walking (capped by the quality tier). */
  setPopulation(n: number): void {
    this.population = Math.min(n, this.settings.tier === 'low' ? 10 : this.settings.tier === 'medium' ? 22 : 36);
    this.residents?.setCount(this.population);
  }

  /** A resident really went to this place (reported by the simulation): walk them there. */
  sendVisitor(resident: number, objectId: string, buying = false, onArrival?: VisitArrival): number | null {
    return this.residents?.sendTo(resident, objectId, buying, onArrival) ?? null;
  }

  /** Whether the front shopper has reached the counter and is being served. */
  servingVisitor(objectId: string, resident: number): boolean {
    return this.residents?.serving(objectId, resident) ?? false;
  }

  /** Picture of an asset rendered with the real kit and materials (PNG data URL, cached). */
  thumbnail(assetId: string, px = 128): string | null {
    if (!this.thumbnailer) this.thumbnailer = createThumbnailer(this.renderer);
    return this.thumbnailer.render(assetId, px);
  }

  /** Registers an asset definition and returns its picture (used by previews and the review gallery). */
  previewAsset(def: AssetDef, px = 128): string | null {
    registerAssets([def]);
    return this.thumbnail(def.id, px);
  }

  /** In the editor, even untouched scenery is selectable. */
  pickAt(clientX: number, clientY: number, all = true): PlacedObject | null {
    if (!this.objects) return null;
    const rect = this.canvas.getBoundingClientRect();
    const ndc = new THREE.Vector2(((clientX - rect.left) / rect.width) * 2 - 1, -((clientY - rect.top) / rect.height) * 2 + 1);
    this.raycaster.setFromCamera(ndc, this.rig.camera);
    const hit = this.objects.pick(this.raycaster, all);
    if (hit) return hit;
    // Thin or hollow shapes are easy to miss: the ground an object stands on counts as the object too.
    const g = this.groundAt(clientX, clientY);
    if (!g || !this.shownObjects) return null;
    const tx = Math.floor(g.x);
    const tz = Math.floor(g.z);
    let found: PlacedObject | null = null;
    for (const o of this.shownObjects) {
      const def = getBuiltinAsset(o.assetId);
      if (!def || (!all && !o.owner && !isViewTarget(def))) continue;
      const r = rectOf(o, def);
      if (tx < r.x0 || tz < r.y0 || tx >= r.x0 + r.w || tz >= r.y0 + r.d) continue;
      // Something built wins over a plant growing on the same tile.
      if (!found || def.category !== 'nature') found = o;
    }
    return found;
  }

  /** Translucent preview of an object about to be placed. */
  setGhost(ghost: Ghost | null): void {
    if (!ghost || !this.field) {
      if (this.ghostMesh) this.ghostMesh.visible = false;
      return;
    }
    const model = getKitModel(ghost.assetId);
    if (!model) {
      if (this.ghostMesh) this.ghostMesh.visible = false;
      return;
    }
    if (!this.ghostMesh) {
      this.ghostMesh = new THREE.Mesh(model.body, this.ghostMaterial);
      this.ghostMesh.renderOrder = 5;
      this.scene.add(this.ghostMesh);
    }
    this.ghostMesh.geometry = model.body;
    const half = this.field.size / 2;
    const wx = ghost.x - half;
    const wz = ghost.z - half;
    this.ghostMesh.visible = true;
    this.ghostMesh.position.set(wx, Math.max(0, this.field.heightAt(wx, wz)), wz);
    this.ghostMesh.rotation.y = ghost.rot;
    this.ghostMesh.scale.setScalar(ghost.scale);
    this.ghostMaterial.color.set(ghost.valid ? '#8fe3a0' : '#f08a7c');
  }

  /**
   * Puts the spotlight on a lot: the rest of the island dims, the lot gets a
   * glowing outline and rising motes. `busy` (a creation is underway) deepens
   * the dark, raises a column of light and pulls the camera in.
   */
  setLotFx(rect: { x0: number; y0: number; w: number; d: number } | null, busy = false, choosing = false): void {
    const wasBusy = this.lotBusy;
    this.lotRect = rect ?? this.lotRect;
    this.lotActive = rect;
    this.lotBusy = busy && rect !== null;
    this.choosing = choosing;
    this.refreshSpot();
    if (!rect || !this.field) {
      this.lotFx.set(null, false);
      return;
    }
    const half = this.field.size / 2;
    const cx = rect.x0 + rect.w / 2 - half;
    const cz = rect.y0 + rect.d / 2 - half;
    const ground = Math.max(0, this.field.heightAt(cx, cz));
    this.lotFx.set({ cx, cz, w: rect.w, d: rect.d, ground }, busy);
    // Glide in on the lot when work starts.
    if (this.lotBusy && !wasBusy) this.rig.focus(new THREE.Vector3(cx, ground + 0.6, cz), Math.max(this.rig.camera.zoom, 2.1), 1.3);
  }

  /**
   * The player's own land while building: it stays lit and everything else
   * steps back. `lightWhileChoosing` keeps it lit while a lot is being picked
   * (so it is obvious where a lot may go).
   */
  setBuildLand(claims: readonly { x0: number; y0: number; w: number; d: number }[], lightWhileChoosing: boolean): void {
    this.buildLand = claims.map((c) => ({ ...c }));
    this.lightLandWhileChoosing = lightWhileChoosing;
    this.refreshSpot();
  }

  /** For tests: how strongly the surroundings are dimmed and how many rectangles are lit. */
  spotState(): { amount: number; count: number } {
    return { amount: sharedUniforms.uSpotAmount.value, count: sharedUniforms.uSpotCount.value };
  }

  /** Glides the camera to frame the given land. */
  focusLand(claims: readonly { x0: number; y0: number; w: number; d: number }[]): void {
    if (!this.field || claims.length === 0) return;
    const half = this.field.size / 2;
    const x0 = Math.min(...claims.map((c) => c.x0));
    const y0 = Math.min(...claims.map((c) => c.y0));
    const x1 = Math.max(...claims.map((c) => c.x0 + c.w));
    const y1 = Math.max(...claims.map((c) => c.y0 + c.d));
    const cx = (x0 + x1) / 2 - half;
    const cz = (y0 + y1) / 2 - half;
    const span = Math.max(x1 - x0, y1 - y0);
    // Come in close, and aim a little in front of the land (towards the camera) so it sits in the open part of
    // the screen above the build panel instead of behind it.
    const zoom = THREE.MathUtils.clamp(19 / (span + 3), 1.8, 3.8);
    const lead = 0.6 + span * 0.16;
    const az = THREE.MathUtils.degToRad(38);
    this.rig.focus(new THREE.Vector3(cx + Math.sin(az) * lead, Math.max(0, this.field.heightAt(cx, cz)) + 0.3, cz + Math.cos(az) * lead), zoom, 1.1);
  }

  /** Decides what is lit right now: a marked lot, the tile under the pointer, or the player's land. */
  private refreshSpot(): void {
    if (!this.field) return;
    const half = this.field.size / 2;
    let rects: { x0: number; y0: number; w: number; d: number }[] = [];
    let target = 0;
    if (this.lotActive && !(this.choosing && this.lightLandWhileChoosing && this.buildLand.length && !this.lotBusy && this.lotActive.w === 1 && this.lotActive.d === 1 && this.hoverOnly)) {
      rects = [this.lotActive];
      target = this.lotBusy ? 0.94 : 0.72;
    }
    if (rects.length === 0 && this.buildLand.length) {
      rects = this.buildLand.slice(0, 4);
      target = this.choosing ? 0.86 : 0.8;
    } else if (rects.length === 0 && this.choosing) {
      target = 0.72;
    }
    this.spotTarget = target;
    const u = sharedUniforms.uSpotRects.value;
    rects.forEach((r, i) => u[i].set(r.x0 + r.w / 2 - half, r.y0 + r.d / 2 - half, r.w / 2, r.d / 2));
    // Keep the last rectangles while fading out, so the light does not jump.
    if (rects.length || target > 0) sharedUniforms.uSpotCount.value = rects.length;
  }

  /** The piece has landed: shockwave, burst of motes, and the light lingers a moment before the island brightens again. */
  burstLot(): void {
    this.lotFx.burst();
    this.spotHold = 0.7;
  }

  private updateLotFx(dt: number): void {
    if (this.spotHold > 0) this.spotHold -= dt;
    const target = this.spotHold > 0 ? Math.max(this.spotTarget, 0.5) : this.spotTarget;
    // Darken quickly, brighten back slowly.
    this.spot += (target - this.spot) * Math.min(1, dt * (target > this.spot ? 4.5 : 2.2));
    if (this.spot < 0.002 && target === 0) this.spot = 0;
    sharedUniforms.uSpotAmount.value = this.spot;
    this.lotFx.update(dt, sharedUniforms.uTime.value, this.renderer.getPixelRatio());
    if (this.post.bloom) this.post.bloom.strength = this.mood.bloom + this.spot * 0.1;
    // The marked tiles breathe while work is underway.
    this.cursorMaterial.opacity = this.spot > 0.05 ? (this.lotBusy ? 0.1 + 0.08 * Math.sin(sharedUniforms.uTime.value * 6) : 0.14) : 0.45;
  }

  /** Shows which tiles belong to the player and which to others (pass an empty list to hide). */
  setLand(claims: readonly { owner: string; x0: number; y0: number; w: number; d: number }[], viewerId: string | null): void {
    if (!this.field) return;
    const half = this.field.size / 2;
    const m = new THREE.Matrix4();
    const tint = new THREE.Color();
    let a = 0;
    let b = 0;
    for (const c of claims) {
      const mesh = c.owner === viewerId ? this.landMine : this.landOthers;
      for (let y = c.y0; y < c.y0 + c.d; y++)
        for (let x = c.x0; x < c.x0 + c.w; x++) {
          const i = c.owner === viewerId ? a++ : b++;
          if (i >= 700) continue;
          const wx = x + 0.5 - half;
          const wz = y + 0.5 - half;
          m.makeTranslation(wx, Math.max(0, this.field.heightAt(wx, wz)) + 0.045, wz);
          mesh.setMatrixAt(i, m);
          if (c.owner !== viewerId) mesh.setColorAt(i, tint.set(ownerColor(c.owner)));
        }
    }
    if (this.landOthers.instanceColor) this.landOthers.instanceColor.needsUpdate = true;
    // Border: one strip on every side of the player's tiles that faces someone else's ground.
    const own = new Set<string>();
    for (const c of claims) if (c.owner === viewerId) for (let y = c.y0; y < c.y0 + c.d; y++) for (let x = c.x0; x < c.x0 + c.w; x++) own.add(`${x},${y}`);
    const turn = new THREE.Matrix4().makeRotationY(Math.PI / 2);
    let e = 0;
    for (const key of own) {
      const [x, y] = key.split(',').map(Number);
      const sides: [number, number, boolean][] = [
        [0, -1, false],
        [0, 1, false],
        [-1, 0, true],
        [1, 0, true],
      ];
      for (const [dx, dy, upright] of sides) {
        if (own.has(`${x + dx},${y + dy}`) || e >= 480) continue;
        const wx = x + 0.5 + dx * 0.5 - half;
        const wz = y + 0.5 + dy * 0.5 - half;
        m.makeTranslation(wx, Math.max(0, this.field.heightAt(wx, wz)) + 0.07, wz);
        if (upright) m.multiply(turn);
        this.landEdge.setMatrixAt(e++, m);
      }
    }
    this.landEdge.count = e;
    this.landEdge.instanceMatrix.needsUpdate = true;
    this.landMine.count = Math.min(a, 700);
    this.landOthers.count = Math.min(b, 700);
    this.landMine.instanceMatrix.needsUpdate = true;
    this.landOthers.instanceMatrix.needsUpdate = true;
  }

  /** Highlights tiles (brush footprint or placement footprint). */
  setCursorTiles(tiles: readonly [number, number][] | null, ok = true): void {
    if (!tiles || !this.field) {
      this.cursor.count = 0;
      return;
    }
    const half = this.field.size / 2;
    const m = new THREE.Matrix4();
    const n = Math.min(tiles.length, 36);
    for (let i = 0; i < n; i++) {
      const wx = tiles[i][0] + 0.5 - half;
      const wz = tiles[i][1] + 0.5 - half;
      m.makeTranslation(wx, Math.max(0, this.field.heightAt(wx, wz)) + 0.06, wz);
      this.cursor.setMatrixAt(i, m);
    }
    this.cursor.count = n;
    this.cursor.instanceMatrix.needsUpdate = true;
    this.cursorMaterial.color.set(ok ? (this.lotRect ? '#fff1b8' : '#ffffff') : '#f08a7c');
  }

  /** CSS-pixel position of an object on the canvas (for UI anchors and tests). */
  screenBoundsOf(id: string): DOMRect | null {
    const box = this.objects?.projectedBounds(id, this.rig.camera);
    if (!box || box.min.z > 1 || box.max.z < -1 || box.min.x > 1 || box.max.x < -1 || box.min.y > 1 || box.max.y < -1) return null;
    const rect = this.canvas.getBoundingClientRect();
    return new DOMRect(rect.left + (1 + box.min.x) * rect.width / 2, rect.top + (1 - box.max.y) * rect.height / 2,
      (box.max.x - box.min.x) * rect.width / 2, (box.max.y - box.min.y) * rect.height / 2);
  }

  screenPositionOf(id: string): { x: number; y: number } | null {
    const pos = this.objects?.worldPositionOf(id);
    if (!pos || !this.objects) return null;
    const p = pos.clone();
    p.y += this.objects.heightOf(id) * 0.3;
    p.project(this.rig.camera);
    const rect = this.canvas.getBoundingClientRect();
    return { x: rect.left + ((p.x + 1) / 2) * rect.width, y: rect.top + ((1 - p.y) / 2) * rect.height };
  }

  /** Screen position of a point given in tile space, `lift` units above the ground there. */
  screenAtTile(tx: number, tz: number, lift = 0, clipToViewport = true): { x: number; y: number } | null {
    if (!this.field) return null;
    const half = this.field.size / 2;
    const p = new THREE.Vector3(tx - half, Math.max(0, this.field.heightAt(tx - half, tz - half)) + lift, tz - half);
    this.rig.camera.updateMatrixWorld();
    p.project(this.rig.camera);
    if (p.z > 1 || (clipToViewport && (Math.abs(p.x) > 1.2 || Math.abs(p.y) > 1.2))) return null;
    const rect = this.canvas.getBoundingClientRect();
    return { x: rect.left + ((p.x + 1) / 2) * rect.width, y: rect.top + ((1 - p.y) / 2) * rect.height };
  }

  /** Calls `fn` after every drawn frame. Returns a function that removes it. */
  addFrameListener(fn: () => void): () => void {
    this.frameListeners.add(fn);
    return () => this.frameListeners.delete(fn);
  }

  /** How far the camera is zoomed in (1 = whole island). */
  getZoom(): number {
    return this.rig.camera.zoom;
  }

  /** Stops (or resumes) camera panning, while something on the island is being dragged. */
  holdCamera(on: boolean): void {
    this.rig.controls.enabled = !on;
  }

  /** Height of a placed object in tiles (1 if unknown). */
  heightOfObject(id: string): number {
    return this.objects?.heightOf(id) ?? 1;
  }

  /** For tests: how many chimneys are smoking. */
  sprayEmitters(): number {
    return this.spray.emitters;
  }

  smokeEmitters(): number {
    return this.smoke.emitters;
  }

  getStats(): EngineStats {
    const info = this.renderer.info.render;
    return {
      fps: Math.round(this.fps),
      drawCalls: info.calls,
      triangles: info.triangles,
      pixelRatio: Math.round(this.renderer.getPixelRatio() * 100) / 100,
      tufts: this.vegetation?.tuftCount ?? 0,
      quality: this.settings.tier,
      frameMs: Math.round(this.frameEma * 10000) / 10,
      buildMs: this.lastBuildMs,
      maxBuildMs: this.maxBuildMs,
    };
  }

  start(): void {
    if (this.running) return;
    this.running = true;
    const loop = (): void => {
      if (!this.running) return;
      this.raf = requestAnimationFrame(loop);
      if (!this.visible) return;
      this.frame();
    };
    this.raf = requestAnimationFrame(loop);
  }

  stop(): void {
    this.running = false;
    cancelAnimationFrame(this.raf);
  }

  dispose(): void {
    this.stop();
    this.cleanup.forEach((fn) => fn());
    this.disposeIsland();
    this.thumbnailer?.dispose();
    this.lotFx.dispose();
    this.smoke.dispose();
    this.spray.dispose();
    this.ghostMaterial.dispose();
    for (const mesh of [this.cursor, this.landMine, this.landOthers, this.landEdge]) {
      mesh.dispose();
      if (mesh !== this.landOthers) mesh.geometry.dispose(); // The two land tints share one plane.
      (mesh.material as THREE.Material).dispose();
    }
    this.sun.shadow.dispose();
    this.frameListeners.clear();
    this.rig.dispose();
    this.post.dispose();
    this.renderer.dispose();
  }

  // ------------------------------------------------------------------ private

  private frame(): void {
    const nowMs = performance.now();
    const dt = this.last === 0 ? 1 / 60 : Math.min(0.1, (nowMs - this.last) / 1000);
    this.last = nowMs;
    sharedUniforms.uTime.value += dt;
    this.post.diorama.uniforms.uTime.value = sharedUniforms.uTime.value;

    if (this.moodTween) {
      this.moodTween.t = Math.min(1, this.moodTween.t + dt / this.moodTween.dur);
      const k = this.moodTween.t;
      const eased = k * k * (3 - 2 * k);
      this.mood = lerpMood(this.moodTween.from, this.moodTween.to, eased);
      if (k >= 1) {
        this.mood = this.moodTween.to;
        this.moodTween = null;
      }
      this.applyMood(this.mood);
      this.renderer.shadowMap.needsUpdate = true;
    }

    if (this.terrain) {
      const g = this.terrain.grid;
      g.value += (this.gridTarget - g.value) * Math.min(1, dt * 7);
    }

    this.updateLotFx(dt);
    this.smoke.update(sharedUniforms.uTime.value);
    this.spray.update(sharedUniforms.uTime.value);
    if (this.residents && this.population > 0) {
      this.residents.update(dt, sharedUniforms.uTime.value);
      // Walking figures cast moving shadows; refresh the shadow map at a modest rate.
      this.shadowClock += dt;
      if (this.shadowClock > 0.1) {
        this.shadowClock = 0;
        this.renderer.shadowMap.needsUpdate = true;
      }
    }
    // Terrain eases toward its target; new objects pop in.
    this.field?.tick(dt);
    if (this.objects?.tick(dt)) this.renderer.shadowMap.needsUpdate = true;
    for (const effect of this.removalEffects.values()) {
      effect.tick(dt);
      this.renderer.shadowMap.needsUpdate = true;
    }

    const zoom = this.rig.camera.zoom;
    this.rig.update(dt);
    // A focus tween can change only zoom, outside OrbitControls' input handling.
    if (this.rig.camera.zoom !== zoom) this.groundProjectionRevision++;
    this.renderer.info.reset();
    this.post.composer.render(dt);
    this.frames++;
    // Things pinned to the island (labels, speech bubbles) follow the frame that was just drawn.
    for (const fn of this.frameListeners) fn();

    if (this.skipPacing > 0) this.skipPacing--;
    else this.frameEma += (dt - this.frameEma) * 0.06;
    this.fps = 1 / Math.max(1e-4, this.frameEma);
    if (this.adaptive) this.adaptResolution(dt);
  }

  /** Trade resolution for frame rate on slow devices; recover when there is headroom. */
  private adaptResolution(dt: number): void {
    this.adaptTimer += dt;
    if (this.adaptTimer < 0.8 || this.frames < 60) return;
    this.adaptTimer = 0;
    let next = this.resScale;
    if (this.frameEma > 1 / 30 && this.resScale > 0.5) next = Math.max(0.5, this.resScale - 0.2);
    else if (this.frameEma > 1 / 45 && this.resScale > 0.5) next = Math.max(0.5, this.resScale - 0.1);
    else if (this.frameEma < 1 / 57 && this.resScale < 1) next = Math.min(1, this.resScale + 0.05);
    if (next !== this.resScale) {
      this.resScale = next;
      this.applySize();
    }
  }

  private applyMood(m: Mood): void {
    const dir = sunDirection(m);
    this.sun.color.set(m.sunColor);
    this.sun.intensity = m.sunIntensity;
    this.sun.position.copy(dir).multiplyScalar(70);
    this.sun.target.position.set(0, 0, 0);
    this.sun.target.updateMatrixWorld();
    this.hemi.color.set(m.skyColor);
    this.hemi.groundColor.set(m.groundColor);
    this.hemi.intensity = m.hemiIntensity;
    this.background.set(m.horizon);
    this.renderer.toneMappingExposure = m.exposure;
    sharedUniforms.uCloud.value = m.cloud;
    sharedUniforms.uSkyTint.value.set(m.skyTint);
    sharedUniforms.uSunDir.value.copy(dir);
    if (this.water) {
      const u = this.water.uniforms;
      u.uShallow.value.set(m.waterShallow);
      u.uMid.value.set(m.waterMid);
      u.uDeep.value.set(m.waterDeep);
      u.uHorizon.value.set(m.horizon);
      u.uSparkle.value = m.sparkle;
    }
    if (this.objects) this.objects.glow.value = m.glow;
    if (this.post.bloom) this.post.bloom.strength = m.bloom;
    const d = this.post.diorama.uniforms;
    d.uShadowTint.value.set(m.shadowTint);
    d.uHighlightTint.value.set(m.highlightTint);
    d.uSaturation.value = m.saturation;
    d.uContrast.value = m.contrast;
  }

  private applySize(): void {
    const budget = Math.sqrt(this.settings.pixelBudget / Math.max(1, this.width * this.height));
    const base = Math.min(window.devicePixelRatio || 1, this.settings.maxPixelRatio, budget);
    const pr = Math.max(0.4, base * this.resScale);
    this.renderer.setPixelRatio(pr);
    this.renderer.setSize(this.width, this.height, false);
    this.post.setSize(this.width, this.height, pr);
    this.rig.resize(this.width, this.height);
  }

  private bindEvents(interactive: boolean): void {
    const resize = (): void => {
      const rect = this.canvas.getBoundingClientRect();
      const w = Math.max(1, Math.round(rect.width));
      const h = Math.max(1, Math.round(rect.height));
      if (w === this.width && h === this.height) return;
      this.width = w;
      this.height = h;
      this.groundProjectionRevision++;
      this.applySize();
    };
    const ro = new ResizeObserver(resize);
    ro.observe(this.canvas);
    resize();
    this.cleanup.push(() => ro.disconnect());

    const onVis = (): void => {
      this.visible = document.visibilityState === 'visible';
      if (this.visible) this.last = 0;
    };
    document.addEventListener('visibilitychange', onVis);
    this.cleanup.push(() => document.removeEventListener('visibilitychange', onVis));

    if (!interactive) return;
    let down: { id: number; x: number; y: number; tolerance: number } | null = null;
    const onDown = (e: PointerEvent): void => {
      down = e.isPrimary && e.button === 0 && this.inputMode === 'view'
        ? { id: e.pointerId, x: e.clientX, y: e.clientY, tolerance: e.pointerType === 'touch' ? 10 : 6 }
        : null;
    };
    const onMove = (e: PointerEvent): void => {
      if (down && e.pointerId === down.id && Math.hypot(e.clientX - down.x, e.clientY - down.y) > down.tolerance) down = null;
    };
    const cancel = (): void => { down = null; };
    const onUp = (e: PointerEvent): void => {
      onMove(e);
      if (!down || e.pointerId !== down.id) return;
      down = null;
      if (!this.objects || this.inputMode !== 'view') return;
      const hit = this.pickAt(e.clientX, e.clientY, false);
      if (hit) this.focusObject(hit.id);
      this.onSelect?.(hit, hit ? null : this.groundAt(e.clientX, e.clientY));
    };
    this.canvas.addEventListener('pointerdown', onDown);
    this.canvas.addEventListener('pointermove', onMove);
    this.canvas.addEventListener('pointercancel', cancel);
    this.canvas.addEventListener('pointerup', onUp);
    this.cleanup.push(() => {
      this.canvas.removeEventListener('pointerdown', onDown);
      this.canvas.removeEventListener('pointermove', onMove);
      this.canvas.removeEventListener('pointercancel', cancel);
      this.canvas.removeEventListener('pointerup', onUp);
    });
  }

  private disposeIsland(): void {
    for (const id of this.removalEffects.keys()) this.endRemovalEffect(id);
    for (const part of [this.terrain?.mesh, this.water?.mesh, this.vegetation?.group, this.objects?.group, this.residents?.group]) {
      if (part) this.scene.remove(part);
    }
    this.residents?.dispose();
    this.residents = null;
    this.terrain?.dispose();
    this.water?.dispose();
    this.vegetation?.dispose();
    this.objects?.dispose();
    this.field?.dispose();
    this.terrain = null;
    this.water = null;
    this.vegetation = null;
    this.objects = null;
    this.shownObjects = null;
    this.shownTiles = null;
    this.field = null;
  }
}
