import { useEffect, useMemo, useRef } from 'react';
import type { IslandDTO } from '../../shared/api/contracts';
import { getBuiltinAsset } from '../../shared/assets/catalog';
import { MAX_LOT, brushTiles, canPlace, canUseLot, footprintOf, snapOrigin, type Rect } from '../../shared/world/editor';
import { MAX_CLAIM_SIDE, canClaim, ownerAt, ownsRect } from '../../shared/world/land';
import { decodeGrid } from '../../shared/world/terrain';
import { Engine } from '../render/Engine';
import { detectQuality } from '../render/quality';
import { canEditObject, useGame } from '../state/store';
import { takeVisit } from '../platform/platform';
import { islandHour } from '../time';
import { useCoastalFerries } from './useCoastalFerries';

declare global {
  interface Window {
    /** Exposed for end-to-end tests and debugging. */
    __engine?: Engine;
    __game?: typeof useGame;
  }
}

type Props = { island: IslandDTO; interactive: boolean; onReady?: () => void; onGraphicsError?: () => void; onFlyover?: () => void };

/** Owns the WebGL canvas, keeps the engine in sync with UI state and routes editor input. */
export const IslandCanvas = ({ island, interactive, onReady, onGraphicsError, onFlyover }: Props) => {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const engineRef = useRef<Engine | null>(null);
  /** Last pointer position over the ground, in tile space. */
  const hoverRef = useRef<{ x: number; z: number } | null>(null);
  /** Lot rectangle being dragged out right now (not yet confirmed). */
  const dragLotRef = useRef<Rect | null>(null);
  const mood = useGame((s) => s.mood);
  const grid = useGame((s) => s.grid);
  const cinematic = useGame((s) => s.cinematic);
  const edit = useGame((s) => s.edit);
  // A one-tap turn or resize uses the editor's rules, but the island stays in its normal view.
  const quick = useGame((s) => s.quick);
  const editing = edit !== null && !quick;
  const tool = edit?.tool;
  const stroking = edit?.stroking ?? false;
  /** True when the last rebuild skipped vegetation and a full one is still owed. */
  const owedRef = useRef(false);

  const saved = useMemo(() => ({ seed: island.seed, grid: decodeGrid(island.grid), objects: island.objects }), [island]);
  const scene = useMemo(
    () => (edit ? { seed: island.seed, grid: edit.state.grid, objects: edit.state.objects } : saved),
    [edit?.state, saved, island.seed] // eslint-disable-line react-hooks/exhaustive-deps
  );

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const params = new URLSearchParams(window.location.search);
    let engine: Engine;
    try {
      engine = new Engine(
        canvas,
        {
          quality: interactive ? detectQuality() : 'low',
          interactive,
          adaptiveResolution: params.get('adaptive') !== '0',
          initialMood: useGame.getState().mood,
        },
        island.grid.w
      );
    } catch (error) {
      if (!onGraphicsError) throw error;
      onGraphicsError();
      return;
    }
    const lost = (event: Event) => {
      event.preventDefault();
      onGraphicsError?.();
    };
    canvas.addEventListener('webglcontextlost', lost);
    engine.onSelect = (object, ground) => {
      const game = useGame.getState();
      // A tap on a thing selects that thing: its buttons appear around it. Only a tap on bare, owned ground opens that plot's page.
      const claim = !object && ground ? ownerAt(game.island?.claims ?? [], ground.x, ground.z) : null;
      if (claim && !game.cinematic) game.openDistrict({ claimId: claim.id });
      else game.select(object);
    };
    engineRef.current = engine;
    window.__engine = engine;
    window.__game = useGame;
    engine.start();
    const arrivalFrame = requestAnimationFrame(() => onReady?.());
    return () => {
      cancelAnimationFrame(arrivalFrame);
      canvas.removeEventListener('webglcontextlost', lost);
      engine.dispose();
      engineRef.current = null;
      delete window.__engine;
    };
  }, [interactive, island.grid.w, onReady, onGraphicsError]);

  useCoastalFerries(engineRef, island, interactive);

  // Rebuild the scene at most once per frame, however fast edits arrive.
  useEffect(() => {
    const engine = engineRef.current;
    if (!engine) return;
    if (engine.frames === 0) {
      engine.setIsland(scene);
      owedRef.current = false;
      return;
    }
    const raf = requestAnimationFrame(() => {
      engineRef.current?.setIsland(scene, stroking);
      owedRef.current = stroking;
    });
    return () => cancelAnimationFrame(raf);
  }, [scene, stroking]);

  useEffect(() => {
    if (onFlyover) return engineRef.current?.startFlyover(onFlyover);
  }, [onFlyover, island.grid.w]);

  const arrival = useRef<{ island: string; target: string | null } | null>(null);
  useEffect(() => {
    if (!interactive) return;
    if (arrival.current?.island !== island.id) arrival.current = { island: island.id, target: takeVisit(island.id) };
    const target = island.objects.find(o => o.id === arrival.current?.target);
    // The feed's headline only brings the camera to the place. Nothing on the island is ever selected
    // until the player taps it.
    if (target && engineRef.current) engineRef.current.focusObject(target.id);
  }, [interactive, island.id]);

  // The light follows the island's clock, unless the visitor holds it at one mood.
  const autoTime = useGame((s) => s.autoTime);
  useEffect(() => {
    const engine = engineRef.current;
    if (!engine) return;
    if (!autoTime) {
      engine.setMood(mood);
      return;
    }
    const tick = (): void => engineRef.current?.setTimeOfDay(islandHour(Date.now()));
    tick();
    const id = window.setInterval(tick, 1000);
    return () => window.clearInterval(id);
  }, [mood, autoTime]);

  useEffect(() => {
    engineRef.current?.setGridVisible(grid || editing);
  }, [grid, editing]);

  useEffect(() => {
    if (interactive) engineRef.current?.setCinematic(cinematic);
  }, [cinematic, interactive]);

  useEffect(() => {
    const engine = engineRef.current;
    if (!engine) return;
    engine.setInputMode(!editing ? 'view' : tool === 'hand' ? 'edit-hand' : 'edit-draw');
    if (!editing || tool === 'hand') {
      engine.setGhost(null);
      engine.setCursorTiles(null);
    }
  }, [editing, tool]);

  /** Redraws the brush cursor or placement ghost for the current hover point. */
  const refreshPreview = (): void => {
    const engine = engineRef.current;
    const session = useGame.getState().edit;
    const hover = hoverRef.current;
    if (!engine) return;
    if (!session || session.tool === 'hand' || (session.tool === 'lot' && useGame.getState().studioResult) || (!hover && session.tool !== 'lot')) {
      engine.setGhost(null);
      engine.setCursorTiles(null);
      return;
    }
    // Land rules: is this rectangle on the player's own land? / may it be bought?
    const g = useGame.getState();
    const claims = g.island?.claims ?? [];
    const me = g.viewer?.userId ?? '';
    const owns = (r: Rect): boolean => !g.landRules || ownsRect(claims, me, r);
    if (session.tool === 'lot' || session.tool === 'claim') {
      engine.setGhost(null);
      const marked = session.tool === 'claim' ? session.claim : session.lot;
      const rect = dragLotRef.current ?? marked ?? (session.tool === 'lot' ? g.lotWant : null) ?? (hover ? { x0: Math.floor(hover.x), y0: Math.floor(hover.z), w: 1, d: 1 } : null);
      // The light follows what is under the pointer while choosing (when buying land);
      // while picking a lot the player's own land stays lit instead.
      engine.hoverOnly = !dragLotRef.current && !marked;
      engine.setLotFx(rect, false, true);
      if (!rect) {
        engine.setCursorTiles(null);
        return;
      }
      const tiles: [number, number][] = [];
      for (let y = rect.y0; y < rect.y0 + rect.d; y++) for (let x = rect.x0; x < rect.x0 + rect.w; x++) tiles.push([x, y]);
      const ok = session.tool === 'claim' ? !!g.island && canClaim(g.island.grid.w, g.island.objects, claims, rect, me, g.island.grid.fishingCourt).ok : canUseLot(session.state, rect) && owns(rect);
      engine.setCursorTiles(tiles, ok);
      return;
    }
    if (!hover) return;
    if (session.tool === 'terrain') {
      engine.setGhost(null);
      const brush = brushTiles(Math.floor(hover.x), Math.floor(hover.z), session.brush);
      engine.setCursorTiles(brush, brush.some(([x, y]) => owns({ x0: x, y0: y, w: 1, d: 1 })));
      return;
    }
    const def = session.assetId ? getBuiltinAsset(session.assetId) : undefined;
    if (!def || !session.assetId || !hover) return;
    const [w, d] = footprintOf(def, session.turns);
    const [x0, y0] = snapOrigin(hover.x, hover.z, w, d);
    const rect = { x0, y0, w, d };
    const check = canPlace(session.state, def, rect, session.movingId ?? undefined);
    const valid = check.ok && owns(rect);
    // A red ghost always says why, in one line under the editor bar.
    const why = valid ? null : !owns(rect) ? 'not_yours' : check.ok ? null : check.reason ?? 'occupied';
    if (useGame.getState().placeWhy !== why) useGame.setState({ placeWhy: why });
    const moving = session.movingId ? session.state.objects.find((o) => o.id === session.movingId) : undefined;
    engine.setGhost({ assetId: session.assetId, x: x0 + w / 2, z: y0 + d / 2, rot: (session.turns * Math.PI) / 2, scale: moving?.scale ?? 1, valid });
    const tiles: [number, number][] = [];
    for (let y = y0; y < y0 + d; y++) for (let x = x0; x < x0 + w; x++) tiles.push([x, y]);
    engine.setCursorTiles(tiles, valid);
  };

  // Keep the preview right when the tool, rotation or the map changes without a pointer move.
  useEffect(refreshPreview, [edit?.tool, edit?.assetId, edit?.turns, edit?.brush, edit?.state, edit?.movingId, edit?.lot, edit?.claim]);

  // Show whose land is whose while building.
  const claims = island.claims;
  const viewerId = useGame((s) => s.viewer?.userId ?? null);
  // Outside build mode, tapping something shows the plot it stands on.
  const picked = useGame((s) => s.selected);
  useEffect(() => {
    const plot = picked ? (claims ?? []).filter((c) => picked.x >= c.x0 && picked.x < c.x0 + c.w && picked.z >= c.y0 && picked.z < c.y0 + c.d) : [];
    engineRef.current?.setLand(editing ? (claims ?? []) : plot, viewerId);
  }, [claims, viewerId, editing, picked]);

  // While building, the player's own land is lit and the rest of the island steps back.
  const landRules = useGame((s) => s.landRules);
  useEffect(() => {
    const mine = landRules && editing ? (claims ?? []).filter((c) => c.owner === viewerId) : [];
    engineRef.current?.setBuildLand(mine, tool === 'lot' || tool === 'terrain' || tool === 'place' || tool === 'hand');
  }, [claims, viewerId, editing, landRules, tool]);

  // The populated preview hands visitors a ready-to-build plot on arrival. Frame it on the first edit.
  const showPreviewPlot = useRef(import.meta.env.MODE === 'harbor');
  const ownedBefore = useRef<number | null>(null);
  useEffect(() => {
    const mine = (claims ?? []).filter((c) => c.owner === viewerId);
    if (editing && landRules && mine.length) {
      if (showPreviewPlot.current) {
        engineRef.current?.focusLand([mine[0]]);
        showPreviewPlot.current = false;
      } else if (ownedBefore.current === 0) engineRef.current?.focusLand(mine);
    }
    ownedBefore.current = mine.length;
  }, [editing, landRules, viewerId, claims]);

  const population = useGame((s) => s.economy?.peoplePresent ?? s.economy?.population ?? 0);
  useEffect(() => {
    engineRef.current?.setPopulation(population);
  }, [population, island.grid.w, island.id]);

  // Where residents like to go follows the island's real books.
  const places = useGame((s) => s.economy?.places);
  useEffect(() => {
    if (places) engineRef.current?.setPlaces(places);
  }, [places, scene]);

  const rests = useGame((s) => s.economy?.rests);
  const meeting = useGame((s) => s.economy?.meeting);
  useEffect(() => {
    if (editing) return;
    // setIsland installs edited furniture on the next frame. Replay after its navigation update.
    const frame = requestAnimationFrame(() => {
      if (rests) engineRef.current?.setRests(rests);
      if (meeting) engineRef.current?.setMeeting(meeting);
    });
    return () => cancelAnimationFrame(frame);
  }, [rests, meeting, scene, editing]);

  // Only an explicit placement celebrates the landing at its chosen spot.
  const studioResult = useGame((s) => s.studioResult);
  useEffect(() => {
    if (!studioResult) return;
    const site = useGame.getState().studioJob?.site;
    if (site && site.islandId === island.id) {
      engineRef.current?.setLotFx(site);
      engineRef.current?.setLotFx(null);
      engineRef.current?.burstLot();
    }
  }, [studioResult, island.id]);

  // The spotlight belongs to the active editing tool. Background orders never drive the camera.
  useEffect(() => {
    const marking = (edit?.tool === 'lot' && !studioResult) || edit?.tool === 'claim';
    engineRef.current?.setLotFx(edit?.tool === 'lot' ? (edit.lot ?? null) : edit?.tool === 'claim' ? (edit.claim ?? null) : null, false, marking);
  }, [edit?.tool, edit?.lot, edit?.claim, studioResult]);

  // A tap on something gives it a little wobble, so it is clear what was picked.
  const pickedId = useGame((s) => s.selected?.id ?? null);
  useEffect(() => {
    if (pickedId) engineRef.current?.bounceObject(pickedId);
  }, [pickedId]);

  // Editor pointer + keyboard input.
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || !editing) return;
    let down: { x: number; y: number; id: number } | null = null;
    let stroking = false;
    let lastTile: { x: number; y: number } | null = null;
    let lotAnchor: { x: number; y: number } | null = null;
    /** An object of the player's under the pointer: a drag moves it, a tap selects it. */
    let grab: { id: string; object: NonNullable<ReturnType<Engine['pickAt']>>; x: number; y: number; dragging: boolean } | null = null;

    /** Rectangle from the drag anchor to a tile, limited to the largest allowed lot. */
    const lotTo = (tx: number, ty: number): Rect | null => {
      if (!lotAnchor) return null;
      const max = useGame.getState().edit?.tool === 'claim' ? MAX_CLAIM_SIDE : MAX_LOT;
      const dx = Math.max(-(max - 1), Math.min(max - 1, tx - lotAnchor.x));
      const dy = Math.max(-(max - 1), Math.min(max - 1, ty - lotAnchor.y));
      return { x0: Math.min(lotAnchor.x, lotAnchor.x + dx), y0: Math.min(lotAnchor.y, lotAnchor.y + dy), w: Math.abs(dx) + 1, d: Math.abs(dy) + 1 };
    };

    /** Paints every tile between the previous pointer tile and this one. */
    const paintTo = (tx: number, ty: number): void => {
      const from = lastTile ?? { x: tx, y: ty };
      const steps = Math.max(Math.abs(tx - from.x), Math.abs(ty - from.y), 1);
      const s = useGame.getState();
      for (let i = 1; i <= steps; i++) {
        s.paintAt(Math.round(from.x + ((tx - from.x) * i) / steps), Math.round(from.y + ((ty - from.y) * i) / steps));
      }
      lastTile = { x: tx, y: ty };
    };

    const onMove = (e: PointerEvent): void => {
      if (!e.isPrimary) return;
      hoverRef.current = engineRef.current?.groundAt(e.clientX, e.clientY) ?? null;
      const hover = hoverRef.current;
      if (grab && !grab.dragging && Math.hypot(e.clientX - grab.x, e.clientY - grab.y) > 7) {
        // The pointer moved with the object held: it is being carried.
        grab.dragging = useGame.getState().beginDrag(grab.object);
        if (!grab.dragging) {
          engineRef.current?.holdCamera(false);
          grab = null;
        }
      }
      if (stroking && hover) paintTo(Math.floor(hover.x), Math.floor(hover.z));
      if (lotAnchor && hover) dragLotRef.current = lotTo(Math.floor(hover.x), Math.floor(hover.z));
      refreshPreview();
    };
    const onDown = (e: PointerEvent): void => {
      if (!e.isPrimary || e.button !== 0) return;
      const session = useGame.getState().edit;
      if (!session) return;
      down = { x: e.clientX, y: e.clientY, id: e.pointerId };
      hoverRef.current = engineRef.current?.groundAt(e.clientX, e.clientY) ?? null;
      if (hoverRef.current && (session.tool === 'claim' || (session.tool === 'lot' && !useGame.getState().studioResult))) {
        // Start a new lot; any previous one is replaced.
        lotAnchor = { x: Math.floor(hoverRef.current.x), y: Math.floor(hoverRef.current.z) };
        dragLotRef.current = lotTo(lotAnchor.x, lotAnchor.y);
        canvas.setPointerCapture(e.pointerId);
      }
      if (session.tool === 'hand') {
        const hit = engineRef.current?.pickAt(e.clientX, e.clientY) ?? null;
        if (hit && canEditObject(useGame.getState(), hit)) {
          // Hold the camera still: this press belongs to the object.
          grab = { id: hit.id, object: hit, x: e.clientX, y: e.clientY, dragging: false };
          engineRef.current?.holdCamera(true);
          canvas.setPointerCapture(e.pointerId);
        }
      }
      if (session.tool === 'terrain' && hoverRef.current) {
        stroking = true;
        canvas.setPointerCapture(e.pointerId);
        useGame.getState().beginStroke();
        lastTile = null;
        paintTo(Math.floor(hoverRef.current.x), Math.floor(hoverRef.current.z));
      }
      refreshPreview();
    };
    const finishStroke = (): void => {
      if (!stroking) return;
      stroking = false;
      useGame.getState().endStroke();
    };
    const onUp = (e: PointerEvent): void => {
      if (!e.isPrimary) return;
      const start = down;
      down = null;
      finishStroke();
      if (grab) {
        const g = grab;
        grab = null;
        engineRef.current?.holdCamera(false);
        if (g.dragging) {
          useGame.getState().endDrag(g.id, engineRef.current?.groundAt(e.clientX, e.clientY) ?? null);
          refreshPreview();
          return;
        }
      }
      if (lotAnchor) {
        const rect = dragLotRef.current;
        const state = useGame.getState().edit?.state;
        lotAnchor = null;
        dragLotRef.current = null;
        // Only a buildable rectangle becomes the lot.
        const g = useGame.getState();
        if (start && Math.hypot(e.clientX - start.x, e.clientY - start.y) < 8) {
          const hit = engineRef.current?.pickAt(e.clientX, e.clientY, false);
          const def = hit && getBuiltinAsset(hit.assetId);
          if (hit && def && !canEditObject(g, hit) && (def.category === 'building' || def.category === 'landmark' || ownerAt(g.island?.claims ?? [], hit.x, hit.z))) {
            g.select(hit);
            refreshPreview();
            return;
          }
        }
        if (g.edit?.tool === 'claim') {
          // Any rectangle may be marked; the panel says whether it can be bought and what it costs.
          g.setClaim(rect);
        } else {
          const onOwn = !g.landRules || (!!rect && ownsRect(g.island?.claims ?? [], g.viewer?.userId ?? '', rect));
          const usable = !!rect && !!state && canUseLot(state, rect);
          // A clear spot that reaches outside the player's land is remembered: the Studio offers the missing land.
          g.setLot(usable && onOwn ? rect : null, !usable ? 'blocked' : !onOwn ? 'outside' : null, usable && !onOwn ? rect : null);
        }
        refreshPreview();
        return;
      }
      if (!start || e.button !== 0) return;
      const session = useGame.getState().edit;
      const tap = Math.hypot(e.clientX - start.x, e.clientY - start.y) < 8;
      if (!session || !tap) return;
      if (session.tool === 'place') {
        const hover = engineRef.current?.groundAt(e.clientX, e.clientY);
        if (hover) useGame.getState().placeAt(hover.x, hover.z);
      } else if (session.tool === 'hand') {
        useGame.getState().select(engineRef.current?.pickAt(e.clientX, e.clientY) ?? null);
      }
    };
    const onLeave = (): void => {
      hoverRef.current = null;
      refreshPreview();
    };
    const onKey = (e: KeyboardEvent): void => {
      const s = useGame.getState();
      if (!s.edit || document.querySelector('dialog[open]') || e.target instanceof HTMLTextAreaElement || e.target instanceof HTMLInputElement) return;
      const key = e.key.toLowerCase();
      if ((e.ctrlKey || e.metaKey) && key === 'z') {
        e.preventDefault();
        if (e.shiftKey) s.redo();
        else s.undo();
      } else if ((e.ctrlKey || e.metaKey) && key === 'y') {
        e.preventDefault();
        s.redo();
      } else if (key === 'r') {
        if (s.edit.tool === 'place') s.rotateGhost();
        else if (s.selected) s.rotateSelected();
      } else if (key === 'delete' || key === 'backspace') {
        if (s.selected) s.removeSelected();
      } else if (key === 'escape') {
        // First let go of what is selected; otherwise fall back to the Select tool.
        if (s.selected) s.select(null);
        else s.setTool('hand');
      }
    };
    canvas.addEventListener('pointermove', onMove);
    canvas.addEventListener('pointerdown', onDown);
    canvas.addEventListener('pointerup', onUp);
    const onCancel = (): void => {
      down = null;
      lotAnchor = null;
      dragLotRef.current = null;
      finishStroke();
      if (grab) {
        if (grab.dragging) useGame.getState().endDrag(grab.id, null);
        grab = null;
        engineRef.current?.holdCamera(false);
      }
      refreshPreview();
    };
    canvas.addEventListener('pointercancel', onCancel);
    canvas.addEventListener('pointerleave', onLeave);
    window.addEventListener('keydown', onKey);
    return () => {
      finishStroke();
      dragLotRef.current = null;
      hoverRef.current = null;
      canvas.removeEventListener('pointermove', onMove);
      canvas.removeEventListener('pointerdown', onDown);
      canvas.removeEventListener('pointerup', onUp);
      canvas.removeEventListener('pointercancel', onCancel);
      engineRef.current?.holdCamera(false);
      canvas.removeEventListener('pointerleave', onLeave);
      window.removeEventListener('keydown', onKey);
    };
  }, [editing]); // eslint-disable-line react-hooks/exhaustive-deps

  // Outside build mode: the tapped object is moved by simply dragging it. The press is taken from the camera only
  // when it lands on the selected object, so dragging anywhere else still pans the island.
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || !interactive) return;
    let grab: { id: string; x: number; y: number; dragging: boolean; pointer: number } | null = null;
    const release = (): void => {
      engineRef.current?.holdCamera(false);
      engineRef.current?.setGhost(null);
      engineRef.current?.setCursorTiles(null);
    };
    const onDown = (e: PointerEvent): void => {
      const s = useGame.getState();
      if (!e.isPrimary || e.button !== 0 || s.edit || s.quick || !s.selected || s.cinematic) return;
      const hit = engineRef.current?.pickAt(e.clientX, e.clientY) ?? null;
      if (!hit || hit.id !== s.selected.id || !canEditObject(s, hit)) return;
      grab = { id: hit.id, x: e.clientX, y: e.clientY, dragging: false, pointer: e.pointerId };
      engineRef.current?.holdCamera(true);
      canvas.setPointerCapture(e.pointerId);
    };
    const onMove = (e: PointerEvent): void => {
      if (!grab || !e.isPrimary) return;
      if (!grab.dragging && Math.hypot(e.clientX - grab.x, e.clientY - grab.y) > 7) {
        grab.dragging = useGame.getState().quickDragStart(grab.id);
        if (!grab.dragging) {
          grab = null;
          release();
          return;
        }
      }
      if (grab.dragging) {
        hoverRef.current = engineRef.current?.groundAt(e.clientX, e.clientY) ?? null;
        refreshPreview();
      }
    };
    const onUp = (e: PointerEvent): void => {
      if (!grab || !e.isPrimary) return;
      const g = grab;
      grab = null;
      const at = g.dragging ? (engineRef.current?.groundAt(e.clientX, e.clientY) ?? null) : null;
      release();
      if (g.dragging) void useGame.getState().quickDragEnd(g.id, at);
    };
    const onCancel = (): void => {
      if (!grab) return;
      const g = grab;
      grab = null;
      release();
      if (g.dragging) void useGame.getState().quickDragEnd(g.id, null);
    };
    canvas.addEventListener('pointerdown', onDown, true);
    canvas.addEventListener('pointermove', onMove);
    canvas.addEventListener('pointerup', onUp);
    canvas.addEventListener('pointercancel', onCancel);
    return () => {
      canvas.removeEventListener('pointerdown', onDown, true);
      canvas.removeEventListener('pointermove', onMove);
      canvas.removeEventListener('pointerup', onUp);
      canvas.removeEventListener('pointercancel', onCancel);
    };
  }, [interactive]); // eslint-disable-line react-hooks/exhaustive-deps

  return <canvas ref={canvasRef} className={`island-canvas${editing && tool !== 'hand' ? ' is-drawing' : ''}`} data-testid="island-canvas" />;
};
