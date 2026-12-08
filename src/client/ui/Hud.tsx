import { ShopRegulars, ResidentProfile } from './ShopRegulars';
import { IslandSpotlight } from './IslandSpotlight';
import { HarborGolf, useHarborCourse } from './HarborGolf';
import { PostcardWalls } from './PostcardWalls';
import { postcardSite } from '../render/harborSites';
import { postcardStand } from '../render/postcardStand';
import { Postcards, ShopPostcard } from './Postcards';
import { PhotoFrameSheet } from './PhotoFrame';
import { isPhotoFrame } from '../../shared/world/postcards';
import { FishingShore } from './FishingShore';
import { Fishing } from './Fishing';
import { HarborEvents, type HarborGame } from './HarborEvents';
import type { FishingRecord, ShoreAngler } from '../../shared/world/fishing';
import type { Character } from '../render/kit/chibiKit';
import { IslandDesignOffer } from './IslandDesignOffer';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { CameraView } from '../render/camera/cameraRig';
import type { IslandDTO } from '../../shared/api/contracts';
import { getBuiltinAsset } from '../../shared/assets/catalog';
import { communityResidents } from '../../shared/assets/purpose';
import { amenityOf } from '../../shared/economy/amenity';
import { freightRoutes, FREIGHT, isHarbor } from '../../shared/economy/coast';
import { feedbackHint } from '../../shared/economy/feedback';
import { businessOwnerId, ownerAt } from '../../shared/world/land';
import { num, t } from '../i18n';
import { onIslandFrame } from '../frame';
import { assetDescription } from './assetDescription';
import type { MessageKey } from '../i18n/en';
import { gpuName } from '../render/quality';
import { canEditObject, hasDraft, useGame } from '../state/store';
import { Business } from './Business';
import { ShopRental } from './ShopRental';
import { BuildingSale } from './BuildingSale';
import { Editor } from './Editor';
import { Clock, PlaceLabels, SoundToggle } from './Ambient';
import { Chatter } from './Chatter';
import { Guide } from './Guide';
import { TipJars, LandLabels, MoneyPops } from './Overlays';
import { MailFlags, ObjectActions } from './ObjectActions';
import { objectReach } from './objectReach';
import { ReachRing } from './ReachRing';
import { Ledger, VisitEffects } from './Ledger';
import { IslandBoard } from './IslandBoard';
import { DayCard, TodayPill } from './Today';
import { collectable, growthOf, levelName } from './levels';
import { Welcome } from './Welcome';
import { StudioDelivery } from './StudioDelivery';
import { StudioChip, StudioWorkshop } from './StudioWorkshop';
import { ParcelSocial, VisitorNote } from './ParcelSocial';
import { Market } from './Market';
import { IconBook, IconMail, IconHammer, IconIsland, IconShop, IconX } from './icons';

/** Live performance readout, shown with ?debug=1. */
const DebugStats = () => {
  const [text, setText] = useState('');
  useEffect(() => {
    const id = window.setInterval(() => {
      const s = window.__engine?.getStats();
      if (!s) return;
      setText(
        `${s.fps} fps · ${s.frameMs} ms · ${s.quality} · x${s.pixelRatio} · ${Math.round(s.triangles / 1000)}k tris · ${s.drawCalls} calls · rebuild ${s.buildMs} ms (max ${s.maxBuildMs})\n${gpuName() || 'unknown GPU'}`
      );
    }, 500);
    return () => window.clearInterval(id);
  }, []);
  return (
    <pre className="debug" data-testid="debug-stats">
      {text}
    </pre>
  );
};

const DEBUG = new URLSearchParams(window.location.search).get('debug') === '1';

export const Hud = ({ island }: { island: IslandDTO }) => {
  const golf = useHarborCourse(island.id, island.grid.w);
  const site = useMemo(() => postcardSite(island), [island.grid, island.objects, island.claims]);
  const [activity, setActivity] = useState<{ post: string; kind: 'golf' | 'photo' } | null>(null);
  const openActivity = useCallback((kind: 'golf' | 'photo') => {
    useGame.getState().select(null);
    setResident(null);
    setActivity({ post: island.id, kind });
  }, [island.id]);
  const [localAngler,setLocalAngler]=useState<ShoreAngler|null>(null);
  const [fishing,setFishing] = useState<{post:string; pierId?:string; skipping?:boolean}|null>(null);
  const [islandRecord, setIslandRecord] = useState<FishingRecord | null>(null);
  const openHarborGame = useCallback((game: HarborGame) => {
    if (game === 'golf' || game === 'photo') return openActivity(game);
    useGame.getState().select(null);
    setResident(null);
    setFishing({ post: island.id, skipping: game === 'skip' });
  }, [island.id, openActivity]);
  const [bookShop, setBookShop] = useState<string | null>(null);
  const [resident, setResident] = useState<Character | null>(null);
  // Some places lit up: a champion's (the trophy), a top earner's, one owner's, or every copy of a design.
  const spotlight = useGame(s => s.spotlight);
  const crownOpen = spotlight !== null;
  useEffect(() => () => useGame.getState().closeSpotlight(), [island.id]);
  const openedStreet = useRef<string | null>(null);
  const stopFollowing = useCallback(() => setResident(null), []);
  // The view to come back to is taken once, when following begins, and kept until it ends, so a market or
  // guestbook opened on the way cannot make X "return" to the zoomed-in follow view.
  const followReturn = useRef<CameraView | null>(null);
  const followingAnyone = resident !== null;
  useLayoutEffect(() => {
    if (!followingAnyone) followReturn.current = null;
    else if (!followReturn.current) followReturn.current = window.__engine?.rig.captureView() ?? null;
  }, [followingAnyone]);
  const selectedId = useGame((s) => s.selected?.id);
  const selected = selectedId ? island.objects.find(o => o.id === selectedId) ?? null : null;
  const pierId = selected && isHarbor(selected) ? selected.id : undefined;
  const goFishing = () => {
    setResident(null);
    setFishing({post:island.id, pierId});
  };
  const cinematic = useGame((s) => s.cinematic);
  // A one-tap turn or resize runs through the editor's rules without showing the editor.
  const editing = useGame((s) => s.edit !== null && !s.quick);
  const infoOpen = useGame((s) => s.infoOpen);
  const tool = useGame((s) => s.edit?.tool ?? null);
  const wallet = useGame((s) => s.wallet);
  const showTutorial = useGame((s) => s.showTutorial);
  const dayCard = useGame((s) => s.dayCard);
  const gold = useGame((s) => s.gold);
  const marketOpen = useGame((s) => s.marketTab !== null);
  const mailboxOpen = useGame(s => s.mailboxOpen);
  const workshopOpen = useGame(s => s.workshopOpen);
  // Unsaved building work kept in this browser (after a reload) is announced on the Build button until it is resumed.
  const viewerId = useGame(s => s.viewer?.userId ?? null);
  const inBuild = useGame(s => !!s.edit && !s.quick);
  const [draftWaiting, setDraftWaiting] = useState(false);
  useEffect(() => { setDraftWaiting(!inBuild && hasDraft(viewerId, island.id)); }, [inBuild, viewerId, island.id]);
  const unread = useGame(s => s.mailUnread.length);
  const businessFor = useGame((s) => s.businessFor);
  const ledgerOpen = useGame((s) => s.ledgerOpen);
  const islandBoard = useGame((s) => s.board);
  const boardOpen = useGame((s) => s.boardOpen);
  const growth = islandBoard ? growthOf(islandBoard) : null;
  const ready = collectable(islandBoard);
  const income = useGame((s) => s.income);
  const landRules = useGame((s) => s.landRules);
  const daily = useGame((s) => s.daily);
  const giftVisible = !editing && !cinematic && !showTutorial && !boardOpen && !ledgerOpen && !marketOpen && !mailboxOpen && !businessFor;
  const following = resident !== null && !selected && giftVisible && !dayCard;
  const { x: standX, z: standZ, terrace } = site;
  useEffect(() => {
    const e = window.__engine;
    if (golf && e) return postcardStand(e, { x: standX, z: standZ, terrace });
  }, [golf, standX, standZ, terrace, island.grid.t]);
  useEffect(() => {
    const e = window.__engine;
    if (!e || !giftVisible || dayCard || bookShop || fishing?.post === island.id || activity?.post === island.id || following || infoOpen || crownOpen) return;
    e.onActivitySelect = kind => {
      if (kind === 'record') {
        useGame.getState().select(null);
        setResident(null);
        useGame.getState().showSpotlight({ kind: 'crown', game: 'fishing' });
      } else if (golf) openActivity(kind);
    };
    return () => { e.onActivitySelect = null; };
  }, [golf, giftVisible, dayCard, bookShop, fishing, activity, following, infoOpen, crownOpen, island.id, openActivity]);
  useEffect(() => {
    const engine = window.__engine;
    if (!engine || !giftVisible || dayCard || bookShop) return;
    engine.onResidentSelect = who => {
      openedStreet.current = island.id;
      useGame.getState().select(null);
      setResident(who);
    };
    return () => { engine.onResidentSelect = null; };
  }, [island.id, giftVisible, dayCard, bookShop]);
  useEffect(() => {
    if (import.meta.env.MODE !== 'harbor' || island.id !== 'locals-harbor' ||
        openedStreet.current === island.id || !giftVisible || dayCard || selectedId) return;
    const shop = island.objects.find(o => o.id === 'your-workshop');
    if (!shop) return;
    // The residents test island opens at the storefront with a living subject in frame.
    const off = onIslandFrame(() => {
      if (openedStreet.current === island.id) { off(); return; }
      if (window.__engine?.rig.isMoving()) return;
      const nearest = window.__engine?.residentNearStorefront(shop.x, shop.z);
      if (nearest == null) return;
      openedStreet.current = island.id;
      off();
      setResident({ id: nearest, seed: island.seed, role: 'resident' });
    });
    return off;
  }, [island.id, island.seed, island.objects, giftVisible, dayCard, selectedId]);
  useEffect(() => {
    if (!giftVisible || !daily) return;
    const timer = window.setTimeout(() => {
      if (useGame.getState().daily === daily) useGame.setState({ daily: null });
    }, 7000);
    return () => window.clearTimeout(timer);
  }, [giftVisible, daily]);
  const savedAt = useGame((s) => s.savedAt);
  const viewer = useGame((s) => s.viewer);
  const me = viewer?.userId ?? null;
  const allPlaces = useGame((s) => s.economy?.places);
  const shipping = useMemo(() => selected && getBuiltinAsset(selected.assetId)?.coastalUse === 'fishery'
    ? freightRoutes(island,selected)[0] : undefined, [selected,island.grid,island.objects]);
  const reach = useMemo(() => selected ? objectReach(selected, island.objects, allPlaces, island.grid) : null, [selected, island.objects, island.grid, allPlaces]);
  // The island at a glance, from the server's books.
  const population = useGame((s) => s.economy?.population ?? null);
  const stats = useMemo(
    () => (allPlaces && population !== null ? { residents: population, businesses: allPlaces.filter((p) => p.licensed).length, visits: allPlaces.reduce((n, p) => n + (p.placeVisitorsToday ?? p.visitorsToday), 0) } : null),
    [allPlaces, population]
  );
  const books = useGame(s => me ? s.economy?.ownerNet[me] : undefined);
  const event = useGame((s) => s.economy?.event ?? null);
  const tomorrow = useGame((s) => s.economy?.tomorrow ?? null);
  const [dayOpen, setDayOpen] = useState(false);
  const [reporting, setReporting] = useState(false);
  const [saleEditor, setSaleEditor] = useState(false);
  const [visitingBook, setVisitingBook] = useState(false);
  const bookDialog = useRef<HTMLDialogElement>(null);
  useEffect(() => { setVisitingBook(false); }, [selectedId]);
  useEffect(() => { setReporting(false); setSaleEditor(false); }, [selectedId]);
  useEffect(() => { if (!infoOpen) setSaleEditor(false); }, [infoOpen]);
  const place = useGame((s) => (s.selected ? s.economy?.places.find((p) => p.objectId === s.selected?.id) : undefined));
  const tickets = place?.offers.filter(offer => offer.mode === 'admission') ?? [];
  const { setCinematic, startEdit, openMarket, openLedger } = useGame.getState();
  useEffect(() => { setBookShop(null); if (selectedId) { setResident(null); useGame.getState().closeSpotlight(); } }, [selectedId, island.id]);
  const def = selected ? getBuiltinAsset(selected.assetId) : undefined;
  const description = def && assetDescription(def);
  const landOwner = selected && ownerAt(island.claims ?? [], selected.x, selected.z);
  const building = def?.category === 'building' || def?.category === 'landmark';
  const ownerId = selected && building
    ? businessOwnerId(selected, place?.operatorId, island.claims ?? [])
    : selected?.owner ?? landOwner?.owner ?? null;
  const ownerName = (selected?.owner === ownerId ? selected?.ownerName : null)
    ?? (place && place.operatorId === ownerId ? place.operatorName : null)
    ?? (landOwner && landOwner.owner === ownerId ? landOwner.ownerName : null);
  const ownerLabel = ownerId === undefined ? t('card.ownerUnknown')
    : ownerId === null ? t('card.village')
    : ownerId === me ? t('card.you') : ownerName ? `u/${ownerName}` : t('card.otherPlayer');
  const publicBuilding = !!selected && (building || !!landOwner) && (me === null || ownerId !== me);
  // A player's name on the card lights up all their places; a Studio design shows every copy on the island.
  const ownerSpot = typeof ownerId === 'string' && building ? () => useGame.getState().showSpotlight({
    kind: 'owner', userId: ownerId, name: ownerName ?? (ownerId === me ? viewer?.username : null) ?? (ownerLabel.startsWith('u/') ? ownerLabel.slice(2) : ownerLabel),
  }) : null;
  const copies = def?.creatorId ? island.objects.filter(o => o.assetId === def.id).length : 0;
  const ownBoard = building && (!landOwner || ownerId !== landOwner.owner);
  const board = ownBoard && selected ? { objectId: selected.id } : landOwner ? { claimId: landOwner.id } : null;
  const editingVisit = editing && publicBuilding && !!board && !!selected && !canEditObject(useGame.getState(), selected);
  const showBook = (visitingBook || editingVisit) && publicBuilding && !!board;
  // A neighbor's photo frame opens straight to its print; the owner opens theirs from the ring to choose one.
  const [framePanel, setFramePanel] = useState<string | null>(null);
  useEffect(() => { setFramePanel(null); }, [selectedId, island.id]);
  const frameMine = !!me && ownerId === me;
  const frameShown = selected && isPhotoFrame(selected.assetId) && !editing && !cinematic
    && (!frameMine || framePanel === selected.id) ? selected.id : null;
  useEffect(() => {
    if (showBook && !bookDialog.current?.open) bookDialog.current?.showModal();
  }, [showBook, selectedId]);

  const use = def ? amenityOf(def) : 'none';

  // Everything the market needs is made ready while the island is idle, one small job per idle moment, so its
  // first opening has nothing left to build: the model painter, the shelf's contents,
  // and the geometry of the first goods on it.
  const signedIn = !!wallet;
  useEffect(() => {
    if (!signedIn) return;
    const idle = (run: () => void): number => window.requestIdleCallback ? window.requestIdleCallback(run, { timeout: 4000 }) : window.setTimeout(run, 600);
    let live = true;
    const jobs: (() => unknown)[] = [
      () => import('../render/objects/marketShelfModels').catch(() => undefined),
      () => useGame.getState().prefetchMarket(),
      async () => {
        const { getKitModel } = await import('../render/objects/objectRenderer');
        const game = useGame.getState();
        const first = [...game.listings.map(l => l.asset.id), ...game.customAssets.filter(a => game.owned.includes(a.id)).map(a => a.id).reverse(),
          'builtin:cafe', 'builtin:lighthouse', 'builtin:well'].slice(0, 6);
        for (const id of first) jobs.push(() => getKitModel(id));
      },
    ];
    const next = (): void => {
      const job = jobs.shift();
      if (!live || !job) return;
      void Promise.resolve().then(job).catch(() => undefined).then(() => { if (live) idle(next); });
    };
    const start = window.setTimeout(() => idle(next), 1500);
    return () => { live = false; window.clearTimeout(start); };
  }, [signedIn]);

  // The controls are drawn for a wide screen. On a small or square one they shrink together, so the name tag,
  // the purse and the buttons around a selected building keep clear of each other. Phones keep fingers in mind.
  useEffect(() => {
    const fit = (): void => {
      const roomy = Math.min(1, window.innerWidth / 880, window.innerHeight / 700);
      const ui = Math.max(window.innerWidth <= 480 ? 0.88 : 0.8, roomy);
      document.documentElement.style.setProperty('--ui', ui.toFixed(3));
    };
    fit();
    window.addEventListener('resize', fit);
    return () => window.removeEventListener('resize', fit);
  }, []);

  // Escape closes the sheet on top (mail, market, ledger, requests, a shop's books); with none open it lets go of
  // the tapped object, as a tap on open ground does. Dialogs above a sheet take the key themselves.
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.key !== 'Escape' || document.querySelector('dialog[open]')) return;
      const s = useGame.getState();
      if (s.workshopOpen) return;
      if (s.mailboxOpen) s.closeMailbox();
      else if (s.marketTab !== null) s.closeMarket();
      else if (s.businessFor) s.closeBusiness();
      else if (s.ledgerOpen) s.closeLedger();
      else if (s.boardOpen) s.closeBoard();
      else if (!bookDialog.current?.open && s.selected && !s.edit) s.select(null);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const angler = me ? viewer?.username ?? 'Angler' : null;
  const shore=<><FishingShore key={island.id} island={island} localAngler={localAngler} onRecord={setIslandRecord}/><PostcardWalls key={'prints-'+island.id} island={island}/></>;
  if(activity?.post===island.id && !editing && activity.kind==='golf' && golf)
    return <>{shore}<HarborGolf course={golf} player={!!me} close={()=>setActivity(null)}/></>;
  if(activity?.post===island.id && !editing && activity.kind==='photo')
    return <>{shore}<Postcards island={island} site={site} user={me} close={()=>setActivity(null)}/></>;
  if (fishing?.post === island.id && !editing) {
    return <>{shore}<Fishing skipping={fishing.skipping} onPlaying={setLocalAngler} island={island} pierId={fishing.pierId} player={angler} onClose={()=>setFishing(null)}/></>;
  }
  return (
    <>{shore}<div className={`hud${cinematic ? ' hud--cinematic' : ''}${editing ? ' hud--editing' : ''}${selected ? ' hud--selected' : ''}${following ? ' hud--resident' : ''}${crownOpen ? ' hud--crown' : ''}`}>
      {following && <ResidentProfile key={island.id} who={resident} onClose={stopFollowing} returnView={followReturn} />}
      {spotlight && !editing && <IslandSpotlight key={spotlight.kind} island={island} request={spotlight} />}
      {selected && bookShop === selected.id && place && !editing && !cinematic && <ShopRegulars key={selected.id} island={island} place={place}
        onClose={() => setBookShop(null)} onLocate={regular => { setBookShop(null); useGame.getState().select(null); setResident({ id: regular.id, seed: island.seed, role: 'resident' }); }} />}
      {/* The tag and what stands under it share a column: whatever height the tag has, the guide starts below it. */}
      <div className="hud-left">
      <header className="tag" data-testid="island-tag">
        <span className="tag__hole" aria-hidden />
        <span className="tag__kicker" data-testid="tag-level">{islandBoard ? levelName(islandBoard.level) : t('hud.island')}</span>
        <h1 className="tag__name">{island.name}</h1>
        {/* How far the island is from its next level, and today's three requests: one tap opens the board. */}
        {islandBoard && growth && (
          <div className="tag__growth" data-testid="tag-growth">
            <span className="tag__bar"><i style={{ width: `${Math.round(growth.share * 100)}%` }} /></span>
            <span>{growth.next === null ? num(islandBoard.population) : `${num(islandBoard.population)}/${num(growth.goal)}`}</span>
            {islandBoard.requests.length > 0 && (
              <span className="tag__pips" aria-hidden>
                {islandBoard.requests.map((r) => <i key={r.id} className={r.claimed ? 'is-done' : r.progress >= r.target ? 'is-ready' : ''} />)}
              </span>
            )}
            {ready > 0 && <span className="tag__ready" data-testid="tag-ready">+{ready}</span>}
          </div>
        )}
        {islandBoard && !editing && (
          <button className="tag__open" onClick={useGame.getState().openBoard} aria-label={t('board.open')} title={t('board.open')} data-testid="board-open" />
        )}
      </header>
      {/* The welcome tour already says what to do first: the guide card waits until it is closed. */}
      {wallet && landRules && !editing && !cinematic && !selected && !showTutorial && <Guide island={island} />}
      {wallet && !editing && !cinematic && !selected && <TodayPill />}
      </div>

      <div className="moods" data-testid="moods">
        <Clock />
        <SoundToggle />
      </div>

      {DEBUG && <DebugStats />}
      {wallet && !editing && (
        <button className="purse" onClick={() => openMarket('browse')} title={t('tool.market')} data-testid="purse">
          <span data-testid="purse-coins">
            <i className="coin" aria-hidden />
            {num(wallet.balance)}
          </span>
          <span data-testid="purse-gold">
            <i className="gold" aria-hidden />
            {num(gold?.balance ?? 0)}
          </span>
        </button>
      )}
      {/* Name tags on land belong to the Land tab; while building they would sit on top of the work. */}
      {editing && landRules && <LandLabels island={island} quiet={selected !== null || tool !== 'claim'} />}
      {!following && !editing && !cinematic && !marketOpen && <PlaceLabels island={island} reached={reach?.recipients} />}
      {!following && !editing && <Chatter island={island} />}
      <VisitEffects following={following ? resident : null} />
      {!following && !editing && !cinematic && !marketOpen && <TipJars island={island} />}
      {savedAt && !editing && (
        <p className="saved" key={savedAt} role="status" data-testid="saved">
          {t('edit.saved')}
        </p>
      )}
      {daily && giftVisible && !dayCard && (
        <p className="daily" data-testid="daily-gift">
          <strong>{t('daily.title')}</strong>
          <span>
            <i className="coin" aria-hidden />+{num(daily.amount)}
          </span>
          <em>{t('daily.streak', { n: daily.streak })}</em>
        </p>
      )}
      <MoneyPops />
      {stats && !editing && !selected && !following && (
        <button className="stats" onClick={() => setDayOpen(open => !open)} aria-expanded={dayOpen} title={event ? t(`event.${event}.b` as MessageKey) : undefined} data-testid="island-stats">
          <span data-testid="stats-residents">
            <svg viewBox="0 0 20 20" aria-hidden>
              <circle cx="10" cy="6" r="3.4" />
              <path d="M3.5 17.5c.6-4 3.2-6 6.5-6s5.900 2 6.500 6z" />
            </svg>
            <b>{stats.residents}</b>
            <em>{t('stats.residents')}</em>
          </span>
          <span data-testid="stats-businesses">
            <svg viewBox="0 0 20 20" aria-hidden>
              <path d="M2.500 8 4 3h12l1.500 5a2.500 2.500 0 0 1-5 0 2.500 2.500 0 0 1-5 0 2.500 2.500 0 0 1-5 0z" />
              <path d="M4 11.500h12V17H4z" />
            </svg>
            <b>{stats.businesses}</b>
            <em>{t('stats.businesses')}</em>
          </span>
          <span data-testid="stats-visits">
            <svg viewBox="0 0 20 20" aria-hidden>
              <path d="M10 2.500 12.300 7.400l5.200.700-3.800 3.700.900 5.200L10 14.500 5.400 17l.900-5.200L2.500 8.100l5.200-.700z" />
            </svg>
            <b>{stats.visits}</b>
            <em>{t('stats.visits')}</em>
          </span>
          {event && event !== 'calm' && (
            <span className="stats__event" title={t(`event.${event}.b` as MessageKey)} data-testid="stats-event">
              <svg viewBox="0 0 20 20" aria-hidden>
                <path d="M4 3h12v3H4zM5 7.500h10V17H5zM7.500 10h2v2h-2zM10.500 10h2v2h-2z" />
              </svg>
              <b>{t(`event.${event}` as MessageKey)}</b>
            </span>
          )}
        </button>
      )}
      {/* The strip is a readout, not a second way into the ledger: a tap says what today's island day changes. */}
      {stats && event && tomorrow && dayOpen && !editing && !selected && !cinematic && (
        <p className="stats-day" role="status" data-testid="stats-day">
          <b>{t(`event.${event}` as MessageKey)}</b>
          {t(`event.${event}.b` as MessageKey)}
          <em>{t('ledger.dayNext', { name: t(`event.${tomorrow}` as MessageKey) })}</em>
        </p>
      )}
      {books && !editing && (
        <button className="books" onClick={openLedger} title={t('tool.ledger')} data-testid="books">
          <span className="books__in" data-testid="books-in">
            <span className="ico ico--up" aria-hidden />+{num(books.revenue)}
            <em className="sr">{t('books.in')}</em>
          </span>
          <span className="books__out" data-testid="books-out">
            <span className="ico ico--down" aria-hidden />−{num(books.costs)}
            <em className="sr">{t('books.out')}</em>
          </span>
        </button>
      )}
      {income && !editing && (
        <p className="income" key={income.at} data-testid="income">
          <i className="coin" aria-hidden />+{num(income.amount)} {t('hud.income')}
        </p>
      )}
      {ledgerOpen && <Ledger />}
      {boardOpen && !editing && <IslandBoard />}
      {!editing && !cinematic && !boardOpen && !ledgerOpen && !marketOpen && !showTutorial && <DayCard />}
      <StudioDelivery />
      <StudioChip />
      {workshopOpen && <StudioWorkshop />}
      {showTutorial && <Welcome />}
      {marketOpen && <Market />}
      {mailboxOpen && (
        <div className="mk-veil" onClick={useGame.getState().closeMailbox}>
          <section className="mk island-mailbox" role="dialog" aria-label={t('act.mail')} data-testid="mailbox" onClick={e => e.stopPropagation()}>
            <header className="mk-head">
              <h2><IconMail /> {t('act.mail')}</h2>
              <button className="card__close" aria-label={t('card.close')} onClick={useGame.getState().closeMailbox}><IconX /></button>
            </header>
            <div className="mk-body"><ParcelSocial island={island} viewerId={me} claim={null} onRead={id =>
              useGame.setState(s => ({ mailUnread: s.mailUnread.filter(thread => thread.id !== id) }))} /></div>
          </section>
        </div>
      )}
      {businessFor && <Business key={`business-${businessFor}`} objectId={businessFor} />}
      {editing && <Editor island={island} />}

      {!following && !editing && !cinematic && <MailFlags island={island} />}
      {selected && reach && !editing && !cinematic && <ReachRing key={`reach-${selected.id}`} object={selected} reach={reach} />}
      {selected && !editing && !publicBuilding && <ObjectActions island={island} object={selected} reach={reach} onFish={pierId ? goFishing : undefined} onPhoto={frameMine && isPhotoFrame(selected.assetId) ? () => setFramePanel(selected.id) : undefined} onRegulars={() => setBookShop(selected.id)} onBuildingSale={() => {
        if (!infoOpen) useGame.getState().toggleInfo();
        setSaleEditor(true);
      }} />}
      {def && selected && !editing && (infoOpen || publicBuilding) && (
        <aside hidden={visitingBook} className={`card${publicBuilding ? ' building-summary' : ''}${publicBuilding && reach && !building ? ' reach-summary' : ''}`} data-testid={publicBuilding ? 'building-summary' : 'object-card'}>
          <button className="card__close" aria-label={t('card.close')} onClick={() => publicBuilding ? useGame.getState().select(null) : useGame.getState().toggleInfo()}>
            <IconX />
          </button>
          <p className="card__kicker">{def.community ? t(`community.name.${def.community}` as MessageKey) : t(`category.${def.category}`)}</p>
          <h2 className="card__title">{def.name}</h2>
          {building && !def.community && <ShopPostcard key={'photo-'+selected.id} shop={selected.id} town={island.name} mine={!!me && ownerId===me}/>}
          {publicBuilding && pierId && <button className="regular-open" data-testid="pier-fish" onClick={goFishing}>Go fishing</button>}
          {def.coastalUse === 'fishery' && <p className="card__use" data-testid="farm-shipping">{shipping
            ? t('coast.shipping',{ name:shipping.name, fee:shipping.operator === selected.owner ? 0 : FREIGHT.portPercent })
            : t('coast.noPier')}</p>}
          {def.creatorId && !def.hidden && <IslandDesignOffer key={`design-${selected.id}`} assetId={def.id} />}
          {def.creatorId && !def.hidden && copies > 1 && <button className="regular-open" data-testid="design-spotlight"
            onClick={() => useGame.getState().showSpotlight({ kind: 'design', assetId: def.id })}>{t('spot.design.show', { n: copies })}</button>}
          {(place?.licensed || place?.coastalBusiness === 'pier') && <button className="regular-open" data-testid="shop-regulars" onClick={() => setBookShop(selected.id)}>{t('regular.title')}</button>}
          {publicBuilding ? <>
            <p className="building-summary__owner">{island.rental?.objectId === selected.id ? t('lease.operator') : t('card.owner')} {ownerSpot
              ? <button type="button" className="owner-link" onClick={ownerSpot} title={t('spot.owner.show')} data-testid="owner-spotlight"><strong data-testid="card-owner">{ownerLabel}</strong></button>
              : <strong data-testid="card-owner">{ownerLabel}</strong>}</p>
            {tickets.length > 0 && <dl className="building-summary__tickets" data-testid="visitor-tickets">
              {tickets.map(ticket => <div key={ticket.id}>
                <dt>{tickets.length === 1 ? t('biz.offer.admission') : ticket.name}</dt>
                <dd>{ticket.price === 0 ? t('biz.freeAdmission') : <><i className="coin coin--text" role="img" aria-label={t('coins.label')} />{num(ticket.price)}</>}</dd>
              </div>)}
            </dl>}
            {reach && <p className="card__use" data-testid="reach-label">{reach.title}{reach.summary && ` · ${reach.summary}`}</p>}
            {board && me && <VisitorNote key={selected.id} target={board} place={def.name} owner={ownerLabel} />}
            {board && <button className="building-summary__book" data-testid={ownBoard ? 'shop-district-open' : 'district-open'} onClick={() => setVisitingBook(true)}>
              <IconBook />{t('social.readBook')}
            </button>}
            {(building || place?.coastalBusiness) && <dl className="building-summary__earnings">
              <div><dt>{t('sale.revenueToday')}</dt><dd data-testid="building-revenue"><i className="coin coin--text" aria-label={t('coins.label')} />{place ? num(place.revenueToday) : '—'}</dd></div>
              <div><dt>{t('sale.profitToday')}</dt><dd data-testid="building-profit"><i className="coin coin--text" aria-label={t('coins.label')} />{place ? num(place.netToday) : '—'}</dd></div>
            </dl>}
          </> : null}
          {island.rental?.objectId === selected.id ? <ShopRental island={island} /> : building && typeof ownerId === 'string' && <BuildingSale key={selected.id} object={selected} ownerId={ownerId} editing={saleEditor} setEditing={setSaleEditor} />}
          {!publicBuilding && <>
          {description && <p className="card__description">{description}</p>}
          {place?.label && (
            <p className="card__label" data-testid="card-label">
              {place.label}
            </p>
          )}
          <dl className="card__facts" data-testid="card-facts">
            <div>
              <dt className="ico-label ico--person" title={t(place?.licensed ? 'card.runBy' : 'card.owner')}>{t(place?.licensed ? 'card.runBy' : 'card.owner')}</dt>
              <dd>{ownerSpot
                ? <button type="button" className="owner-link" onClick={ownerSpot} title={t('spot.owner.show')} data-testid="owner-spotlight"><span data-testid="card-owner">{ownerLabel}</span></button>
                : <span data-testid="card-owner">{ownerLabel}</span>}</dd>
            </div>
            {place?.coastalBusiness === 'fishery' ? <div><dt>{t('coast.fishSold')}</dt><dd>{num(place.salesToday)}</dd></div> : place && (
              <div>
                <dt className="ico-label ico--star" title={t('card.visitorsLabel')}>{t('card.visitorsLabel')}</dt>
                <dd data-testid="card-visitors">{place.visitorsToday}</dd>
              </div>
            )}
            {(place?.licensed || place?.coastalBusiness) && (
              <div className="card__flow" data-testid="card-books">
                <dt className="ico-label ico--shop" title={t('card.today')}>{t('card.today')}</dt>
                <dd>
                  <b title={t('books.in')}>
                    <span className="ico ico--up" aria-hidden /><i className="coin coin--text" aria-hidden />+{num(place.revenueToday)}
                  </b>
                  <span className="sr"> {t('books.in')} · </span>
                  <i className="card__out" title={t('books.out')}>
                    <span className="ico ico--down" aria-hidden /><i className="coin coin--text" aria-hidden />−{num(place.revenueToday - place.netToday)}
                  </i>
                  <span className="sr"> {t('books.out')}</span>
                </dd>
              </div>
            )}
          </dl>
          {place?.licensed && <details className="card-district">
            <summary>{t('design.shopSales')}</summary>
            {place.recentSales?.length ? <ul className="shop-receipts">{place.recentSales.map(v => <li key={v.seq}>
              <time>{new Date(v.at).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })}</time>
              <span>{v.name}</span><b>{num(v.price)} <i className="coin coin--text" aria-label={t('coins.label')} /></b>
            </li>)}</ul> : <p>{t('design.noRecentSales')}</p>}
          </details>}
          {place && place.fame > 0 && <p className="card__boost is-on" data-testid="card-fame">{t('card.fame', { n: place.fame })}</p>}
          {place && place.licensed && (
            <p className={`card__boost${place.boost >= 5 ? ' is-on' : ''}`} data-testid="card-boost">
              {place.boost >= 5 ? t('card.boost', { n: place.boost, names: place.boostFrom.join(', ') }) : t('card.noBoost')}
            </p>
          )}
          {place && place.offers.length > 0 && (
            <details className="card-district">
              <summary>{t('card.district')}</summary>
              <dl className="card__facts">
                <div><dt>{t('card.scenery')}</dt><dd>{place.scenery}/100</dd></div>
                <div><dt>{t('card.reachable')}</dt><dd>{place.reachableHomes}%</dd></div>
                <div><dt>{t('card.districtVisits')}</dt><dd>{num(place.districtVisits)}</dd></div>
                <div><dt>{t('card.competition')}</dt><dd>{place.localCompetition}%</dd></div>
                <div><dt>{t('card.reputation')}</dt><dd>{place.wordOfMouth > 0 ? '+' : ''}{place.wordOfMouth}%</dd></div>
              </dl>
              {place.customerFeedback.length > 0 && <ul className="district-feedback">
                {place.customerFeedback.map(f => <li key={f.reason}>{feedbackHint(f.reason)} <b>×{num(f.count)}</b></li>)}
              </ul>}
            </details>
          )}
          {place && place.offers.length > 0 && (
            <div className="card__menu" data-testid="card-offers">
              <h3>
                {t('card.sells')}
                {place.capacity > 0 && <span>{t('biz.rowSeats', { n: place.capacity })}</span>}
              </h3>
              <ul>
                {place.offers.slice(0, 6).map((o) => (
                  <li key={o.id}>
                    <span>{o.name}</span>
                    <b>
                      {o.price === 0 ? (
                        t('biz.freeEntry')
                      ) : (
                        <>
                          <i className="coin coin--text" aria-hidden />
                          {o.price}
                        </>
                      )}
                    </b>
                  </li>
                ))}
              </ul>
            </div>
          )}
          {def.community && (
            <p className="card__use card__use--community" data-testid="card-community">
              {t(`community.${def.community}` as MessageKey, { n: place?.residents ?? communityResidents(def) })}
            </p>
          )}
          {place && place.offers.length === 0 && def.category === 'building' && !def.community && <p className="card__none">{t('card.nothing')}</p>}
          {place && place.offers.length === 0 && def.category === 'landmark' && (
            <p className="card__use" data-testid="card-landmark">{t('card.landmarkDraw', { n: place.attraction })}</p>
          )}
          {use !== 'none' && (
            <p className="card__use" data-testid="card-use">
              {t(`use.${use}` as MessageKey)}
            </p>
          )}
          </>}
          {def.hidden && <p className="card__none" data-testid="card-hidden">{t(def.creatorId === me ? 'card.hiddenMine' : 'card.hidden')}</p>}
          {def.creatorId && def.creatorId !== me && !def.hidden && me !== null && (
            <div className="card__report" data-testid="card-report">
              {!reporting ? (
                <button onClick={() => setReporting(true)} data-testid="report-open">
                  {t('report.open')}
                </button>
              ) : (
                <>
                  <p>{t('report.pick')}</p>
                  <div>
                    {(['offensive', 'sexual', 'hate', 'spam', 'other'] as const).map((reason) => (
                      <button
                        key={reason}
                        onClick={() => {
                          void useGame
                            .getState()
                            .reportAsset(def.id, reason)
                            .then((ok) => {
                              // Reload: every copy of the design on screen is rebuilt as the covered stand-in.
                              if (ok) window.location.reload();
                              else setReporting(false);
                            });
                        }}
                        data-testid={`report-${reason}`}
                      >
                        {t(`report.${reason}`)}
                      </button>
                    ))}
                    <button className="is-quiet" onClick={() => setReporting(false)}>
                      {t('report.cancel')}
                    </button>
                  </div>
                </>
              )}
            </div>
          )}
        </aside>
      )}
      {frameShown && <PhotoFrameSheet key={frameShown} objectId={frameShown} mine={frameMine}
        close={() => frameMine ? setFramePanel(null) : useGame.getState().select(null)} takePhoto={() => openActivity('photo')} />}
      {showBook && selected && board && <dialog ref={bookDialog} className="visitor-guestbook" aria-label={t('act.guestbook')}
        onClose={() => { setVisitingBook(false); if (editingVisit) useGame.getState().select(null); }} onClick={e => { if (e.target === e.currentTarget) bookDialog.current?.close(); }}>
        <div className="visitor-guestbook__page">
          <header><strong>{def?.name}</strong><button autoFocus aria-label={t('card.close')} onClick={() => bookDialog.current?.close()}><IconX /></button></header>
          <ParcelSocial island={island} viewerId={me} claim={landOwner || null} objectId={ownBoard ? selected.id : undefined} placeName={def?.name} />
        </div>
      </dialog>}

      {giftVisible && !dayCard && !selected && !following && (
        <HarborEvents island={island} player={!!me} angler={angler} champion={islandRecord} golf={!!golf} open={openHarborGame} />
      )}
      {!editing && (
      <nav className="dock" aria-label={t('dock.label')}>
        {wallet && (
          <button className={'dock__btn dock__btn--primary' + (draftWaiting ? ' dock__btn--draft' : '')} onClick={startEdit} data-testid="tool-build"
            data-draft={draftWaiting ? 'waiting' : undefined} title={draftWaiting ? t('dock.draftWaiting') : undefined}>
            <IconHammer />
            <span>{t(draftWaiting ? 'dock.continueBuild' : 'tool.build')}</span>
            {draftWaiting && <i className="dock__draft" aria-label={t('dock.draftWaiting')} />}
          </button>
        )}
        {wallet && (
          <button className="dock__btn" onClick={() => openMarket('browse')} data-testid="tool-market">
            <IconShop />
            <span>{t('tool.market')}</span>
          </button>
        )}
        {me && <button className="dock__btn dock-mail" onClick={useGame.getState().openMailbox} aria-label={t('act.mail')} data-testid="tool-mail">
          <IconMail /><span>{t('act.mail')}</span>
          {unread > 0 && <b aria-label={t('social.unreadCount', { n: unread })}>{num(unread)}</b>}
        </button>}
        <button className="dock__btn" onClick={() => { setResident(null); window.__engine?.overview(); }} data-testid="tool-overview">
          <IconIsland />
          <span>{t('tool.overview')}</span>
        </button>
        <button className="dock__btn" onClick={openLedger} data-testid="tool-ledger">
          <IconBook />
          <span>{t('tool.ledger')}</span>
        </button>
      </nav>
      )}

      {cinematic && (
        <button className="cinema-exit" onClick={() => setCinematic(false)} data-testid="cinematic-exit" aria-label={t('card.close')}>
          <IconX />
        </button>
      )}
    </div></>
  );
};
