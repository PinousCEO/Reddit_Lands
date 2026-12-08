import { useEffect, useId, useRef } from 'react';
import type { PlacedObject } from '../../shared/world/islandGenerator';
import { onIslandFrame } from '../frame';
import type { ObjectReach } from './objectReach';
import './reach.css';

/** A range painted on the terrain, with a shop pin only where the selected amenity actually contributes. */
export const ReachRing = ({ object, reach }: { object: PlacedObject; reach: ObjectReach }) => {
  const id = useId();
  const boundary = useRef<SVGPathElement>(null);
  const links = useRef<SVGGElement>(null);
  const source = useRef<SVGGElement>(null);
  useEffect(() => {
    let revision = -1;
    return onIslandFrame(() => {
      const engine = window.__engine;
      if (!boundary.current || !links.current || !source.current || !engine || revision === engine.groundProjectionRevision) return;
      revision = engine.groundProjectionRevision;
      const points: string[] = [];
      for (let i = 0; reach.radius > 0 && i < 72; i++) {
        const angle = (i / 72) * Math.PI * 2;
        const p = engine.screenAtTile(object.x + Math.cos(angle) * reach.radius, object.z + Math.sin(angle) * reach.radius, 0.06, false);
        if (p) points.push(`${points.length ? 'L' : 'M'}${p.x.toFixed(1)} ${p.y.toFixed(1)}`);
      }
      boundary.current.setAttribute('d', points.length === 72 ? points.join(' ') + ' Z' : '');
      const origin = engine.screenAtTile(object.x, object.z, engine.heightOfObject(object.id) + 0.08, false);
      source.current.style.visibility = origin ? 'visible' : 'hidden';
      if (origin) source.current.setAttribute('transform', `translate(${origin.x} ${origin.y})`);
      reach.recipients.forEach((shop, i) => {
        const group = links.current!.children[i] as SVGGElement;
        const roof = engine.screenAtTile(shop.x, shop.z, engine.heightOfObject(shop.id) + 0.12, false);
        group.style.visibility = origin && roof ? 'visible' : 'hidden';
        if (!origin || !roof) return;
        const path = group.firstElementChild as SVGPathElement;
        const pin = group.lastElementChild as SVGUseElement;
        const crest = Math.min(36, Math.hypot(roof.x - origin.x, roof.y - origin.y) / 4);
        path.setAttribute('d', `M${origin.x} ${origin.y} Q${(origin.x + roof.x) / 2} ${(origin.y + roof.y) / 2 - crest} ${roof.x} ${roof.y}`);
        pin.setAttribute('transform', `translate(${roof.x} ${roof.y})`);
      });
    });
  }, [object.id, object.x, object.z, reach]);
  return (
    <svg className="reach" data-testid="reach-effect" role="img" aria-label={`${reach.title}. ${reach.summary}`} data-role={reach.role}>
      <defs>
        <radialGradient id={id + '-wash'} cx="50%" cy="52%" r="51%">
          <stop offset="0" stopColor="#ffe2a1" stopOpacity=".02" />
          <stop offset=".78" stopColor="#ffe2a1" stopOpacity=".07" />
          <stop offset="1" stopColor="#ffd78c" stopOpacity=".35" />
        </radialGradient>
        <path ref={boundary} id={id + '-area'} data-testid="reach-boundary" />
        <g id={id + '-shop'}>
          <path d="M-10 -15a10 10 0 1 1 20 0c0 6-7 13-10 15-3-2-10-9-10-15Z" fill="#176a60" stroke="#fff7d9" strokeWidth="2" />
          <path d="m0-21 1.6 4.2L6-15l-4.4 1.7L0-9l-1.6-4.3L-6-15l4.4-1.8Z" fill="#ffe39a" />
        </g>
      </defs>
      <use href={'#' + id + '-area'} className="reach__shore" fill={`url(#${id}-wash)`} />
      <use href={'#' + id + '-area'} className="reach__wave" />
      <use href={'#' + id + '-area'} className="reach__edge" />
      <use href={'#' + id + '-area'} className="reach__spark" />
      <g ref={links}>
        {reach.recipients.map(shop => (
          <g key={shop.id} className="reach__recipient" data-shop={shop.id}>
            <path className="reach__trail" />
            <use href={'#' + id + '-shop'} />
          </g>
        ))}
      </g>
      <g ref={source} className="reach__source" data-testid="reach-source">
        <circle className="reach__halo" r="9" fill="none" stroke="#fff4bb" strokeWidth="2" />
        <circle r="5" fill="#efb15b" stroke="#375952" strokeWidth="2.5" />
        <circle r="2" fill="#fff9d6" />
      </g>
    </svg>
  );
};
