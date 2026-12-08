import { mergeDraft } from './mergeDraft';
import { create } from 'zustand';
import type { BoardClaimRequest, BoardClaimResponse, BoardDTO, DayNoteDTO, DayNoteResponse, TipsCollectResponse, GradeResponse,
  ApiError,
  BuildingTradeResponse,
  BuyLandResponse,
  BuyResponse,
  StudioJobDTO,
  StudioBacklogDTO,
  StudioSite,
  EconomyDTO,
  EconomyResponse,
  FitAssetResponse,
  GoldDTO,
  InitResponse,
  BusinessResponse,
  LoanDTO,
  LoanResponse,
  IslandDTO,
  ListAssetResponse,
  ListingDTO,
  MarketResponse,
  SaveIslandRequest,
  SaveIslandResponse,
  ViewerDTO,
  WalletDTO,
} from '../../shared/api/contracts';
import { islandChannel } from '../../shared/api/realtime';
import { getBuiltinAsset, isBuiltinAsset, registerAssets, type AssetDef } from '../../shared/assets/catalog';
import type { CustomCategory } from '../../shared/assets/custom';
import { ornamentRemakeId } from '../../shared/assets/ornamentCorrection';
import {
  canUseLot,
  brushTiles,
  clearNatureIn,
  editCost,
  footprintOf,
  moveObject,
  paintTiles,
  placeObject,
  quarterTurnsOf,
  rectOf,
  removeObject,
  rotationRect,
  scaleObject,
  snapOrigin,
  type EditState,
  type Rect,
} from '../../shared/world/editor';
import type { PlacedObject } from '../../shared/world/islandGenerator';
import { businessOwnerId, canOperateBusiness, missingLand, ownsRect, tilesOwnedBy, type Claim } from '../../shared/world/land';
import { Terrain, decodeGrid, encodeGrid, type EncodedGrid, type TerrainType } from '../../shared/world/terrain';
import type { MailInboxResponse, MailThreadDTO } from '../../shared/api/parcelSocial';
import { apiHeaders, gameRequest, onIslandChanged, platformReady, purchaseGold } from '../platform/platform';
import { t } from '../i18n';
import type { MoodName } from '../render/lighting/moods';

export type LoadState = 'loading' | 'ready' | 'error';
/** 'lot' = marking the ground for a new creation in the Studio. */
export type Tool = 'hand' | 'terrain' | 'place' | 'lot' | 'claim';
export type MarketTab = 'browse' | 'create' | 'mine' | 'land';
/** A Studio order waiting for the design ahead of it. `body` is the request exactly as it will be sent. */
export type QueuedDesign = {
  id: string; prompt: string; site?: StudioSite; createdAt: number; body: string;
  /** Whether this order uses the free daily design, and the Gold it will cost otherwise (kept to budget the queue). */
  daily?: boolean; price?: number;
};
/** What the island spotlight shows (IslandSpotlight.tsx). */
export type SpotlightRequest =
  | { kind: 'crown'; game: 'fishing' | 'golf' }
  | { kind: 'rank'; rank: number }
  | { kind: 'owner'; userId: string; name: string }
  | { kind: 'design'; assetId: string };

export const STUDIO_QUEUE_MAX = 5;
type DistrictPage = { claimId: string; claim?: Claim } | { objectId: string };

/** An in-progress edit. Nothing here reaches the server until save(). */
export type EditSession = {
  base: IslandDTO;
  state: EditState;
  past: EditState[];
  future: EditState[];
  tool: Tool;
  terrain: TerrainType;
  brush: number;
  assetId: string | null;
  /** Quarter turns for the object being placed. */
  turns: number;
  /** When set, placing moves this existing object instead of adding one. */
  movingId: string | null;
  /** The ground marked for a new creation. */
  lot: Rect | null;
  /** Land marked for purchase. */
  claim: Rect | null;
  /** True between pointer down and up of a brush stroke. */
  stroking: boolean;
  saving: boolean;
  error: string | null;
};

export type MoneyPop = { id: number; at: number; amount: number; what: 'land' | 'build' | 'facility' | 'purchase'; tx: number; tz: number; lift: number };

type GameState = {
  load: LoadState;
  showTutorial: boolean;
  dismissTutorial: () => void;
  island: IslandDTO | null;
  viewer: ViewerDTO | null;
  wallet: WalletDTO | null;
  /** True when building is limited to land the player owns. */
  landRules: boolean;
  gold: GoldDTO | null;
  /** Ids of player-made designs the viewer may place. */
  owned: string[];
  /** Every player-made design this client knows about. */
  customAssets: AssetDef[];
  marketTab: MarketTab | null;
  mailboxOpen: boolean;
  openMailbox: () => void;
  closeMailbox: () => void;
  districtPage: DistrictPage | null;
  /** The island's books (residents, visits, income), refreshed by polling. */
  economy: EconomyDTO | null;
  /** The viewer's loan from the island bank. */
  loan: LoanDTO | null;
  bankBusy: boolean;
  borrow: (amount: number) => Promise<void>;
  repay: () => Promise<void>;
  /** Pays for one more storey on a building the viewer runs. Returns an error code, or null when it worked. */
  addFloor: (objectId: string) => Promise<string | null>;
  /** Reports a player-made design; the page reloads so it is shown covered up. */
  reportAsset: (assetId: string, reason: string) => Promise<boolean>;
  ledgerOpen: boolean;
  /** Set when the player comes back on a later island day than they last saw: yesterday's result is shown once. */
  dayCard: { day: number } | null;
  closeDayCard: () => void;
  /** Moves one of the viewer's shops up a grade. Returns null on success, otherwise what to say. */
  raiseGrade: (objectId: string) => Promise<string | null>;
  /** Coins waiting in the tip jars of the viewer's shops, by object id. */
  tips: Record<string, number>;
  /** Empties one jar. Returns what was paid, or null when nothing was. */
  collectTips: (objectId: string) => Promise<number | null>;
  /** The viewer's day as a note in the post's comments: whether it may be shared, and where it went. */
  note: DayNoteDTO | null;
  /** What the shared note says, once this session has posted it. */
  noteLines: string[] | null;
  noteBusy: boolean;
  /** Posts the note. Returns null on success, otherwise what to say. */
  shareDay: () => Promise<string | null>;
  /** How far the island has grown and what is asked of the viewer today. */
  board: BoardDTO | null;
  boardOpen: boolean;
  boardBusy: boolean;
  openBoard: () => void;
  closeBoard: () => void;
  /** Collects a met request, the bonus or a founders' grant. Returns null on success, otherwise what to say. */
  claimBoard: (claim: BoardClaimRequest) => Promise<string | null>;
  /** Coins that arrived since the last look, for a short notice. */
  income: { amount: number; at: number } | null;
  /** Object whose business sheet is open. */
  businessFor: string | null;
  buildingTradeBusy: boolean;
  tradeBuilding: (action: 'list' | 'unlist' | 'purchase', objectId: string, price?: number, listedRevision?: number) => Promise<string | null>;
  listings: ListingDTO[];
  mySales: MarketResponse['mySales'] | null;
  /** Undefined while checking, null if the provider could not be checked. */
  generator: MarketResponse['generator'] | null | undefined;
  marketBusy: boolean;
  studioBusy: boolean;
  studioSubmitting: boolean;
  studioJob: StudioJobDTO | null;
  /** Orders marked while another design is being made. They are sent one after another, in the order they were placed. */
  studioQueue: QueuedDesign[];
  /** Finished designs still waiting on their lots after the Studio has moved on to the next order. */
  studioDone: StudioJobDTO[];
  cancelQueuedDesign: (id: string) => void;
  /** Puts a failed design away so the orders waiting behind it can go ahead. */
  skipFailedDesign: () => void;
  studioReconnecting: boolean;
  marketError: string | null;
  lastCreated: AssetDef | null;
  /** Coins that just left the wallet, shown above the place they were spent on. */
  moneyPops: MoneyPop[];
  popMoney: (amount: number, what: MoneyPop['what'], tx: number, tz: number, lift?: number) => void;
  clearMoneyPops: (before: number) => void;
  /** Why the last attempt to mark a lot was refused ('outside' your land, or 'blocked'). */
  lotNote: 'outside' | 'blocked' | null;
  /** The lot the player marked that reached outside their land (so the missing land can be offered). */
  lotWant: Rect | null;
  /** The piece the Studio just built on a lot (shown until dismissed). */
  studioResult: AssetDef | null;
  selected: PlacedObject | null;
  /** The selected object's detail sheet is open (it opens from the Info button, not by itself). */
  infoOpen: boolean;
  toggleInfo: () => void;
  /** True while a one-tap change (turn, resize) made outside build mode is being saved. */
  quick: boolean;
  /** Why the last one-tap change did not go through (an error code), or null. */
  quickError: string | null;
  quickChange: (objectId: string, change: 'rotate' | 'bigger' | 'smaller') => Promise<void>;
  /** Outside build mode: picks the object up to be carried (false when it is not the player's to move)... */
  quickDragStart: (objectId: string) => boolean;
  /** ...and puts it down at this spot (null = back where it was), saving the move. */
  quickDragEnd: (objectId: string, at: { x: number; z: number } | null) => Promise<void>;
  /** Opens build mode with this object picked up, to move or remove it. */
  editObject: (objectId: string) => void;
  /** Conversations with something unread, so a letter can be shown over the place it is about. */
  mailUnread: MailThreadDTO[];
  fetchMail: () => Promise<void>;
  mood: MoodName;
  /** True while the light follows the island's clock; false when the visitor holds it at one mood. */
  autoTime: boolean;
  setAutoTime: () => void;
  /** Today's gift, when this visit earned one. */
  daily: { amount: number; streak: number } | null;
  /** Residents who just bought something and say so (shown at the shop, in a different colour). */
  buyerSays: { id: number; resident: number; text: string; mine: boolean; until: number; counter?: { x: number; z: number } }[];
  sayBuyer: (resident: number, text: string, mine: boolean, counter?: { x: number; z: number }) => void;
  /** Set for a moment after a save went through. */
  savedAt: number | null;
  grid: boolean;
  cinematic: boolean;
  edit: EditSession | null;
  /** Unsaved edits paused while the player explores after commissioning a design. */
  parkedEdit: EditSession | null;
  fetchIsland: (preview?: boolean) => Promise<void>;
  select: (object: PlacedObject | null) => void;
  setMood: (mood: MoodName) => void;
  toggleGrid: () => void;
  setCinematic: (on: boolean) => void;

  startEdit: () => void;
  cancelEdit: () => void;
  reloadEdit: () => Promise<void>;
  setTool: (tool: Tool) => void;
  setTerrain: (type: TerrainType) => void;
  setBrush: (size: number) => void;
  chooseAsset: (assetId: string) => void;
  rotateGhost: () => void;
  beginStroke: () => void;
  paintAt: (tx: number, ty: number) => void;
  endStroke: () => void;
  /** Places (or moves) at a tile-space point. Returns whether it succeeded. */
  placeAt: (px: number, pz: number) => boolean;
  removeSelected: () => void;
  rotateSelected: () => void;
  scaleSelected: (delta: number) => void;
  moveSelected: () => void;
  /** Starts dragging one of the player's own objects. False if it is not theirs. */
  beginDrag: (object: PlacedObject) => boolean;
  /** Drops the dragged object at a tile-space point (or puts it back when null) and leaves it selected. */
  endDrag: (id: string, at: { x: number; z: number } | null) => void;
  undo: () => void;
  redo: () => void;
  save: () => Promise<void>;

  openLedger: () => void;
  closeLedger: () => void;
  /** Asks the server to settle and returns the current books. */
  pollEconomy: (preview?: boolean) => Promise<void>;
  /** A Gold pack is being bought with Reddit Gold. */
  goldBusy: boolean;
  /** Null on success, otherwise what to tell the player. */
  buyGold: (sku: string) => Promise<string | null>;
  openBusiness: (objectId: string) => void;
  closeBusiness: () => void;
  openMarket: (tab?: MarketTab) => void;
  openDistrict: (page: DistrictPage) => void;
  closeMarket: () => void;
  fetchMarket: () => Promise<void>;
  /** Reads the market's shelf ahead of its first opening. A failure is silent: opening the market asks again. */
  prefetchMarket: () => Promise<void>;
  createAsset: (prompt: string, category: CustomCategory, footprint?: [number, number]) => Promise<void>;
  remakeOrnament: (assetId: string) => Promise<void>;
  fitOwnedDesign: (assetId: string, footprint: [number, number]) => Promise<AssetDef | null>;
  /** Starts placing a licensed design in the current draft, or opens a new draft. */
  placeAsset: (assetId: string) => boolean;
  /** Starts marking a lot on the island for a new creation. */
  startLot: () => void;
  setLot: (lot: Rect | null, note?: 'outside' | 'blocked' | null, want?: Rect | null) => void;
  /** Gets the land the wanted lot is missing, then marks that lot. */
  buyLandForLot: (expectedPrice: number) => Promise<void>;
  /** Commissions a design at the marked lot and immediately resumes play. */
  createOnLot: (prompt: string, daily?: boolean) => Promise<void>;
  /** The Studio workshop: a room of its own where designs are commissioned by size. Building drafts stay untouched. */
  workshopOpen: boolean;
  /**
   * Something on the island lit up for a moment: a champion's, a top earner's or one owner's places, or every copy
   * of a Studio design. Its buildings glow and the rest of the island dims (see IslandSpotlight.tsx).
   */
  spotlight: SpotlightRequest | null;
  /** The buildings the spotlight lights: their roof tags stay up while the others step back. */
  spotlightLit: string[];
  showSpotlight: (request: SpotlightRequest) => void;
  closeSpotlight: () => void;
  openWorkshop: () => void;
  closeWorkshop: () => void;
  /** Commissions a design of the chosen size. It goes to the player's designs; nothing on the island changes. */
  createInWorkshop: (prompt: string, footprint: [number, number], daily: boolean, price?: number) => Promise<void>;
  /** The order on the bench: whether it uses the free daily design and what it will cost, so the queue is budgeted. */
  studioBench: { daily: boolean; price: number } | null;
  /** When an unsaved building draft was brought back from this browser after a reload. */
  draftRestoredAt: number | null;
  /** Why the piece under the cursor cannot be placed there (null when it can, or nothing is being placed). */
  placeWhy: string | null;
  retryStudioJob: () => Promise<void>;
  placeStudioAtSite: (jobId?: string) => boolean;
  finishStudio: () => void;
  /** Turns the piece the Studio just built to the next direction that fits. */
  rotateCreated: () => void;
  setClaim: (rect: Rect | null) => void;
  /** Buys the marked land with Coins. */
  buyLand: (expectedPrice: number, rect?: Rect, thenLot?: Rect) => Promise<void>;
  buyListing: (listingId: string, expectedPrice: number) => Promise<string | null>;
  listAsset: (assetId: string, price: number) => Promise<void>;
  unlistAsset: (listingId: string) => Promise<void>;
};

const HISTORY = 80;
const newId = (): string => `u${crypto.randomUUID().replaceAll('-', '').slice(0, 22)}`;

const isInitResponse = (v: unknown): v is InitResponse =>
  !!v && typeof v === 'object' && 'island' in v && typeof (v as InitResponse).island?.grid?.t === 'string';

export const pendingCost = (edit: EditSession, userId?: string | null): number =>
  editCost(edit.base.objects, edit.state.objects, userId);

export const isDirty = (edit: EditSession | null): boolean => !!edit && edit.past.length > 0;

/**
 * Unsaved building work is kept in this browser per player and island, so a reload, a crash or
 * a trip to the Studio never throws away what was being decorated. Only Save or Cancel clear it.
 */
type StoredDraft = { base: IslandDTO; grid: EncodedGrid; objects: PlacedObject[]; at: number };
const draftKey = (viewer: string | null | undefined, islandId: string): string | null => (viewer ? 'lands:draft:' + viewer + ':' + islandId : null);
const storage = (): Storage | null => {
  try { return typeof localStorage === 'undefined' ? null : localStorage; } catch { return null; }
};
export const writeDraft = (viewer: string | null | undefined, edit: EditSession): void => {
  const key = draftKey(viewer, edit.base.id);
  if (!key) return;
  try {
    storage()?.setItem(key, JSON.stringify({ base: edit.base, grid: encodeGrid(edit.state.grid), objects: edit.state.objects, at: Date.now() } satisfies StoredDraft));
  } catch { /* A full store keeps the draft in memory only. */ }
};
let draftTimer: ReturnType<typeof setTimeout> | undefined;
export const forgetDraft = (viewer: string | null | undefined, islandId: string): void => {
  // A write still waiting must not bring back a draft that was just saved or cancelled.
  clearTimeout(draftTimer);
  const key = draftKey(viewer, islandId);
  try { if (key) storage()?.removeItem(key); } catch { /* Nothing to forget. */ }
};
/** Is unsaved building work kept for this island? (Checks the key only; cheap enough to ask on render.) */
export const hasDraft = (viewer: string | null | undefined, islandId: string): boolean => {
  const key = draftKey(viewer, islandId);
  try { return !!key && storage()?.getItem(key) != null; } catch { return false; }
};
export const readDraft = (viewer: string | null | undefined, islandId: string): StoredDraft | null => {
  const key = draftKey(viewer, islandId);
  try {
    const raw = key ? storage()?.getItem(key) : null;
    const draft = raw ? (JSON.parse(raw) as StoredDraft) : null;
    return draft && draft.base?.id === islandId && typeof draft.grid?.t === 'string' && Array.isArray(draft.objects) ? draft : null;
  } catch {
    return null;
  }
};

export const mayManageBusiness = (s: Pick<GameState, 'island' | 'economy' | 'viewer'>, objectId: string): boolean => {
  const object = s.island?.objects.find(o => o.id === objectId);
  const place = s.economy?.places.find(p => p.objectId === objectId);
  if (!object || !place) return false;
  const owner = businessOwnerId(object, place.operatorId, s.island?.claims ?? []);
  return canOperateBusiness(object, owner, s.viewer?.userId ?? null);
};

let popSeq = 0;

/** `?time=day|golden|dusk` holds the light at that mood from the start (used by tests and screenshots). */
const startMood: MoodName | null = (() => {
  const v = typeof window === 'undefined' ? null : new URLSearchParams(window.location.search).get('time');
  return v === 'day' || v === 'golden' || v === 'dusk' ? v : null;
})();

export const canEditObject = (s: Pick<GameState, 'island' | 'viewer' | 'landRules' | 'economy'>, object: PlacedObject): boolean => {
  const viewer = s.viewer?.userId;
  const asset = getBuiltinAsset(object.assetId);
  if (!viewer || !asset || (object.owner && object.owner !== viewer)) return false;
  const claims = s.island?.claims ?? [];
  if (!object.owner && (asset.category === 'building' || asset.category === 'landmark') && s.island?.objects.some(o => o.id === object.id)) {
    const place = s.economy?.places.find(p => p.objectId === object.id);
    if (!place) return false;
    const owner = businessOwnerId(object, place.operatorId, claims);
    if (owner !== null && owner !== viewer) return false;
  }
  return !s.landRules || ownsRect(claims, viewer, rectOf(object, asset));
};

export const useGame = create<GameState>((set, get) => {
  // A retry (including React StrictMode's second init) belongs to the same game entry.
  const visitSession = crypto.getRandomValues(new Uint32Array(4)).join('-');
  const dismissedTutorials = new Set<string>();
  /** Applies a new edit state and records the previous one for undo. */
  const commit = (next: EditState | null): boolean => {
    const edit = get().edit;
    if (!edit || !next || next === edit.state) return false;
    const selected = get().selected;
    set({
      edit: { ...edit, state: next, past: [...edit.past, edit.state].slice(-HISTORY), future: [], error: null },
      selected: selected ? (next.objects.find((o) => o.id === selected.id) ?? null) : null,
    });
    return true;
  };

  /**
   * Keep the latest committed island alongside the editor's independent draft.
   * Saving merges against that island, and cancelling shows the latest scene immediately.
   */
  let refreshing = false;
  let stopListening: () => void = () => undefined;
  let heard = 0;
  const refreshIsland = async (): Promise<void> => {
    if (refreshing) return;
    refreshing = true;
    const initial = get();
    try {
      const res = await gameRequest('/api/init?preview=1', { headers: apiHeaders() });
      if (!res.ok) return;
      const data: unknown = await res.json();
      if (!isInitResponse(data)) return;
      const s = get();
      if (!s.island || s.island.id !== data.island.id || data.island.revision < s.island.revision || s.edit?.saving || s.marketBusy || s.buildingTradeBusy) return;
      if (data.viewer && data.viewer.userId !== s.viewer?.userId) return;
      learn(data.assets ?? []);
      const selectedId = s.selected?.id;
      const selected = selectedId && !s.edit ? data.island.objects.find(o => o.id === selectedId) ?? null : s.selected;
      const economy = data.economy && initial.economy === s.economy ? data.economy : s.economy;
      set({
        island: data.island,
        economy,
        ...(data.viewer?.userId && data.viewer.userId === s.viewer?.userId && data.owned ? { owned: [...new Set([...s.owned, ...data.owned])] } : {}),
        selected,
        infoOpen: selected !== null && s.infoOpen,
        businessFor: s.businessFor && mayManageBusiness({ island: data.island, economy, viewer: s.viewer }, s.businessFor) ? s.businessFor : null,
        ...(data.wallet && initial.wallet === s.wallet ? { wallet: data.wallet } : {}),
      });
    } catch (error) {
      console.error('Failed to refresh island', error);
    } finally {
      refreshing = false;
    }
  };

  /** Is this rectangle entirely on the player's own land? (Always true when land rules are off.) */
  const mine = (rect: Rect): boolean => {
    const s = get();
    if (!s.landRules) return true;
    return ownsRect(s.island?.claims ?? [], s.viewer?.userId ?? '', rect);
  };
  const mineObject = (o: PlacedObject): boolean => canEditObject(get(), o);

  /**
   * Turns an object a quarter turn. A long piece may not fit sideways exactly
   * where it stands, so nearby positions are tried too; if no quarter turn
   * fits at all, the next ones are tried (a half turn always fits in place).
   */
  const rotateFit = (obj: PlacedObject): boolean => {
    const edit = get().edit;
    const def = getBuiltinAsset(obj.assetId);
    if (!edit || !def) return false;
    const shifts: [number, number][] = [[0, 0], [1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [-1, -1], [1, -1], [-1, 1]];
    for (let k = 1; k <= 3; k++) {
      const qt = (quarterTurnsOf(obj.rot) + k) % 4;
      const { x0: bx, y0: by, w, d } = rotationRect(obj, def, qt);
      for (const [dx, dy] of shifts) {
        const x0 = bx + dx;
        const y0 = by + dy;
        if (!mine({ x0, y0, w, d })) continue;
        if (commit(moveObject(edit.state, obj.id, x0, y0, qt))) return true;
      }
    }
    return false;
  };

  /** Adds player-made designs to the shared registry and to the store. */
  const bank = async (path: string, body: unknown): Promise<void> => {
    if (get().bankBusy) return;
    set({ bankBusy: true });
    try {
      const res = await gameRequest(path, { method: 'POST', headers: { 'Content-Type': 'application/json', ...apiHeaders() }, body: JSON.stringify(body) });
      if (res.ok) {
        const data = (await res.json()) as LoanResponse;
        set({ wallet: data.wallet, loan: data.loan });
      }
    } catch (error) {
      console.error('Bank request failed', error);
    }
    set({ bankBusy: false });
  };
  const learn = (defs: readonly AssetDef[]): void => {
    if (defs.length === 0) return;
    registerAssets(defs);
    const known = new Map(get().customAssets.map((a) => [a.id, a]));
    for (const d of defs) known.set(d.id, d);
    set({ customAssets: [...known.values()] });
  };

  /** POSTs JSON; on failure stores the error code for the market panel and returns null. */
  const marketPost = async <T>(path: string, body: unknown): Promise<T | null> => {
    set({ marketBusy: true, marketError: null });
    try {
      const res = await gameRequest(path, { method: 'POST', headers: { 'Content-Type': 'application/json', ...apiHeaders() }, body: JSON.stringify(body) });
      const data: unknown = await res.json();
      if (!res.ok) {
        if ((data as Partial<ApiError>).code === 'daily_used') void get().fetchIsland();
        set({ marketBusy: false, marketError: (data as Partial<ApiError>).code ?? 'internal' });
        return null;
      }
      set({ marketBusy: false });
      return data as T;
    } catch (error) {
      console.error('market request failed', error);
      set({ marketBusy: false, marketError: 'internal' });
      return null;
    }
  };

  let studioEpoch = 0;
  let studioViewer: string | null = null;
  const queueKey = (): string | null => (studioViewer ? 'lands:studio-queue:' + studioViewer : null);
  /**
   * The waiting line also lives on the server (/api/assets/backlog), which starts the next order itself when a
   * design is issued: the line keeps moving with the game closed and shows on any device. Nothing is sent until
   * this game has read the server's line once, so a stale local list cannot wipe orders made elsewhere.
   */
  let backlogRead = false;
  let backlogTimer: ReturnType<typeof setTimeout> | undefined;
  const syncBacklog = (): void => {
    if (!studioViewer || !backlogRead) return;
    clearTimeout(backlogTimer);
    backlogTimer = setTimeout(() => {
      const orders = get().studioQueue.map(o => ({ id: o.id, prompt: o.prompt, createdAt: o.createdAt, body: o.body, daily: o.daily, price: o.price, site: o.site }));
      void gameRequest('/api/assets/backlog', { method: 'POST', headers: { 'Content-Type': 'application/json', ...apiHeaders() }, body: JSON.stringify({ orders }) }).catch(() => {});
    }, 60);
  };
  const pullBacklog = async (epoch: number, tries = 0): Promise<void> => {
    try {
      const res = await gameRequest('/api/assets/backlog', { headers: apiHeaders() });
      if (epoch !== studioEpoch) return;
      if (!res.ok) throw new Error('Studio line unavailable');
      const data = await res.json() as StudioBacklogDTO;
      if (epoch !== studioEpoch || !Array.isArray(data?.orders)) return;
      const started = (data.started ?? []).filter(j => j?.id);
      const startedIds = new Set(started.map(j => j.id)), onServer = new Set(data.orders.map(o => o.id));
      // Finished while the game was closed: announced like any other finished piece.
      const finished = started.filter(j => j.status === 'ready' && j.result?.asset?.id);
      learn(finished.map(j => j.result!.asset));
      set(s => ({
        studioQueue: [...data.orders, ...s.studioQueue.filter(o => !onServer.has(o.id) && !startedIds.has(o.id))].slice(0, STUDIO_QUEUE_MAX),
        studioDone: [...s.studioDone.filter(d => !finished.some(j => j.id === d.id)), ...finished].slice(-STUDIO_QUEUE_MAX),
        owned: [...new Set([...s.owned, ...finished.map(j => j.result!.asset.id)])],
      }));
      backlogRead = true;
      saveQueue();
      if (started.length) void gameRequest('/api/assets/backlog/seen', { method: 'POST', headers: { 'Content-Type': 'application/json', ...apiHeaders() }, body: JSON.stringify({ ids: [...startedIds] }) }).catch(() => {});
      setTimeout(() => advanceQueue(), 0);
    } catch {
      if (epoch === studioEpoch && tries < 3) setTimeout(() => void pullBacklog(epoch, tries + 1), 4000);
    }
  };
  /** The waiting orders and the finished ones not yet placed outlive a reload of the game. */
  const saveQueue = (): void => {
    syncBacklog();
    const key = queueKey();
    if (!key) return;
    try {
      const { studioQueue, studioDone } = get();
      if (studioQueue.length || studioDone.length) localStorage.setItem(key, JSON.stringify({ queue: studioQueue, done: studioDone }));
      else localStorage.removeItem(key);
    } catch { /* This tab still holds them. */ }
  };
  const restoreQueue = (): void => {
    const key = queueKey();
    if (!key) return;
    try {
      const kept = JSON.parse(localStorage.getItem(key) ?? 'null') as { queue?: QueuedDesign[]; done?: StudioJobDTO[] } | null;
      const queue = (kept?.queue ?? []).filter(o => o && typeof o.id === 'string' && typeof o.body === 'string').slice(0, STUDIO_QUEUE_MAX);
      const done = (kept?.done ?? []).filter(j => j?.status === 'ready' && j.result?.asset?.id).slice(-STUDIO_QUEUE_MAX);
      learn(done.map(j => j.result!.asset));
      set({ studioQueue: queue, studioDone: done });
    } catch { /* Nothing was waiting. */ }
  };
  /** Sends the next waiting order once the Studio is free. A failed design holds the line until the player retries it or puts it away. */
  const advanceQueue = (skipFailed = false): void => {
    const s = get();
    const job = s.studioJob;
    if (s.studioBusy || s.studioSubmitting || s.studioReconnecting || !s.studioQueue.length) return;
    if (job?.status === 'failed' && !skipFailed) return;
    const [next, ...rest] = s.studioQueue;
    const epoch = ++studioEpoch;
    set({
      // A finished piece stays announced while the next order is on the bench, whether it has a lot or came from the workshop.
      studioDone: job?.status === 'ready' && job.result ? [...s.studioDone.filter(d => d.id !== job.id), job].slice(-STUDIO_QUEUE_MAX) : s.studioDone,
      studioQueue: rest,
      studioJob: { id: next.id, status: 'queued', createdAt: Date.now(), prompt: next.prompt, site: next.site },
      studioSubmitting: true, studioBusy: true, studioReconnecting: false,
      studioBench: { daily: !!next.daily, price: next.price ?? 0 },
    });
    saveQueue();
    void sendOrder(epoch, next.id, { body: next.body });
  };
  const receiveJob = (job: StudioJobDTO, submitted: boolean, previousGold: GoldDTO | null): void => {
    if (!job?.id || (job.status === 'ready' && !job.result?.asset?.id)) throw new Error('Incomplete Studio receipt');
    const busy = job.status === 'queued' || job.status === 'generating';
    set({ studioJob: job, studioBusy: busy, studioSubmitting: false, studioReconnecting: false, ...(busy ? {} : { studioBench: null }) });
    if (busy) return;
    // The Studio is free again: the next order in line goes in once this result has been taken in.
    setTimeout(() => advanceQueue(), 0);
    if (job.error && submitted && !job.site && !job.canRetry) set({ marketError: job.error.code });
    if (!job.result) return;
    const { asset, gold } = job.result;
    learn([asset]);
    set(s => ({ ...(s.gold === previousGold ? { gold } : {}), owned: [...new Set([...s.owned, asset.id])], lastCreated: asset }));
  };
  const trackJob = async (epoch: number, id: string, submitted: boolean, unconfirmed?: { body: string; retryFailedAt?: number }): Promise<void> => {
    if (epoch !== studioEpoch) return;
    let delay = 1600;
    try {
      const previousGold = get().gold;
      const res = await gameRequest('/api/assets/jobs' + (id ? '/' + encodeURIComponent(id) : ''), { headers: apiHeaders() });
      if (epoch !== studioEpoch) return;
      if (res.status === 401 || res.status === 404) {
        if (!id) { set({ studioJob: null, studioBusy: false, studioSubmitting: false, studioReconnecting: false }); return; }
        set({ studioReconnecting: true });
        if (res.status === 404 && unconfirmed) {
          // The original POST may have never arrived. Replay the same order and its payment key.
          const order = unconfirmed;
          window.setTimeout(() => void sendOrder(epoch, id, order), 5000);
          return;
        }
        throw new Error('Studio receipt unavailable');
      }
      if (!res.ok) throw new Error('Studio status unavailable');
      const { job } = await res.json() as { job: StudioJobDTO | null };
      if (epoch !== studioEpoch) return;
      if (!job) {
        if (id) throw new Error('Studio receipt is not available yet');
        set({ studioJob: null, studioBusy: false, studioSubmitting: false, studioReconnecting: false });
        setTimeout(() => advanceQueue(), 0);
        return;
      }
      if (id && job.id !== id) throw new Error('Studio returned a different receipt');
      // A lost retry POST can leave the previous failed attempt at this same ID.
      if (unconfirmed && job.status === 'failed' && unconfirmed.retryFailedAt === job.createdAt) {
        const order = unconfirmed;
        window.setTimeout(() => void sendOrder(epoch, id, order), 5000);
        return;
      }
      receiveJob(job, submitted, previousGold);
      if (job.status === 'ready' || job.status === 'failed') return;
      id = job.id;
      unconfirmed = undefined;
    } catch {
      if (epoch !== studioEpoch) return;
      if (id) set({ studioReconnecting: true });
      delay = 5000;
    }
    window.setTimeout(() => void trackJob(epoch, id, submitted, unconfirmed), delay);
  };
  const sendOrder = async (epoch: number, id: string, order: { body: string; retryFailedAt?: number }): Promise<void> => {
    if (epoch !== studioEpoch) return;
    try {
      const previousGold = get().gold;
      const res = await gameRequest('/api/assets/jobs', { method: 'POST', headers: { 'Content-Type': 'application/json', ...apiHeaders() }, body: order.body });
      const reply = await res.json();
      if (epoch !== studioEpoch) return;
      if (!res.ok) {
        if (!reply.code) throw new Error('Unconfirmed Studio order');
        const conflict = res.status === 409;
        set(s => ({
          studioBusy: conflict, studioSubmitting: false, studioReconnecting: conflict,
          studioJob: conflict || !s.studioJob ? null : { ...s.studioJob, status: 'failed', error: reply as ApiError },
          ...(!s.studioJob?.site ? { marketError: reply.code } : {}),
        }));
        if (conflict) await trackJob(epoch, '', false);
        return;
      }
      const job = reply.job as StudioJobDTO;
      if (job?.id !== id) throw new Error('Unconfirmed Studio order');
      receiveJob(job, true, previousGold);
      if (job.status === 'queued' || job.status === 'generating') await trackJob(epoch, id, true);
    } catch {
      if (epoch !== studioEpoch) return;
      set({ studioReconnecting: true });
      void trackJob(epoch, id, true, order);
    }
  };
  const submitDesign = async (input: { prompt: string; footprint?: [number, number]; category?: CustomCategory; daily?: boolean } | { remakeOrnament: string }, lot: Rect | null, price = 0) => {
    const daily = 'daily' in input && !!input.daily;
    const { studioBusy, studioSubmitting, studioReconnecting, studioQueue, island, edit } = get();
    if (lot && (!island || edit?.saving)) return;
    const site = lot && island ? { ...lot, islandId: island.id } : undefined;
    const prompt = 'prompt' in input ? input.prompt : getBuiltinAsset(input.remakeOrnament)?.name ?? '';
    const failedAhead = get().studioJob?.status === 'failed' && studioQueue.length > 0;
    // Commissioning never touches the building draft: whatever the player was decorating stays on screen and editable.
    const keepBuilding = site && edit ? { edit: { ...edit, tool: 'hand' as const, lot: null, movingId: null, stroking: false }, selected: null, lotNote: null, lotWant: null } : {};
    if (studioBusy || studioSubmitting || studioReconnecting || failedAhead) {
      // Another design is on the bench. The new order waits its turn; the player goes on playing.
      if ('remakeOrnament' in input || studioQueue.length >= STUDIO_QUEUE_MAX) return;
      const waiting = crypto.randomUUID();
      set({
        studioQueue: [...studioQueue, { id: waiting, prompt, site, createdAt: Date.now(), body: JSON.stringify({ ...input, site, requestId: waiting }), daily, price }],
        marketError: null, studioResult: null,
        ...keepBuilding,
      });
      saveQueue();
      return;
    }
    const epoch = ++studioEpoch;
    const id = 'remakeOrnament' in input ? ornamentRemakeId(input.remakeOrnament) : crypto.randomUUID();
    set({
      studioJob: { id, status: 'queued', createdAt: Date.now(), prompt, site }, studioSubmitting: true, studioBusy: true,
      studioReconnecting: false, marketError: null, studioResult: null, studioBench: { daily, price },
      ...keepBuilding,
    });
    await sendOrder(epoch, id, { body: JSON.stringify({ ...input, site, requestId: id }) });
  };

  return {
    load: 'loading',
    showTutorial: false,
    dismissTutorial: () => {
      const id = get().viewer?.userId;
      if (id) dismissedTutorials.add(id);
      set({ showTutorial: false });
    },
    island: null,
    viewer: null,
    wallet: null,
    loan: null,
    bankBusy: false,
    landRules: true,
    gold: null,
    goldBusy: false,
    owned: [],
    customAssets: [],
    marketTab: null,
    districtPage: null,
    economy: null,
    ledgerOpen: false,
    dayCard: null,
    closeDayCard: () => set({ dayCard: null }),
    raiseGrade: async (objectId) => {
      try {
        const res = await gameRequest('/api/business/grade', { method: 'POST', headers: { ...apiHeaders(), 'Content-Type': 'application/json' }, body: JSON.stringify({ objectId }) });
        if (!res.ok) {
          const error: ApiError = await res.json();
          return error.message || t('market.error.generic');
        }
        const raised: GradeResponse = await res.json();
        const before = get().wallet?.balance;
        const obj = get().island?.objects.find((o) => o.id === objectId);
        if (before !== undefined && obj) get().popMoney(before - raised.wallet.balance, 'facility', obj.x, obj.z, 1.6);
        set({ economy: raised.economy, wallet: raised.wallet });
        return null;
      } catch (error) {
        console.error('Failed to move the shop up a grade', error);
        return t('market.error.generic');
      }
    },
    tips: {},
    collectTips: async (objectId) => {
      const waiting = get().tips[objectId];
      if (!waiting) return null;
      // The jar is gone from the roof at once; if the server says otherwise it comes back with the next look at the books.
      set((s) => ({ tips: Object.fromEntries(Object.entries(s.tips).filter(([id]) => id !== objectId)) }));
      try {
        const res = await gameRequest('/api/tips/collect', { method: 'POST', headers: { ...apiHeaders(), 'Content-Type': 'application/json' }, body: JSON.stringify({ objectId }) });
        if (!res.ok) return null;
        const paid: TipsCollectResponse = await res.json();
        set({ tips: paid.tips, wallet: paid.wallet });
        return paid.paid;
      } catch (error) {
        console.error('Failed to collect tips', error);
        return null;
      }
    },
    board: null,
    boardOpen: false,
    boardBusy: false,
    openBoard: () => set({ boardOpen: true, ledgerOpen: false, mailboxOpen: false, marketTab: null, businessFor: null, cinematic: false, selected: null }),
    closeBoard: () => set({ boardOpen: false }),
    note: null,
    noteLines: null,
    noteBusy: false,
    shareDay: async () => {
      if (get().noteBusy) return null;
      set({ noteBusy: true });
      try {
        const res = await gameRequest('/api/share/day', { method: 'POST', headers: apiHeaders() });
        if (!res.ok) {
          const error: ApiError = await res.json();
          return error.message || t('market.error.generic');
        }
        const shared: DayNoteResponse = await res.json();
        set({ note: shared.note, noteLines: shared.lines });
        return null;
      } catch (error) {
        console.error('Failed to share the day', error);
        return t('market.error.generic');
      } finally {
        set({ noteBusy: false });
      }
    },
    claimBoard: async (claim) => {
      if (get().boardBusy) return t('market.error.generic');
      set({ boardBusy: true });
      try {
        const res = await gameRequest('/api/board/claim', { method: 'POST', headers: { ...apiHeaders(), 'Content-Type': 'application/json' }, body: JSON.stringify(claim) });
        if (!res.ok) {
          const error: ApiError = await res.json();
          return error.message || t('market.error.generic');
        }
        const paid: BoardClaimResponse = await res.json();
        set({ board: paid.board, wallet: paid.wallet, income: { amount: paid.paid, at: Date.now() } });
        return null;
      } catch (error) {
        console.error('Failed to collect from the board', error);
        return t('market.error.generic');
      } finally {
        set({ boardBusy: false });
      }
    },
    income: null,
    businessFor: null,
    buildingTradeBusy: false,
    listings: [],
    mySales: null,
    generator: undefined,
    marketBusy: false,
    studioBusy: false,
    studioSubmitting: false,
    studioReconnecting: false,
    studioJob: null,
    studioQueue: [],
    studioDone: [],
    cancelQueuedDesign: (id) => { set(s => ({ studioQueue: s.studioQueue.filter(o => o.id !== id) })); saveQueue(); },
    skipFailedDesign: () => {
      if (get().studioJob?.status !== 'failed') return;
      if (get().studioQueue.length) advanceQueue(true);
    },
    marketError: null,
    lastCreated: null,
    lotNote: null,
    lotWant: null,
    moneyPops: [],
    popMoney: (amount, what, tx, tz, lift = 1.2) => set((s) => ({ moneyPops: [...s.moneyPops.slice(-5), { id: ++popSeq, at: Date.now(), amount, what, tx, tz, lift }] })),
    clearMoneyPops: (before) => set((s) => ({ moneyPops: s.moneyPops.filter((p) => p.at > before) })),
    studioResult: null,
    selected: null,
    mood: startMood ?? 'day',
    autoTime: startMood === null,
    setAutoTime: () => set({ autoTime: true }),
    daily: null,
    savedAt: null,
    buyerSays: [],
    sayBuyer: (resident, text, mine, counter) =>
      set((s) => {
        const now = Date.now();
        const live = s.buyerSays.filter((b) => b.until > now && b.resident !== resident).slice(-2);
        return { buyerSays: [...live, { id: ++popSeq, resident, text, mine, until: now + 6500, counter }] };
      }),
    grid: false,
    cinematic: false,
    edit: null,
    parkedEdit: null,

    fetchIsland: async (preview = false) => {
      const previousGold = get().gold;
      set({ load: 'loading' });
      try {
        await platformReady;
        const headers = apiHeaders();
        if (!preview) headers['x-lands-visit-session'] = visitSession;
        const res = await gameRequest(preview ? '/api/init?preview=1' : '/api/init', { headers });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const data: unknown = await res.json();
        if (!isInitResponse(data)) throw new Error('Unexpected response');
        // Register designs before the island is shown so the renderer can resolve them.
        learn(data.assets ?? []);
        // Only a response that carries a gift may change it: a second load must not wipe the news.
        const residentsDemo = import.meta.env.MODE === 'harbor' && data.island.id === 'locals-harbor';
        const showTutorial = !residentsDemo && !!data.firstVisit && !!data.viewer.userId && !dismissedTutorials.has(data.viewer.userId);
        // Back on a later island day, with books that closed yesterday: show how it went, once.
        let dayCard: { day: number } | null = null;
        if (!preview && !residentsDemo && data.viewer.userId && data.economy) {
          const seenKey = `lands:seen-day:${data.viewer.userId}:${data.island.id}`;
          try {
            const seen = Number(window.localStorage.getItem(seenKey));
            const closed = data.economy.ownerNet[data.viewer.userId]?.yesterday;
            if (Number.isFinite(seen) && seen > 0 && seen < data.economy.day && closed !== null && closed !== undefined) dayCard = { day: data.economy.day };
            window.localStorage.setItem(seenKey, String(data.economy.day));
          } catch {
            /* private mode: no card, nothing else changes */
          }
        }
        // Permanent licenses can arrive from a purchase or a Studio delivery while init is in flight.
        const current = get();
        const sameViewer = !!data.viewer.userId && current.viewer?.userId === data.viewer.userId;
        const owned = sameViewer
          ? [...new Set([...(data.owned ?? []), ...current.owned])] : data.owned ?? [];
        const gold = sameViewer && previousGold !== current.gold ? current.gold : data.gold ?? null;
        set({ ...(data.daily ? { daily: data.daily } : {}), ...(dayCard ? { dayCard } : {}), showTutorial, load: 'ready', island: data.island, viewer: data.viewer, wallet: data.wallet ?? null, gold, owned, economy: data.economy ?? null, board: data.board ?? null, note: data.note ?? null, tips: data.tips ?? {}, loan: data.loan ?? null, landRules: data.landRules !== false,
          ...(data.viewer.userId !== current.viewer?.userId || data.island.id !== current.island?.id ? { parkedEdit: null, edit: null, studioResult: null } : {}),
        });
        if (!preview) void get().fetchMail();
        if (!preview && data.viewer.userId !== studioViewer) {
          studioViewer = data.viewer.userId;
          const epoch = ++studioEpoch;
          set({ studioJob: null, studioBusy: false, studioSubmitting: false, studioReconnecting: false, studioResult: null, lastCreated: null, studioQueue: [], studioDone: [] });
          backlogRead = false;
          restoreQueue();
          if (studioViewer) { void trackJob(epoch, '', false); void pullBacklog(epoch); }
        }
        // On Reddit, neighbours' changes arrive as they happen; the poll remains as the fallback.
        stopListening();
        stopListening = onIslandChanged(islandChannel(data.island.id), data.viewer.userId, () => {
          window.clearTimeout(heard);
          heard = window.setTimeout(() => void get().pollEconomy(preview), 250);
        });
      } catch (error) {
        console.error('Failed to load island', error);
        set({ load: 'error' });
      }
    },
    select: (object) => set({ selected: object, infoOpen: false, quickError: null }),
    infoOpen: false,
    toggleInfo: () => set((s) => ({ infoOpen: !s.infoOpen })),
    quick: false,
    quickError: null,
    quickChange: async (objectId, change) => {
      if (get().edit || get().quick) return;
      // The same path as build mode (so every rule and the server check apply), without showing the editor.
      set({ quick: true, quickError: null });
      get().startEdit();
      const obj = get().edit?.state.objects.find((o) => o.id === objectId);
      if (obj) {
        set((s) => ({ selected: obj, edit: s.edit ? { ...s.edit, tool: 'hand' } : s.edit }));
        if (change === 'rotate') get().rotateSelected();
        else get().scaleSelected(change === 'bigger' ? 0.1 : -0.1);
      }
      const changed = isDirty(get().edit);
      if (changed) await get().save();
      const failed = get().edit?.error ?? (changed ? null : 'invalid_edit');
      if (get().edit) get().cancelEdit();
      set({ quick: false, quickError: failed, selected: get().island?.objects.find((o) => o.id === objectId) ?? null });
    },
    quickDragStart: (objectId) => {
      if (get().edit || get().quick) return false;
      set({ quick: true, quickError: null });
      get().startEdit();
      const obj = get().edit?.state.objects.find((o) => o.id === objectId);
      const held = !!obj && get().beginDrag(obj);
      if (!held) {
        get().cancelEdit();
        set({ quick: false, selected: get().island?.objects.find((o) => o.id === objectId) ?? null });
      }
      return held;
    },
    quickDragEnd: async (objectId, at) => {
      if (!get().quick) return;
      get().endDrag(objectId, at);
      const changed = isDirty(get().edit);
      if (changed) await get().save();
      const failed = get().edit?.error ?? null;
      if (get().edit) get().cancelEdit();
      set({ quick: false, quickError: failed, selected: get().island?.objects.find((o) => o.id === objectId) ?? null });
    },
    editObject: (objectId) => {
      get().startEdit();
      const obj = get().edit?.state.objects.find((o) => o.id === objectId);
      set((s) => ({ selected: obj ?? null, edit: s.edit ? { ...s.edit, tool: 'hand' } : s.edit }));
    },
    mailUnread: [],
    mailboxOpen: false,
    openMailbox: () => set({ mailboxOpen: true, marketTab: null, selected: null, ledgerOpen: false, boardOpen: false, businessFor: null, cinematic: false }),
    closeMailbox: () => set({ mailboxOpen: false }),
    fetchMail: async () => {
      if (!get().viewer?.userId) return;
      try {
        const res = await gameRequest('/api/mail', { headers: apiHeaders() });
        if (!res.ok) return;
        const data = (await res.json()) as MailInboxResponse;
        set({ mailUnread: data.threads.filter((thread) => thread.unread) });
      } catch {
        /* The next round tries again. */
      }
    },
    setMood: (mood) => set({ mood, autoTime: false }),
    toggleGrid: () => set((s) => ({ grid: !s.grid })),
    setCinematic: (on) => set((s) => ({ cinematic: on, selected: on ? null : s.selected })),

    startEdit: () => {
      const { island, parkedEdit, quick } = get();
      if (!island) return;
      // One-tap edits save their own temporary draft. Only entering Build resumes paused work.
      const parked = !quick && parkedEdit?.base.id === island.id ? parkedEdit : null;
      // Work left unsaved in this browser (a reload, a crash) comes back exactly as it was.
      const kept = !parked && !quick ? readDraft(get().viewer?.userId, island.id) : null;
      const restored: EditSession | null = kept ? {
        base: kept.base,
        state: { grid: decodeGrid(kept.grid), objects: kept.objects },
        past: [{ grid: decodeGrid(kept.base.grid), objects: kept.base.objects }],
        future: [],
        tool: 'hand', terrain: Terrain.Grass, brush: 1, assetId: null, turns: 0, movingId: null,
        lot: null, claim: null, stroking: false, saving: false, error: null,
      } : null;
      const resume = parked ?? restored;
      set({
        mailboxOpen: false, marketTab: null, boardOpen: false,
        businessFor: null,
        selected: null,
        cinematic: false,
        ...(parked ? { parkedEdit: null } : {}),
        ...(restored ? { draftRestoredAt: Date.now() } : {}),
        edit: resume ?? {
          base: island,
          state: { grid: decodeGrid(island.grid), objects: island.objects },
          past: [],
          future: [],
          // A newcomer has no land yet: buying some comes first.
          tool: get().landRules && tilesOwnedBy(island.claims ?? [], get().viewer?.userId ?? '') === 0 ? 'claim' : 'terrain',
          terrain: Terrain.Grass,
          brush: 1,
          assetId: null,
          turns: 0,
          movingId: null,
          lot: null,
          claim: null,
          stroking: false,
          saving: false,
          error: null,
        },
      });
    },
    reloadEdit: async () => {
      if (get().load === 'loading' || get().edit?.saving) return;
      await get().fetchIsland();
      if (get().load !== 'ready' || !get().edit) return;
      get().cancelEdit();
      get().startEdit();
    },
    cancelEdit: () => {
      const { edit, quick, viewer } = get();
      // Cancel is the player throwing the draft away on purpose. A one-tap edit's own temporary draft never touches the kept one.
      if (edit && !quick) forgetDraft(viewer?.userId, edit.base.id);
      set({ edit: null, selected: null, studioResult: null });
    },
    setTool: (tool) => set((s) => (s.edit ? { edit: { ...s.edit, tool, movingId: null }, selected: tool === 'hand' ? s.selected : null } : {})),
    setTerrain: (type) => set((s) => (s.edit ? { edit: { ...s.edit, tool: 'terrain', terrain: type, movingId: null }, selected: null } : {})),
    setBrush: (size) => set((s) => (s.edit ? { edit: { ...s.edit, brush: size } } : {})),
    chooseAsset: (assetId) =>
      set((s) => (s.edit ? { edit: { ...s.edit, tool: 'place', assetId, movingId: null }, selected: null } : {})),
    rotateGhost: () => set((s) => (s.edit ? { edit: { ...s.edit, turns: (s.edit.turns + 1) % 4 } } : {})),

    // A brush stroke is one undo step: the pre-stroke state is pushed once.
    beginStroke: () =>
      set((s) => (s.edit ? { edit: { ...s.edit, stroking: true, past: [...s.edit.past, s.edit.state].slice(-HISTORY), future: [], error: null } } : {})),
    paintAt: (tx, ty) => {
      const edit = get().edit;
      if (!edit) return;
      // Only tiles on the player's own land take paint.
      const tiles = brushTiles(tx, ty, edit.brush).filter(([x, y]) => mine({ x0: x, y0: y, w: 1, d: 1 }));
      const next = paintTiles(edit.state, tiles, edit.terrain);
      if (next !== edit.state) set({ edit: { ...edit, state: next } });
    },
    endStroke: () => {
      const edit = get().edit;
      if (!edit || !edit.stroking) return;
      // Nothing changed during the stroke: drop the undo step again.
      const unchanged = edit.past.length > 0 && edit.past[edit.past.length - 1] === edit.state;
      set({ edit: { ...edit, stroking: false, past: unchanged ? edit.past.slice(0, -1) : edit.past } });
    },

    placeAt: (px, pz) => {
      const edit = get().edit;
      if (!edit || !edit.assetId) return false;
      const def = getBuiltinAsset(edit.assetId);
      if (!def) return false;
      const [w, d] = footprintOf(def, edit.turns);
      const [x0, y0] = snapOrigin(px, pz, w, d);
      if (!mine({ x0, y0, w, d })) return false;
      if (edit.movingId) {
        const ok = commit(moveObject(edit.state, edit.movingId, x0, y0, edit.turns));
        if (ok) set((s) => (s.edit ? { edit: { ...s.edit, tool: 'hand', movingId: null } } : {}));
        return ok;
      }
      return commit(placeObject(edit.state, { id: newId(), assetId: edit.assetId, x0, y0, quarterTurns: edit.turns }));
    },
    removeSelected: () => {
      const { edit, island, selected, quick } = get();
      if (!selected || quick || edit?.saving) return;
      const object = (edit ? edit.state.objects : island?.objects)?.find(o => o.id === selected.id);
      if (!object || !mineObject(object)) return;
      const id = object.id;
      // Removal from the island opens a draft. Save confirms it, just as it does in Build.
      if (!edit) get().editObject(id);
      const draft = get().edit;
      if (draft && commit(removeObject(draft.state, id))) window.__engine?.vanishObject(object);
    },
    rotateSelected: () => {
      const { edit, selected } = get();
      if (edit && selected && mineObject(selected)) rotateFit(selected);
    },
    scaleSelected: (delta) => {
      const { edit, selected } = get();
      if (edit && selected && mineObject(selected)) commit(scaleObject(edit.state, selected.id, selected.scale + delta));
    },
    beginDrag: (object) => {
      const edit = get().edit;
      if (!edit || !mineObject(object)) return false;
      set({ edit: { ...edit, tool: 'place', assetId: object.assetId, turns: quarterTurnsOf(object.rot), movingId: object.id }, selected: null });
      return true;
    },
    endDrag: (id, at) => {
      if (at) get().placeAt(at.x, at.z);
      set((s) => (s.edit ? { edit: { ...s.edit, tool: 'hand', movingId: null }, selected: s.edit.state.objects.find((o) => o.id === id) ?? null } : {}));
    },
    moveSelected: () => {
      const { edit, selected } = get();
      if (!edit || !selected || !mineObject(selected)) return;
      set({
        edit: { ...edit, tool: 'place', assetId: selected.assetId, turns: quarterTurnsOf(selected.rot), movingId: selected.id },
        selected: null,
      });
    },

    undo: () => {
      const edit = get().edit;
      if (!edit || edit.past.length === 0) return;
      const prev = edit.past[edit.past.length - 1];
      set({ edit: { ...edit, state: prev, past: edit.past.slice(0, -1), future: [edit.state, ...edit.future], movingId: null }, selected: null });
    },
    redo: () => {
      const edit = get().edit;
      if (!edit || edit.future.length === 0) return;
      const next = edit.future[0];
      set({ edit: { ...edit, state: next, past: [...edit.past, edit.state], future: edit.future.slice(1), movingId: null }, selected: null });
    },

    save: async () => {
      const { edit, island } = get();
      if (!edit || !island || edit.saving) return;
      if (!isDirty(edit)) {
        set({ edit: null, selected: null });
        return;
      }
      set({ edit: { ...edit, saving: true, error: null } });
      try {
        const draft: SaveIslandRequest = { revision: edit.base.revision, grid: encodeGrid(edit.state.grid), objects: edit.state.objects };
        const send = (body: SaveIslandRequest) => gameRequest('/api/island/save', {
          method: 'POST', headers: { 'Content-Type': 'application/json', ...apiHeaders() }, body: JSON.stringify(body),
        });
        const first = island.revision === draft.revision ? draft : mergeDraft(edit.base, draft, island);
        if (!first) {
          set({ edit: { ...edit, saving: false, error: 'conflict' } });
          return;
        }
        let res = await send(first);
        if (res.status === 409) {
          const latest = await gameRequest('/api/init?preview=1', { headers: apiHeaders() });
          if (latest.ok) {
            const live: unknown = await latest.json();
            if (isInitResponse(live)) {
              learn(live.assets ?? []);
              const merged = mergeDraft(edit.base, draft, live.island);
              if (merged) res = await send(merged);
            }
          }
        }
        const data: unknown = await res.json();
        if (!res.ok) {
          const err = data as Partial<ApiError>;
          set((s) => (s.edit ? { edit: { ...s.edit, saving: false, error: err.code ?? 'internal' } } : {}));
          return;
        }
        const ok = data as SaveIslandResponse;
        // Show what was paid above what was built (or above the changed ground).
        const paid = ok.charged;
        if (paid > 0) {
          const had = new Set(edit.base.objects.map((o) => o.id));
          const fresh = edit.state.objects.filter((o) => !had.has(o.id));
          const own = (ok.island.claims ?? []).filter((c) => c.owner === get().viewer?.userId);
          const spots = fresh.length ? fresh.map((o) => [o.x, o.z]) : own.map((c) => [c.x0 + c.w / 2, c.y0 + c.d / 2]);
          const n = Math.max(1, spots.length);
          const cx = spots.reduce((sum, p) => sum + p[0], 0) / n;
          const cz = spots.reduce((sum, p) => sum + p[1], 0) / n;
          if (spots.length) get().popMoney(paid, 'build', cx, cz, fresh.length ? 1.6 : 0.8);
        }
        const savedAt = Date.now();
        window.setTimeout(() => set((s) => (s.savedAt === savedAt ? { savedAt: null } : {})), 2600);
        if (!get().quick) forgetDraft(get().viewer?.userId, edit.base.id);
        set({ island: ok.island, wallet: ok.wallet, edit: null, selected: null, savedAt, studioResult: null });
        // What was just built may have opened for business: bring the books up to date right away.
        void get().pollEconomy();
      } catch (error) {
        console.error('Failed to save island', error);
        set((s) => (s.edit ? { edit: { ...s.edit, saving: false, error: 'internal' } } : {}));
      }
    },

    openLedger: () => {
      set({ ledgerOpen: true, boardOpen: false, mailboxOpen: false, marketTab: null, businessFor: null, cinematic: false });
      void get().pollEconomy();
    },
    closeLedger: () => set({ ledgerOpen: false }),
    borrow: async (amount) => bank('/api/loan/take', { amount }),
    repay: async () => bank('/api/loan/repay', {}),
    addFloor: async (objectId) => {
      if (get().bankBusy) return 'busy';
      set({ bankBusy: true });
      let result: string | null = 'internal';
      try {
        const res = await gameRequest('/api/business/upgrade', { method: 'POST', headers: { 'Content-Type': 'application/json', ...apiHeaders() }, body: JSON.stringify({ objectId }) });
        const data: unknown = await res.json();
        if (!res.ok) result = (data as Partial<ApiError>).code ?? 'internal';
        else {
          const ok = data as BusinessResponse;
          const before = get().wallet?.balance;
          const obj = ok.island?.objects.find((o) => o.id === objectId);
          if (ok.wallet && before !== undefined && obj) get().popMoney(before - ok.wallet.balance, 'build', obj.x, obj.z, 1.6);
          set((s) => ({ ...(ok.island ? { island: ok.island } : {}), ...(ok.wallet ? { wallet: ok.wallet } : {}), selected: obj && s.selected?.id === objectId ? obj : s.selected }));
          // The taller model is in place a moment later: give it the same wobble as a tap.
          window.setTimeout(() => window.__engine?.bounceObject(objectId), 120);
          result = null;
        }
      } catch (error) {
        console.error('Failed to add a floor', error);
      }
      set({ bankBusy: false });
      void get().pollEconomy();
      return result;
    },
    reportAsset: async (assetId, reason) => {
      try {
        const res = await gameRequest('/api/assets/report', { method: 'POST', headers: { 'Content-Type': 'application/json', ...apiHeaders() }, body: JSON.stringify({ assetId, reason }) });
        return res.ok;
      } catch (error) {
        console.error('Failed to report', error);
        return false;
      }
    },
    buyGold: async (sku) => {
      if (get().goldBusy) return t('market.error.generic');
      set({ goldBusy: true });
      try {
        if (!(await purchaseGold(sku))) return t('gold.buy.cancelled');
        // Reddit calls the server to deliver the Gold; it can land a moment after the purchase closes.
        const before = get().gold?.balance ?? 0;
        for (let attempt = 0; attempt < 6; attempt++) {
          const res = await gameRequest('/api/gold', { headers: apiHeaders() });
          if (res.ok) {
            const gold = (await res.json()) as GoldDTO;
            set({ gold });
            if (gold.balance > before) return null;
          }
          await new Promise((r) => setTimeout(r, 700));
        }
        return t('gold.buy.pending');
      } catch (error) {
        console.error('Failed to buy Gold', error);
        return t('market.error.generic');
      } finally {
        set({ goldBusy: false });
      }
    },
    pollEconomy: async (preview = false) => {
      // While something is being bought or saved the wallet is in flux; skip this round.
      if (get().marketBusy || get().buildingTradeBusy || get().edit?.saving) return;
      const initial = get();
      try {
        const res = await gameRequest('/api/economy', { headers: apiHeaders() });
        if (!res.ok) return;
        const data = (await res.json()) as EconomyResponse;
        const current = get();
        if (current.marketBusy || current.buildingTradeBusy || current.edit?.saving || current.island !== initial.island || current.wallet !== initial.wallet || current.economy !== initial.economy) return;
        const before = get().wallet?.balance;
        const after = data.wallet?.balance;
        const gained = before !== undefined && after !== undefined ? after - before : 0;
        set({ economy: data.economy, ...(data.board ? { board: data.board } : {}), ...(data.note ? { note: data.note, ...(data.note.shared ? {} : { noteLines: null }) } : {}), ...(data.tips ? { tips: data.tips } : {}), ...(data.loan ? { loan: data.loan } : {}), ...(data.wallet ? { wallet: data.wallet } : {}), ...(gained > 0 ? { income: { amount: gained, at: Date.now() } } : {}) });
        if (!preview) void get().fetchMail();
        // Somebody else built or bought land since this screen loaded: show it.
        if (data.revision !== undefined && data.revision !== get().island?.revision) void refreshIsland();
      } catch (error) {
        console.error('Failed to poll economy', error);
      }
    },
    openBusiness: (objectId) => {
      const s = get();
      if (!mayManageBusiness(s, objectId)) {
        const object = s.island?.objects.find(o => o.id === objectId) ?? null;
        set({ selected: object, businessFor: null, infoOpen: false });
        return;
      }
      set({ businessFor: objectId, mailboxOpen: false, marketTab: null, cinematic: false });
    },
    closeBusiness: () => set({ businessFor: null }),
    tradeBuilding: async (action, objectId, price, listedRevision) => {
      if (get().buildingTradeBusy) return t('market.error.generic');
      set({ buildingTradeBusy: true });
      try {
        const res = await gameRequest(`/api/building/${action}`, {
          method: 'POST', headers: { ...apiHeaders(), 'Content-Type': 'application/json' },
          body: JSON.stringify({ objectId, price, listedRevision }),
        });
        if (!res.ok) {
          const error: ApiError = await res.json();
          return error.message || t('market.error.generic');
        }
        const trade: BuildingTradeResponse = await res.json();
        const current = get();
        if (current.island?.id === trade.island.id && current.island.revision <= trade.island.revision) {
          const object = trade.island.objects.find(o => o.id === objectId);
          set({
            island: trade.island, wallet: trade.wallet,
            ...(current.selected?.id === objectId ? { selected: object ?? null, infoOpen: current.infoOpen || action === 'purchase' } : {}),
          });
          if (trade.paid > 0 && object) get().popMoney(trade.paid, 'purchase', object.x, object.z);
        }
        return null;
      } catch {
        return t('market.error.generic');
      } finally {
        set({ buildingTradeBusy: false });
        void get().pollEconomy();
      }
    },
    openMarket: (tab = 'browse') => {
      set({ mailboxOpen: false, marketTab: tab, districtPage: null, marketError: null, selected: null, cinematic: false, businessFor: null, ledgerOpen: false, boardOpen: false });
      if (tab !== 'land') void get().fetchMarket();
    },
    openDistrict: (districtPage) => set({ districtPage, mailboxOpen: false, marketTab: 'land', marketError: null, selected: null, cinematic: false, businessFor: null, ledgerOpen: false }),
    closeMarket: () => set({ marketTab: null, districtPage: null, marketError: null }),
    prefetchMarket: async () => {
      if (get().marketTab !== null || get().listings.length > 0) return;
      try {
        const res = await gameRequest('/api/market', { headers: apiHeaders() });
        if (!res.ok) return;
        const data = (await res.json()) as MarketResponse;
        learn(data.listings.map((l) => l.asset));
        if (get().marketTab === null) set({ listings: data.listings, mySales: data.mySales, generator: data.generator });
      } catch { /* The market fetches it again when it opens. */ }
    },
    fetchMarket: async () => {
      if (get().generator === null) set({ generator: undefined });
      try {
        const res = await gameRequest('/api/market', { headers: apiHeaders() });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const data = (await res.json()) as MarketResponse;
        learn(data.listings.map((l) => l.asset));
        set({ listings: data.listings, mySales: data.mySales, generator: data.generator });
      } catch (error) {
        console.error('Failed to load market', error);
        set({ marketError: 'internal', generator: null });
      }
    },
    setClaim: (rect) => set((s) => (s.edit ? { edit: { ...s.edit, claim: rect, error: null } } : {})),
    buyLandForLot: async (expectedPrice) => {
      const s = get();
      const want = s.lotWant;
      const rect = want && s.island ? missingLand(s.island.claims ?? [], s.viewer?.userId ?? '', want) : null;
      if (!want || !rect) return;
      await get().buyLand(expectedPrice, rect, want);
    },
    buyLand: async (expectedPrice, forRect, thenLot) => {
      const { edit, island } = get();
      const rect = forRect ?? edit?.claim;
      if (!edit || !island || !rect || edit.saving) return;
      set({ edit: { ...edit, saving: true, error: null } });
      try {
        const res = await gameRequest('/api/land/buy', { method: 'POST', headers: { 'Content-Type': 'application/json', ...apiHeaders() }, body: JSON.stringify({ revision: island.revision, ...rect, expectedPrice }) });
        const data: unknown = await res.json();
        if (!res.ok) {
          set((s) => (s.edit ? { edit: { ...s.edit, saving: false, error: (data as Partial<ApiError>).code ?? 'internal' } } : {}));
          // Most often somebody else got there first, or the price moved: bring the map up to date so the next try is right.
          void refreshIsland();
          return;
        }
        const ok = data as BuyLandResponse;
        const hadLand = tilesOwnedBy(island.claims ?? [], get().viewer?.userId ?? '') > 0;
        get().popMoney(ok.paid, 'land', rect.x0 + rect.w / 2, rect.y0 + rect.d / 2, 0.9);
        // The island now has the new land (and a new revision). Whatever is being built is kept:
        // buying land touches neither the terrain nor the objects of this session.
        set((s) => ({
          island: ok.island,
          wallet: ok.wallet,
          lotNote: null,
          lotWant: null,
          edit: s.edit ? (thenLot ? { ...s.edit, saving: false, error: null, claim: null, tool: 'lot', lot: canUseLot(s.edit.state, thenLot) ? thenLot : null } : // The first piece leads on to building. Someone adding to their land stays on Land: the next drag marks the next piece.
              { ...s.edit, saving: false, error: null, claim: null, tool: hadLand ? 'claim' : 'terrain' }) : s.edit,
        }));
      } catch (error) {
        console.error('Failed to buy land', error);
        set((s) => (s.edit ? { edit: { ...s.edit, saving: false, error: 'internal' } } : {}));
      }
    },
    startLot: () => {
      if (get().studioQueue.length >= STUDIO_QUEUE_MAX) return;
      if (!get().edit) get().startEdit();
      // No land yet: there is nowhere to build, so land comes first.
      const s0 = get();
      if (s0.landRules && tilesOwnedBy(s0.island?.claims ?? [], s0.viewer?.userId ?? '') === 0) {
        set((s) => (s.edit ? { edit: { ...s.edit, tool: 'claim', claim: null }, marketTab: null } : {}));
        return;
      }
      set((s) => (s.edit ? { edit: { ...s.edit, tool: 'lot', lot: null, movingId: null }, marketTab: null, marketError: null, selected: null, studioResult: null } : {}));
      void get().fetchMarket();
    },
    setLot: (lot, note = null, want = null) => set((s) => (s.edit ? { edit: { ...s.edit, lot, error: null }, marketError: null, lotNote: lot ? null : note, lotWant: lot ? null : want } : {})),
    finishStudio: () =>
      set((s) => {
        if (!s.edit) return { studioResult: null };
        // Leave the new piece selected, so Move / Rotate / size are right there.
        const made = s.studioResult ? ([...s.edit.state.objects].reverse().find((o) => o.assetId === s.studioResult?.id) ?? null) : null;
        return { edit: { ...s.edit, tool: 'hand', lot: null }, studioResult: null, marketError: null, selected: made };
      }),
    placeStudioAtSite: (jobId) => {
      const s = get();
      const job = jobId ? [s.studioJob, ...s.studioDone].find(j => j?.id === jobId) : s.studioJob;
      const asset = job?.result?.asset, site = job?.site;
      if (job?.status !== 'ready' || !asset || !site || !s.island || site.islandId !== s.island.id ||
          s.quick || s.edit?.saving || !s.owned.includes(asset.id)) return false;
      const [w, d] = asset.footprint;
      if (w > site.w || d > site.d) return false;
      const x0 = site.x0 + Math.floor((site.w - w) / 2), y0 = site.y0 + Math.floor((site.d - d) / 2);
      const footprint = { x0, y0, w, d };
      if (!mine(footprint)) return false;
      const draft = s.edit ?? s.parkedEdit;
      const state = draft?.state ?? { grid: decodeGrid(s.island.grid), objects: s.island.objects };
      const placement = { id: newId(), assetId: asset.id, x0, y0, quarterTurns: 0 };
      if (draft && draft.base.revision !== s.island.revision) {
        const merged = mergeDraft(draft.base, { revision: draft.base.revision, grid: encodeGrid(state.grid), objects: state.objects }, s.island);
        if (!merged || !placeObject(clearNatureIn({ grid: decodeGrid(merged.grid), objects: merged.objects }, footprint), placement)) return false;
      }
      const next = placeObject(clearNatureIn(state, footprint), placement);
      if (!next || !s.placeAsset(asset.id) || !commit(next)) return false;
      set(s => ({ edit: s.edit && { ...s.edit, tool: 'lot' }, studioResult: asset, studioDone: s.studioDone.filter(d => d.id !== job.id) }));
      saveQueue();
      return true;
    },
    rotateCreated: () => {
      const { edit, studioResult } = get();
      if (!edit || !studioResult) return;
      const obj = [...edit.state.objects].reverse().find((o) => o.assetId === studioResult.id);
      if (!obj) return;
      rotateFit(obj);
    },
    createOnLot: async (prompt, daily = false) => {
      const lot = get().edit?.lot;
      if (!lot) return;
      await submitDesign({ prompt, daily, footprint: [lot.w, lot.d] }, lot);
    },
    workshopOpen: false,
    spotlight: null,
    spotlightLit: [],
    showSpotlight: request => {
      // It takes the whole screen: whatever sheet or card was open makes way.
      set({ spotlight: request, selected: null, ledgerOpen: false, marketTab: null, districtPage: null, boardOpen: false, mailboxOpen: false });
    },
    closeSpotlight: () => set({ spotlight: null, spotlightLit: [] }),
    openWorkshop: () => {
      // The workshop sits over whatever the player was doing; a building draft underneath is left exactly as it is.
      set((s) => ({
        workshopOpen: true, marketTab: null, marketError: null, selected: null, studioResult: null,
        edit: s.edit && s.edit.tool === 'lot' ? { ...s.edit, tool: 'hand', lot: null } : s.edit,
      }));
      void get().fetchMarket();
    },
    closeWorkshop: () => set({ workshopOpen: false, marketError: null }),
    createInWorkshop: async (prompt, footprint, daily, price = 0) => {
      await submitDesign({ prompt, daily, footprint }, null, price);
    },
    studioBench: null,
    draftRestoredAt: null,
    placeWhy: null,
    retryStudioJob: async () => {
      const { studioJob: job, island, studioBusy } = get();
      if (studioBusy || job?.status !== 'failed' || !job.canRetry || (job.site && job.site.islandId !== island?.id)) return;
      const epoch = ++studioEpoch;
      set({
        studioJob: { ...job, status: 'queued', error: undefined }, studioBusy: true, studioSubmitting: true,
        studioReconnecting: false, marketError: null,
      });
      // The server retains the original brief, lot and payment choice, including free remakes.
      await sendOrder(epoch, job.id, { retryFailedAt: job.createdAt,
        body: JSON.stringify({ requestId: job.id, retryOf: job.id, retryFailedAt: job.createdAt }) });
    },
    placeAsset: (assetId) => {
      const s = get();
      if (!s.island || s.quick || s.edit?.saving || !getBuiltinAsset(assetId) || (!isBuiltinAsset(assetId) && !s.owned.includes(assetId))) return false;
      if (s.showTutorial) s.dismissTutorial();
      if (!s.edit) s.startEdit();
      get().endStroke();
      const edit = get().edit!;
      set({
        edit: { ...edit, tool: 'place', assetId, movingId: null, turns: 0, lot: null, error: null },
        marketTab: null, districtPage: null, mailboxOpen: false, ledgerOpen: false, businessFor: null,
        selected: null, infoOpen: false, cinematic: false, studioResult: null, marketError: null, lotNote: null, lotWant: null,
      });
      return true;
    },
    createAsset: async (prompt, category, footprint) => {
      await submitDesign({ prompt, category, ...(footprint ? { footprint } : {}) }, null);
    },
    remakeOrnament: async assetId => { await submitDesign({ remakeOrnament: assetId }, null); },
    fitOwnedDesign: async (assetId, footprint) => {
      const viewer = get().viewer?.userId;
      if (!viewer || get().marketBusy) return null;
      const fitted = await marketPost<FitAssetResponse>('/api/assets/fit', { assetId, footprint });
      if (!fitted || get().viewer?.userId !== viewer) return null;
      learn([fitted.asset]);
      set(s => ({ owned: s.owned.includes(fitted.asset.id) ? s.owned : [...s.owned, fitted.asset.id] }));
      return fitted.asset;
    },
    buyListing: async (listingId, expectedPrice) => {
      const data = await marketPost<BuyResponse>('/api/market/buy', { listingId, expectedPrice });
      if (!data) {
        const error = get().marketError ?? 'internal';
        if (error === 'conflict' || error === 'not_found') await get().fetchMarket();
        return error;
      }
      learn([data.asset]);
      set((s) => ({ wallet: data.wallet, owned: [...new Set([...s.owned, data.asset.id])] }));
      await get().fetchMarket();
      return null;
    },
    listAsset: async (assetId, price) => {
      const data = await marketPost<ListAssetResponse>('/api/market/list', { assetId, price });
      if (data) await get().fetchMarket();
    },
    unlistAsset: async (listingId) => {
      const data = await marketPost<{ ok: boolean }>('/api/market/unlist', { listingId });
      if (data) await get().fetchMarket();
    },
  };
});

// Every change to a real (not one-tap) building draft is written to this browser shortly after it happens.
useGame.subscribe((s, prev) => {
  if (s.edit === prev.edit || s.quick || !s.edit) return;
  const edit = s.edit, viewer = s.viewer?.userId;
  clearTimeout(draftTimer);
  draftTimer = setTimeout(() => {
    if (isDirty(edit)) writeDraft(viewer, edit);
    else forgetDraft(viewer, edit.base.id);
  }, 350);
});

export const myClaims = (island: IslandDTO | null, userId: string | null): Claim[] => (island?.claims ?? []).filter((c) => c.owner === userId);
