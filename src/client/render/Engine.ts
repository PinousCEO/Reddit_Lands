import type { LandValueMap } from '../../shared/api/contracts';
import * as THREE from 'three';
import { registerAssets, type AssetDef } from '../../shared/assets/catalog';
import { AMENITIES, amenityOf, amenityPull } from '../../shared/economy/amenity';
import type { Meeting } from '../../shared/economy/meetings';
import { streetLight } from './residents/lamplight';
import { seatAnchor, seatCell, placedSeat, type SeatRest } from '../../shared/economy/seating';
import type { PlacedObject } from '../../shared/world/islandGenerator';
import type { TerrainGrid } from '../../shared/world/terrain';
import { islandFlyover } from './camera/islandFlyover';
import { createCameraRig, type CameraRig } from './camera/cameraRig';
import { MOODS, lerpMood, moodAtHour, moodNameAtHour, sunDirection, type Mood, type MoodName } from './lighting/moods';
import { buildObjects, getKitModel, isViewTarget, terrainHintsFor, type ObjectRenderer } from './objects/objectRenderer';
import { createThumbnailer, type Thumbnailer } from './objects/thumbnail';
import { createLotFx } from './fx/lotFx';
import { createSmoke } from './fx/smoke';
import { createSpray } from './fx/spray';
import { landValueBands, ownerColor } from './landColors';
import { blocksWalking, getBuiltinAsset } from '../../shared/assets/catalog';
import { MAX_CLAIM_SIDE, MAX_TILES_PER_PLAYER } from '../../shared/world/land';
import { MAX_LOT, rectOf } from '../../shared/world/editor';
import { Terrain } from '../../shared/world/terrain';
import { createResidents, type NavWorld, type Residents, type VisitArrival } from './residents/residents';
import type { Character } from './kit/chibiKit';
import { createPostFx, type PostFx } from './post/postFx';
import { QUALITY, type QualitySettings, type QualityTier } from './quality';
import { sharedUniforms } from './shader/common';
import { buildChampionGlow, type ChampionGlow, type GlowSource } from './championGlow';
import { buildTerrainField, type TerrainField } from './terrain/terrainField';
import { buildTerrainMesh, type TerrainMesh } from './terrain/terrainMesh';
import { buildVegetation, vegetationFollow, type Vegetation } from './vegetation/grass';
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
  readonly lampGlow = { value: 0 };
  readonly rig: CameraRig;
  readonly settings: QualitySettings;
  onSelect: ((object: PlacedObject | null, ground: { x: number; z: number } | null) => void) | null = null;
  composingPostcard = false;
  onActivitySelect: ((kind: 'golf' | 'photo' | 'record') => void) | null = null;
  /** Buildings lit up because their owner holds an island crown (see championGlow.ts). */
  private championGlow: ChampionGlow | null = null;
  private glowIds: string[] = [];
  private glowColor: string | undefined;
  /** What the spotlight came from (the trophy, the golf flag): lit too, joined to each building by a line of light. */
  private glowSource: THREE.Object3D | null = null;
  /** The lit buildings' footprints: the rest of the island is shaded around them, like a lot being built on. */
  private glowRects: { x0: number; y0: number; w: number; d: number }[] = [];
  private readonly activityMeshes = new Map<THREE.Object3D, 'golf' | 'photo' | 'record'>();
  onResidentSelect: ((who: Character) => void) | null = null;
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
  private priceOverlay: THREE.Mesh<THREE.BufferGeometry, THREE.ShaderMaterial> | null = null;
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
  private followedResident: number | null = null;
  private followedExtra: { who: Character; mesh: THREE.InstancedMesh; slot: number } | null = null;
  private readonly actorMatrix = new THREE.Matrix4();
  private readonly actorCenter = new THREE.Vector3();
  private readonly walkingLimit: number;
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
    const crowd = import.meta.env.MODE === 'harbor'
      ? { low: 28, medium: 60, high: 96 }
      : { low: 10, medium: 22, high: 36 };
    const previewCrowd = import.meta.env.MODE === 'harbor' ? Number(new URLSearchParams(location.search).get('crowd')) : 0;
    this.walkingLimit = Number.isInteger(previewCrowd) && previewCrowd > 0 ? Math.min(600, previewCrowd) : crowd[this.settings.tier];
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
    this.cursor = new THREE.InstancedMesh(tile, this.cursorMaterial, Math.max(MAX_CLAIM_SIDE, MAX_LOT) ** 2);
    this.cursor.count = 0;
    this.cursor.renderOrder = 6;
    this.cursor.frustumCulled = false;
    this.scene.add(this.cursor);
    // Land ownership overlay (build mode): the player's tiles in soft white, other players' in coral.
    const landTile = new THREE.PlaneGeometry(0.98, 0.98);
    landTile.rotateX(-Math.PI / 2);
    const ownCapacity = Math.min(islandTiles ** 2, MAX_TILES_PER_PLAYER);
    const landMesh = (color: string, opacity: number, capacity: number): THREE.InstancedMesh => {
      const mesh = new THREE.InstancedMesh(landTile, // Drawn on the ground, behind whatever stands on it: the tint and the border never cover what is being built.
      new THREE.MeshBasicMaterial({ color, transparent: true, opacity, depthTest: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 }), capacity);
      mesh.count = 0;
      mesh.renderOrder = 4;
      mesh.frustumCulled = false;
      this.scene.add(mesh);
      return mesh;
    };
    this.landMine = landMesh('#fff7dc', 0.07, ownCapacity);
    this.landOthers = landMesh('#ffffff', 0.4, islandTiles ** 2);
    // Wide enough to read at island zoom in every build tool, not only on the Land tab.
    const edgeStrip = new THREE.PlaneGeometry(1.1, 0.11);
    edgeStrip.rotateX(-Math.PI / 2);
    this.landEdge = new THREE.InstancedMesh(edgeStrip, new THREE.MeshBasicMaterial({ color: '#fff8d6', transparent: true, opacity: 0.95, depthTest: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -3, polygonOffsetUnits: -3 }), 4 * ownCapacity);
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
      this.residents = createResidents(this.field, island.seed, this.walkingLimit);
      this.residents.setCount(this.population);
      this.vegetation.group.visible = !this.priceOverlay;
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
      this.objects = buildObjects(island.objects, field, spawned, this.lampGlow);
      this.shownObjects = island.objects;
      this.scene.add(this.objects.group);
      if (this.glowIds.length) this.rebuildGlow();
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
    const lamps: number[] = [];
    for (let i = 0; i < blocked.length; i++) {
      if (island.grid.tiles[i] === Terrain.Sea) blocked[i] = 1;
      if (island.grid.tiles[i] === Terrain.Road) road[i] = 1;
    }
    for (const o of island.objects) {
      const def = getBuiltinAsset(o.assetId);
      if (!def || def.onWater) continue;
      if (amenityOf(def) === 'light') lamps.push(Math.floor(o.z) * size + Math.floor(o.x));
      if (def.walkable) continue;
      // The same rule as the economy's (blocksWalking): walls block, a tree or a bench is walked around.
      const layer = blocksWalking(def) ? blocked : soft;
      const seat = layer === blocked ? seatCell(o,def,size) : -1;
      const r = rectOf(o, def);
      for (let y = r.y0; y < r.y0 + r.d; y++)
        for (let x = r.x0; x < r.x0 + r.w; x++) if (x >= 0 && y >= 0 && x < size && y < size) {
          const cell = y * size + x;
          (cell === seat ? soft : layer)[cell] = 1;
        }
    }
    return { size, blocked, road, soft, light: streetLight(size, blocked, lamps, AMENITIES.light.radius) };
  }

  /**
   * Tells the residents which places draw them and how strongly (from the
   * island's real books: today's visits, attraction, and whether it just opened).
   */
  setPlaces(places: { objectId: string; licensed: boolean; attraction: number; visitorsToday: number; isNew: boolean; staff?: number; offers?: readonly unknown[]; coastalBusiness?: 'fishery' | 'pier' }[]): void {
    if (!this.residents || !this.shownObjects) return;
    const byId = new Map(this.shownObjects.map((o) => [o.id, o]));
    const out: Parameters<Residents['setPlaces']>[0] = [];
    for (const p of places) {
      const o = byId.get(p.objectId);
      const def = o && getBuiltinAsset(o.assetId);
      if (!o || !def) continue;
      const r = rectOf(o, def);
      const servesResidents = p.licensed || p.coastalBusiness === 'pier';
      const weight = servesResidents ? (1.5 + p.visitorsToday * 0.25) * (p.isNew ? 2.5 : 1) : p.attraction / 28 + p.visitorsToday * 0.12;
      out.push({ id: p.objectId, x0: r.x0, y0: r.y0, w: r.w, d: r.d, kind: servesResidents ? ('shop' as const) : ('landmark' as const), weight, staff: p.licensed ? (p.staff ?? 0) : 0 });
    }
    // Benches, fountains, statues and the like: idle residents stop by them too (see shared/economy/amenity.ts).
    const listed = new Set(out.map((x) => x.id));
    for (const o of this.shownObjects) {
      if (listed.has(o.id)) continue;
      const def = getBuiltinAsset(o.assetId);
      const linger = def ? AMENITIES[amenityOf(def)].linger : 0;
      if (!def || linger <= 0) continue;
      const r = rectOf(o, def);
      out.push({ id: o.id, x0: r.x0, y0: r.y0, w: r.w, d: r.d, kind: 'landmark', weight: linger });
    }
    const centers = places.flatMap(p => {
      const o = byId.get(p.objectId);
      return p.offers?.length && o && !getBuiltinAsset(o.assetId)?.hidden ? [{ id: o.id, x: o.x, z: o.z }] : [];
    });
    for (const p of out) {
      const o = byId.get(p.id)!;
      const def = getBuiltinAsset(o.assetId);
      if (def && !def.onWater && amenityOf(def) === 'advert') {
        p.advertises = centers.find(c => c.id !== o.id && amenityPull({ kind: 'advert', x: o.x, z: o.z }, c, centers) > 0)?.id;
      }
      const anchor = def && seatAnchor(def);
      if (!anchor) continue;
      p.seat = { ...placedSeat(o,anchor,getKitModel(o.assetId)?.fitScale), baseX:o.x, baseZ:o.z };
      p.weight = 0;
    }
    this.lastPlaces = places;
    this.residents.setPlaces(out);
  }

  setRests(rests: readonly SeatRest[]): void { this.residents?.setRests(rests); }
  setMeeting(meeting: Meeting): void { this.residents?.setMeeting(meeting); }

  /** The object was tapped: give it a quick wobble. */
  bounceObject(id: string): void {
    this.objects?.bounce(id);
  }

  /** Animates a temporary copy so Save, Undo and Cancel always act on the current draft. */
  vanishObject(object: PlacedObject): void {
    if (!this.field) return;
    this.endRemovalEffect(object.id);
    const effect = buildObjects([object], this.field, undefined, this.lampGlow);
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
  residentsSnapshot(): ReturnType<Residents['snapshot']> {
    return this.residents?.snapshot() ?? [];
  }

  residentAt(index: number): ReturnType<Residents['residentAt']> {
    return this.residents?.residentAt(index) ?? null;
  }

  /** Hit-test the same instance transforms used for street, shop and ferry characters. */
  visiblePastBuildings(point: THREE.Vector3): boolean {
    const camera=this.rig.camera;
    const projected=point.clone().project(camera);
    const ray=new THREE.Raycaster();ray.setFromCamera(new THREE.Vector2(projected.x,projected.y),camera);
    ray.far=ray.ray.origin.distanceTo(point);
    return !this.objects?.pick(ray,true);
  }

  pickResidentAt(clientX: number, clientY: number, touch: boolean): Character | null {
    if (!this.objects) return null;
    const rect = this.canvas.getBoundingClientRect();
    const pointer = new THREE.Vector2(2 * (clientX - rect.left) / rect.width - 1, 1 - 2 * (clientY - rect.top) / rect.height);
    const caster = new THREE.Raycaster();
    const camera = this.rig.camera;
    caster.setFromCamera(pointer, camera);
    const unitsPerPixel = (camera.top - camera.bottom) / (rect.height * camera.zoom);
    const foot = new THREE.Vector3(), head = new THREE.Vector3(), hit = new THREE.Vector3();
    let nearest = Infinity;
    const picked: { who: Character | null } = { who: null };
    this.scene.traverseVisible(mesh => {
      const actors: Character[] | undefined = mesh.userData.characters;
      if (!actors || !(mesh instanceof THREE.InstancedMesh)) return;
      for (let i = 0; i < mesh.count; i++) {
        mesh.getMatrixAt(i, this.actorMatrix);
        this.actorMatrix.premultiply(mesh.matrixWorld);
        const seated = actors[i].role === 'passenger';
        foot.set(0, seated ? .26 : .14, 0).applyMatrix4(this.actorMatrix);
        head.set(0, seated ? .76 : .86, 0).applyMatrix4(this.actorMatrix);
        const scale = this.actorMatrix.getMaxScaleOnAxis();
        const radius = .20 * scale + Math.min(.15 * scale, (touch ? 6 : 2) * unitsPerPixel);
        const gap = caster.ray.distanceSqToSegment(foot, head, hit);
        if (gap > radius * radius) continue;
        const distance = hit.distanceTo(caster.ray.origin) - Math.sqrt(radius * radius - gap);
        if (distance < nearest) { nearest = distance; picked.who = actors[i]; }
      }
    });
    if (!picked.who) return null;
    caster.far = nearest;
    const tracked = picked.who.role === 'resident' && picked.who.id === this.followedResident;
    return !tracked && this.objects.pick(caster, true) ? null : picked.who;
  }

  focusCharacter(who: Character): boolean {
    if (who.role === 'resident') return this.focusResident(who.id);
    this.focusResident(null);
    this.scene.traverseVisible(mesh => {
      const actors: Character[] | undefined = mesh.userData.characters;
      if (!actors || !(mesh instanceof THREE.InstancedMesh)) return;
      const slot = actors.findIndex((a, i) => i < mesh.count && a.role === who.role && a.seed === who.seed && a.id === who.id && a.shop === who.shop);
      if (slot >= 0) this.followedExtra = { who, mesh, slot };
    });
    const at = this.extraPosition();
    if (!at) return false;
    this.rig.track(at, this.residentZoom());
    return true;
  }

  private extraPosition(): THREE.Vector3 | null {
    const a = this.followedExtra;
    if (!a || !a.mesh.parent || a.slot >= a.mesh.count) return null;
    const current: Character = a.mesh.userData.characters[a.slot];
    if (current.id !== a.who.id || current.seed !== a.who.seed || current.shop !== a.who.shop) return null;
    a.mesh.getMatrixAt(a.slot, this.actorMatrix);
    return this.actorCenter.set(0, .55, 0).applyMatrix4(this.actorMatrix).applyMatrix4(a.mesh.matrixWorld);
  }

  /** Pick a walker on the street near a storefront with a clear initial camera view. */
  residentNearStorefront(tx: number, tz: number): number | null {
    if (!this.residents?.group.children.length || !this.field || !this.objects) return null;
    const people = this.residents.snapshot();
    const direction = this.rig.camera.getWorldDirection(new THREE.Vector3()).negate();
    const street = people.map((p, id) => ({ p, id })).filter(({ p }) => p.visible);
    const candidates = street.map(({ p, id }) => {
      const distance = Math.hypot(p.x - tx - 1, p.z - tz - 1.5);
      const facing = Math.sin(p.yaw) * direction.x + Math.cos(p.yaw) * direction.z;
      const nearby = street.filter(({ p: other }) => {
        const gap = Math.hypot(p.x - other.x, p.z - other.z);
        return gap > .38 && gap < 1.7;
      }).length;
      // Favor a lively patch of street, with enough space to distinguish each walker.
      const score = distance - Math.min(nearby, 3) - 1.25 * facing + (p.mode === 'walk' ? 0 : 1);
      return { id, p, score };
    }).sort((a, b) => a.score - b.score);
    // Ray from the chest towards the eye so buildings behind the subject never count.
    const sight = new THREE.Raycaster(undefined, direction, .02, this.rig.camera.far);
    for (const { id, p } of candidates.slice(0, 24)) {
      const x = p.x - this.field.size / 2, z = p.z - this.field.size / 2;
      sight.ray.origin.set(x, Math.max(0, this.field.heightAt(x, z)) + .28, z);
      if (!this.objects.pick(sight, true)) return id;
    }
    return candidates[0]?.id ?? null;
  }

  focusResident(id: number | null): boolean {
    this.followedExtra = null;
    const person = id !== null ? this.residentAt(id) : null;
    this.followedResident = person ? id : null;
    this.residents?.spotlight(this.followedResident);
    if (!person || !this.field) return false;
    const x = person.x - this.field.size / 2, z = person.z - this.field.size / 2;
    this.rig.track(new THREE.Vector3(x, Math.max(0, this.field.heightAt(x,z)) + .28 + (person.lift ?? 0), z), this.residentZoom());
    return true;
  }

  private residentZoom(): number {
    const { top, bottom } = this.rig.camera;
    // An adult model occupies about .45 world units vertically when projected.
    const pixels = THREE.MathUtils.clamp(this.height * .19, 80, 156);
    return THREE.MathUtils.clamp(pixels * (top - bottom) / (this.height * .45), 1, this.rig.controls.maxZoom);
  }

  /** Logical island population; drawing remains capped by detail level. */
  setPopulation(n: number): void {
    this.population = n;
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

  residentPortrait(seed: number, id: number, staff = false): Promise<string | null> {
    this.thumbnailer ??= createThumbnailer(this.renderer);
    return this.thumbnailer.resident(seed, id, staff);
  }

  /** Registers an asset definition and returns its picture (used by previews and the review gallery). */
  previewAsset(def: AssetDef, px = 128): string | null {
    registerAssets([def]);
    return this.thumbnail(def.id, px);
  }

  registerActivityMesh(mesh: THREE.Object3D, kind: 'golf' | 'photo' | 'record'): () => void {
    this.activityMeshes.set(mesh, kind);
    return () => { this.activityMeshes.delete(mesh); };
  }

  private pickActivityAt(x: number, y: number): 'golf' | 'photo' | 'record' | undefined {
    const rect = this.canvas.getBoundingClientRect();
    const ray = new THREE.Raycaster();
    ray.setFromCamera(new THREE.Vector2(2 * (x - rect.left) / rect.width - 1, 1 - 2 * (y - rect.top) / rect.height), this.rig.camera);
    const hit = ray.intersectObjects([...this.activityMeshes.keys()], false)[0];
    if (!hit) return;
    ray.far = hit.distance - .001;
    if (this.objects?.pick(ray, true)) return;
    return this.activityMeshes.get(hit.object);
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
  /** Lights up these buildings (a champion's), or none. Kept across island refreshes until changed. */
  glowObjects(ids: readonly string[], color?: string, source: THREE.Object3D | null = null): void {
    if (color === this.glowColor && source === this.glowSource && ids.length === this.glowIds.length && ids.every((id, i) => id === this.glowIds[i])) return;
    this.glowIds = [...ids];
    this.glowColor = color;
    this.glowSource = ids.length ? source : null;
    this.rebuildGlow();
  }

  /** The source's meshes where they stand in the world, and its footprint. */
  private sourceGlow(): { glow: GlowSource; rect: { x0: number; y0: number; w: number; d: number } } | null {
    const root = this.glowSource;
    if (!root || !this.field || !root.parent) return null;
    root.updateWorldMatrix(true, true);
    const parts: GlowSource['parts'] = [];
    const all = new THREE.Box3();
    const moving = new Set<THREE.Object3D>();
    root.getObjectByName('record-specimen')?.traverse(node => moving.add(node));
    root.traverse(node => {
      const mesh = node as THREE.Mesh;
      // The record fish swims about in its tank: a still glow would be left behind. Glass and water are seen
      // through, so an outline drawn behind them would fill them with gold: they keep their own look.
      if (!mesh.isMesh || !mesh.visible || !mesh.geometry || moving.has(mesh)) return;
      const materials = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
      if (materials.some(m => m.transparent || m.opacity < 1)) return;
      if (!mesh.geometry.boundingBox) mesh.geometry.computeBoundingBox();
      const box = mesh.geometry.boundingBox!.clone().applyMatrix4(mesh.matrixWorld);
      all.union(box);
      parts.push({ geometry: mesh.geometry, matrix: mesh.matrixWorld.clone(), height: box.max.y - box.min.y, radius: Math.max(box.max.x - box.min.x, box.max.z - box.min.z) / 2 });
    });
    if (all.isEmpty()) return null;
    const half = this.field.size / 2;
    const foot = new THREE.Vector3((all.min.x + all.max.x) / 2, all.min.y, (all.min.z + all.max.z) / 2);
    const w = all.max.x - all.min.x, d = all.max.z - all.min.z;
    return { glow: { parts, foot, height: all.max.y - all.min.y, radius: Math.max(w, d) / 2 },
      rect: { x0: all.min.x + half, y0: all.min.z + half, w, d } };
  }

  /** Frames everything the spotlight lit, the source included: close on a few, the whole island when they are spread out. */
  frameGlow(): void {
    const rects = this.glowRects;
    if (!rects.length) return;
    if (!this.field) return;
    const half = this.field.size / 2;
    const x0 = Math.min(...rects.map(r => r.x0)), x1 = Math.max(...rects.map(r => r.x0 + r.w));
    const z0 = Math.min(...rects.map(r => r.y0)), z1 = Math.max(...rects.map(r => r.y0 + r.d));
    // Seen from the corner, a patch of ground spans about its diagonal across the screen and half that up it.
    const diagonal = Math.hypot(x1 - x0, z1 - z0);
    const cam = this.rig.camera;
    const wide = (cam.right - cam.left) / (diagonal * 1.15 + 3);
    // The spotlight's caption takes the bottom third: fit the picture into the rest.
    const tall = (cam.top - cam.bottom) * 0.62 / (diagonal * 0.62 + 4);
    const zoom = THREE.MathUtils.clamp(Math.min(wide, tall), 0.9, 3.4);
    const cx = (x0 + x1) / 2 - half, cz = (z0 + z1) / 2 - half;
    // Aim a little in front of the middle (towards the camera) so the picture sits above the caption.
    const lead = 1.2 + diagonal * 0.12;
    const az = THREE.MathUtils.degToRad(38);
    this.rig.focus(new THREE.Vector3(cx + Math.sin(az) * lead, Math.max(0, this.field.heightAt(cx, cz)) + 0.3, cz + Math.cos(az) * lead), zoom, 1.1);
  }

  private rebuildGlow(): void {
    if (this.championGlow) {
      this.scene.remove(this.championGlow.group);
      this.championGlow.dispose();
      this.championGlow = null;
    }
    const parts = this.glowIds.length && this.objects ? this.objects.glowParts(this.glowIds) : [];
    this.glowRects = this.glowIds.flatMap(id => {
      const o = this.shownObjects?.find(x => x.id === id);
      const def = o && getBuiltinAsset(o.assetId);
      if (!o || !def) return [];
      const turned = Math.round(o.rot / (Math.PI / 2)) % 2 !== 0;
      const [w, d] = turned ? [def.footprint[1], def.footprint[0]] : def.footprint;
      return [{ x0: o.x - w / 2, y0: o.z - d / 2, w, d }];
    });
    const source = parts.length ? this.sourceGlow() : null;
    // The source first: only eight places can be lit in the dimmed island, and it must be one of them.
    if (source) this.glowRects.unshift(source.rect);
    this.refreshSpot();
    if (!parts.length) return;
    this.championGlow = buildChampionGlow(parts, this.glowColor, source?.glow);
    this.scene.add(this.championGlow.group);
  }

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
    } else if (rects.length === 0 && this.glowRects.length && this.inputMode === 'view') {
      // A champion's buildings: the island dims around them.
      rects = this.glowRects.slice(0, 8);
      target = 0.62;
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

  setLandPrices(map: LandValueMap | null): void {
    if (this.priceOverlay) {
      this.priceOverlay.removeFromParent();
      this.priceOverlay.geometry.dispose();
      this.priceOverlay.material.dispose();
      this.priceOverlay = null;
    }
    // Tall grass tufts obscure the contour at grazing camera angles.
    if (this.vegetation) this.vegetation.group.visible = true;
    if (!map || !this.field || map.width !== this.field.size) return;
    if (this.vegetation) this.vegetation.group.visible = false;
    const bands = landValueBands(map.base).map(band => ({ max: band.max, tint: new THREE.Color(band.color) }));
    const positions: number[] = [], colors: number[] = [], indices: number[] = [];
    const uvs: number[] = [], edges: number[] = [], elevations: number[] = [];
    const half = map.width / 2;
    const zones = map.values.map(value => value > 0 ? bands.findIndex(band => value <= band.max) : -1);
    const offsets = [[0, 0], [0, 1], [1, 1], [1, 0], [0.5, 0.5]];
    for (let i = 0; i < zones.length; i++) {
      const zone = zones[i];
      if (zone < 0) continue;
      const tint = bands[zone].tint;
      const col = i % map.width;
      // Only boundaries between price bands or unavailable ground receive a contour.
      const left = Number(col === 0 || zones[i - 1] !== zone);
      const right = Number(col === map.width - 1 || zones[i + 1] !== zone);
      const top = Number(zones[i - map.width] !== zone);
      const bottom = Number(zones[i + map.width] !== zone);
      const start = positions.length / 3;
      for (const [dx, dz] of offsets) {
        const x = i % map.width - half + dx;
        const z = Math.floor(i / map.width) - half + dz;
        positions.push(x, Math.max(0, this.field.heightAt(x, z)) + 0.055, z);
        colors.push(tint.r, tint.g, tint.b);
        uvs.push(dx, dz);
        edges.push(left, right, top, bottom);
        elevations.push(-1);
      }
      for (let j = 0; j < 4; j++) indices.push(start + 4, start + j, start + (j + 1) % 4);

      // One vertical curtain per boundary. The more expensive zone supplies the color on shared edges.
      const neighbors = [col === 0 ? -1 : zones[i - 1], zones[i + map.width] ?? -1,
        col + 1 === map.width ? -1 : zones[i + 1], zones[i - map.width] ?? -1];
      for (let side = 0; side < 4; side++) {
        if (zone <= neighbors[side]) continue;
        const wall = positions.length / 3;
        for (let end = 0; end < 2; end++) {
          const corner = (start + (side + end) % 4) * 3;
          const x = positions[corner], y = positions[corner + 1], z = positions[corner + 2];
          for (const height of [0, 1]) {
            positions.push(x, y + height * 0.95, z);
            colors.push(tint.r, tint.g, tint.b);
            uvs.push(end, height);
            edges.push(0, 0, 0, 0);
            elevations.push(height);
          }
        }
        indices.push(wall, wall + 2, wall + 1, wall + 1, wall + 2, wall + 3);
      }
    }
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    geometry.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
    geometry.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
    geometry.setAttribute('elevation', new THREE.Float32BufferAttribute(elevations, 1));
    geometry.setAttribute('boundary', new THREE.Float32BufferAttribute(edges, 4));
    geometry.setIndex(indices);
    this.priceOverlay = new THREE.Mesh(geometry, new THREE.ShaderMaterial({
      vertexColors: true, transparent: true, depthWrite: false, side: THREE.DoubleSide, forceSinglePass: true,
      uniforms: { uTime: sharedUniforms.uTime, uMotion: { value: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 0 : 1 } },
      vertexShader: `
        attribute vec4 boundary;
        attribute float elevation;
        uniform float uTime;
        uniform float uMotion;
        varying vec2 vTile;
        varying vec4 vBoundary;
        varying vec3 vTint;
        varying float vElevation;
        void main() {
          vElevation = elevation;
          vTile = uv;
          vTint = color;
          vBoundary = boundary;
          vec3 p = position;
          if (elevation > 0.) {
            float phase = uTime * .32 * uMotion;
            p.y += .12 * sin(dot(p.xz, vec2(.52, .34)) - phase)
                 + .08 * sin(dot(p.xz, vec2(-.27, .65)) + phase * .7);
          }
          gl_Position = projectionMatrix * modelViewMatrix * vec4(p, 1.);
        }`,
      fragmentShader: `
        varying vec2 vTile;
        varying vec4 vBoundary;
        varying vec3 vTint;
        varying float vElevation;
        void main() {
          vec4 dist = vec4(vTile.x, 1. - vTile.x, vTile.y, 1. - vTile.y) + (1. - vBoundary);
          float d = min(min(dist.x, dist.y), min(dist.z, dist.w));
          float aa = clamp(fwidth(d), .001, .035);
          if (vElevation >= 0.) {
            float haze = 1. - smoothstep(0., 1., vElevation);
            gl_FragColor = vec4(vTint * 1.12, .60 * haze * haze);
          } else {
            float rim = 1. - smoothstep(.014, .025 + aa, d);
            float halo = exp(-d * 15.);
            vec3 light = vTint * (1. + .3 * rim);
            gl_FragColor = vec4(light, .13 + .42 * halo + .43 * rim);
          }
          #include <tonemapping_fragment>
          #include <colorspace_fragment>
        }`,
    }));
    this.priceOverlay.name = 'land-prices';
    this.priceOverlay.renderOrder = 3;
    this.scene.add(this.priceOverlay);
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
          if (i >= mesh.instanceMatrix.count) continue;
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
        if (own.has(`${x + dx},${y + dy}`) || e >= this.landEdge.instanceMatrix.count) continue;
        const wx = x + 0.5 + dx * 0.5 - half;
        const wz = y + 0.5 + dy * 0.5 - half;
        m.makeTranslation(wx, Math.max(0, this.field.heightAt(wx, wz)) + 0.07, wz);
        if (upright) m.multiply(turn);
        this.landEdge.setMatrixAt(e++, m);
      }
    }
    this.landEdge.count = e;
    this.landEdge.instanceMatrix.needsUpdate = true;
    this.landMine.count = Math.min(a, this.landMine.instanceMatrix.count);
    this.landOthers.count = Math.min(b, this.landOthers.instanceMatrix.count);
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
    const n = Math.min(tiles.length, this.cursor.instanceMatrix.count);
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

  groundHeight(x: number, z: number): number {
    return Math.max(0, this.field?.heightAt(x, z) ?? 0);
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

  private flyover: ReturnType<typeof islandFlyover> | null = null;

  startFlyover(done: () => void): () => void {
    const beacon = this.shownObjects?.find(o => o.assetId === 'builtin:lighthouse');
    const pos = beacon && this.objects?.worldPositionOf(beacon.id);
    const height = beacon && this.objects ? this.objects.heightOf(beacon.id) : 0;
    const lantern = pos?.clone().add(new THREE.Vector3(0, height * .83, 0));
    const center = new THREE.Vector3(0, (this.field?.heightAt(0, 0) ?? 0) + 1, 0);
    const shot = islandFlyover(this.scene, this.rig, center, lantern, () => { stop(); done(); });
    const stop = () => {
      if (this.flyover !== shot) return;
      shot.dispose();
      this.flyover = null;
    };
    this.flyover = shot;
    return stop;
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
    this.flyover?.dispose();
    this.flyover = null;
    this.cleanup.forEach((fn) => fn());
    this.disposeIsland();
    this.setLandPrices(null);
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
    this.championGlow?.tick(dt);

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
    let subject: THREE.Vector3 | null = null;
    if ((this.followedResident !== null || this.followedExtra) && this.field) {
      subject = this.extraPosition();
      if (this.followedResident !== null) {
        const who = this.residentAt(this.followedResident);
        if (who) {
          const x = who.x - this.field.size / 2, z = who.z - this.field.size / 2;
          subject = this.actorCenter.set(x, Math.max(0, this.field.heightAt(x, z)) + .28 + (who.lift ?? 0), z);
        }
      }
    }
    // Grass around a followed resident lies down so the blades in front cannot hide them.
    const lieDown = vegetationFollow.value;
    lieDown.w += ((subject ? 1 : 0) - lieDown.w) * Math.min(1, dt * 4);
    if (subject) lieDown.set(subject.x, subject.z, lieDown.z, lieDown.w);
    // Terrain eases toward its target; new objects pop in.
    this.field?.tick(dt);
    if (this.objects?.tick(dt)) this.renderer.shadowMap.needsUpdate = true;
    for (const effect of this.removalEffects.values()) {
      effect.tick(dt);
      this.renderer.shadowMap.needsUpdate = true;
    }

    const zoom = this.rig.camera.zoom;
    if (this.flyover) this.flyover.update(nowMs);
    else this.rig.update(dt, subject);
    // A focus tween can change only zoom, outside OrbitControls' input handling.
    if (this.rig.camera.zoom !== zoom) this.groundProjectionRevision++;
    const focus: THREE.Vector3 = this.post.diorama.uniforms.uResidentFocus.value;
    if (subject) this.rig.camera.updateMatrixWorld();
    this.objects?.updateCover(subject, this.rig.camera, dt);
    if (subject) {
      this.actorCenter.project(this.rig.camera);
      focus.x = .5 + .5 * this.actorCenter.x;
      focus.y = .5 + .5 * this.actorCenter.y;
    }
    focus.z = THREE.MathUtils.damp(focus.z, subject ? 1 : 0, 10, dt);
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
    this.lampGlow.value = m.glow;
    this.residents?.setNight(m.glow >= 0.65);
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
      if (this.followedResident !== null) this.focusResident(this.followedResident);
      else if (this.followedExtra) this.focusCharacter(this.followedExtra.who);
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
    let down: { id: number; x: number; y: number; tolerance: number; resident: Character | null } | null = null;
    const onDown = (e: PointerEvent): void => {
      down = e.isPrimary && e.button === 0 && this.inputMode === 'view'
        ? { id: e.pointerId, x: e.clientX, y: e.clientY, tolerance: e.pointerType === 'touch' ? 10 : 6,
            resident: !this.composingPostcard && this.onResidentSelect ? this.pickResidentAt(e.clientX, e.clientY, e.pointerType === 'touch') : null }
        : null;
    };
    const onMove = (e: PointerEvent): void => {
      if (down && e.pointerId === down.id && Math.hypot(e.clientX - down.x, e.clientY - down.y) > down.tolerance) down = null;
    };
    const cancel = (): void => { down = null; };
    const onUp = (e: PointerEvent): void => {
      onMove(e);
      if (!down || e.pointerId !== down.id) return;
      const resident = down.resident;
      down = null;
      if (!this.objects || this.inputMode !== 'view') return;
      if (this.composingPostcard) {
        const rect=this.canvas.getBoundingClientRect();
        const pointer=new THREE.Vector2(2*(e.clientX-rect.left)/rect.width-1,1-2*(e.clientY-rect.top)/rect.height);
        const ray=new THREE.Raycaster();ray.setFromCamera(pointer,this.rig.camera);
        const at=ray.ray.intersectPlane(new THREE.Plane(new THREE.Vector3(0,1,0),0),new THREE.Vector3());
        if(at){at.y=this.groundHeight(at.x,at.z);this.rig.focus(at,this.rig.camera.zoom,.33);}
        return;
      }
      // The walker can move between touch-down and release. Keep the person the finger actually landed on.
      if (resident && this.onResidentSelect) { this.onResidentSelect(resident); return; }
      if (this.onActivitySelect) {
        const activity = this.pickActivityAt(e.clientX, e.clientY);
        if (activity) { this.onActivitySelect(activity); return; }
      }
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
