import { meshProperties, readMesh, type IndexedMesh } from './mesh';
import { isWearableOrnament } from './ornament';

/** Long axis runs from stern/shore (-x) to bow/landing (+x). All dimensions are relative to the lot. */
export type MarineSubject = 'pier' | 'liner' | 'boat';
type Triple = [number, number, number];
type Feature = IndexedMesh & { pos: Triple; size: Triple; color: string };
type Paint = { paint: string; accent: string; details?: Feature[] };
export type MarineDesign =
  | (Paint & { kind: 'pier'; roof: 'barrel' | 'gable' | 'butterfly'; canopyLength: number; bays: number; deck: 'cedar' | 'teak' | 'gray' })
  | (Paint & { kind: 'liner' | 'ferry' | 'sailboat' | 'rowboat'; beam: number; sections: number[]; decks: number; funnels: number });

/** A place of business or a house named in the brief: the keyword stand-in for the model's judgment that
 * "a ship-shaped resort" is a resort. The ship is how it looks. */
export const describesVenue = (prompt: string): boolean =>
  /\b(?:resorts?|hotels?|motels?|hostels?|inns?|guest ?houses?|restaurants?|diners?|buffets?|museums?|galler(?:y|ies)|shops?|stores?|bars?|pubs?|spas?|casinos?|aquariums?|theat(?:er|re)s?|cinemas?|villas?|mansions?)\b|리조트|호텔|모텔|펜션|여관|게스트\s*하우스|민박|식당|레스토랑|음식점|뷔페|박물관|미술관|가게|상점|매장|수족관|극장|영화관|빌라|별장/iu
    .test(prompt.normalize('NFC'));

export const marineSubject = (prompt: string): MarineSubject | null => {
  if (isWearableOrnament(prompt)) return null;
  // Keep the subject, not a nearby object used as a location (in either word order).
  const text = prompt.normalize('NFC').toLowerCase()
    .split(/\b(?:next to|beside|alongside|moored at|docked at|near|with|featuring)\b/u)[0]
    .replace(/[^,.!?]*?(?:이|가)\s*(?:달린|있는|설치된)\s+/gu, ' ')
    .replace(/[^,.!?]*?(?:선착장|탑승장|승선장|부두|터미널|유람선|크루즈선?|배)\s*(?:바로\s*)?(?:옆|곁|앞|뒤|근처)(?:에|의|에서)?\s*/gu, ' ');
  if (/\b(?:sign|poster|model kit|painting|statue|logo|bench|cafe)\b|café|간판|조형물|그림|광고|홍보|벤치|카페|조각상|모형\s*진열장/u.test(text)) return null;
  if (/선착장|승선장|부두|여객(?:선)?\s*터미널|(?:유람선|보트|배|페리|크루즈|요트|여객선|선박)\s*(?:탑승장|터미널|정박지)|\b(?:pier|jetty|wharf|marina|dock|cruise terminal|passenger terminal|ferry terminal|ferry landing|boarding platform)\b/u.test(text)) return 'pier';
  if (/유람선|크루즈(?:선)?|호화\s*여객선|\b(?:cruise ship|cruise liner|ocean liner|cruiseship)\b/u.test(text)) return 'liner';
  if (/(?:^|[^가-힣])배(?:[를가로는랑도]|한\s*척|\s|$)|나룻배|돛단배|고깃배|낚싯배|통통배|보트|요트|여객선|페리|범선|선박|\b(?:boat|ship|yacht|ferry|sailboat|sailing boat|rowboat|dinghy|steamboat|motorboat)\b/u.test(text)) return 'boat';
  return null;
};

const defaults = { paint: '#37576e', accent: '#e78062' };
export const mockMarine = (subject: MarineSubject, prompt: string): MarineDesign => {
  const colors = { ...defaults };
  if (/초록|녹색|green/i.test(prompt)) colors.paint = '#54856e';
  if (/분홍|핑크|pink/i.test(prompt)) colors.accent = '#de8aa4';
  if (/노란|노랑|yellow/i.test(prompt)) colors.accent = '#e7b74d';
  if (subject === 'pier') return { kind: 'pier', ...colors, roof: /박공|gable/i.test(prompt) ? 'gable' : 'barrel', deck: 'teak', canopyLength: .53, bays: 4 };
  const kind = subject === 'liner' ? 'liner' : /돛|범선|요트|sail|yacht/i.test(prompt) ? 'sailboat' : /나룻배|노를|노젓|rowboat|dinghy/i.test(prompt) ? 'rowboat' : 'ferry';
  return { kind, ...colors, sections: [.56, .91, 1, .94, .53], beam: kind === 'liner' ? .29 : .33, decks: kind === 'liner' ? 3 : 1, funnels: kind === 'liner' ? 2 : kind === 'ferry' ? 1 : 0 };
};

const palette = { type: 'string', description: 'A six-digit #rrggbb paint color.' };
const scalar = (description: string) => ({ type: 'number', description });
const count = (description: string) => ({ type: 'integer', description });
const options = (values: string[]) => ({ type: 'string', enum: values });
const triple = (description: string) => ({ type: 'array', minItems: 3, maxItems: 3, items: { type: 'number' }, description });
const feature = {
  type: 'object', additionalProperties: false, required: ['pos', 'size', 'color', 'vertices', 'faces'],
  properties: {
    pos: triple('Center in tiles in a 4 by 2 design, x -2..2, y 0..2, z -1..1.'),
    size: triple('Full extents in tiles, each 0.02..1.5.'), color: palette, ...meshProperties,
  },
};
const details = { type: 'array', items: feature, maxItems: 3, description: 'Draw up to three distinctive requested features (such as a carved figurehead or deck pool) with your own indexed triangle meshes. Use [] when the request describes only the base design.' };
export const marineSchema = (subject: MarineSubject) => {
  const fields = subject === 'pier' ? {
    kind: options(['pier']), paint: palette, accent: palette, details,
    roof: options(['barrel', 'gable', 'butterfly']), deck: options(['cedar', 'teak', 'gray']),
    canopyLength: scalar('The part of the boarding pier sheltered by the roof, 0.30 to 0.72.'), bays: count('Number of open passenger waiting bays, 2 to 5.'),
  } : {
    kind: options(subject === 'liner' ? ['liner'] : ['ferry', 'rowboat', 'sailboat', 'liner']), paint: palette, accent: palette, details,
    beam: scalar('Beam / length, from 0.18 (slender) to 0.42 (broad).'),
    sections: { type: 'array', items: { type: 'number' }, minItems: 5, maxItems: 5, description: 'Hull widths relative to full beam at stern, aft quarter, amidships, forward quarter, bow shoulder. Each 0.22 to 1.0. Fullest amidships, narrow bow shoulder. The stem is supplied.' },
    decks: count('Number of passenger decks, 2–4 for liners, 1–2 for ferries, 1 for other boats.'), funnels: count('Number of funnels: 1–3 for liners or ferries, 0 for sailing boats or rowboats.'),
  };
  return { type: 'object', properties: fields, required: Object.keys(fields), additionalProperties: false };
};

/** Reject a wrong subject or malformed structure before issuing a persistent design. */
export const readMarine = (raw: unknown, subject: MarineSubject): MarineDesign => {
  const bad = (): never => { throw new Error('Invalid marine design for ' + subject); };
  if (!raw || typeof raw !== 'object') return bad();
  const r = raw as Record<string, unknown>;
  const color = (v: unknown) => typeof v === 'string' && /^#[\da-f]{6}$/i.test(v) ? v : bad();
  const n = (v: unknown, low: number, high: number, integer = false): number =>
    typeof v === 'number' && Number.isFinite(v) && (!integer || Number.isInteger(v)) && v >= low && v <= high ? v : bad();
  const paint = color(r.paint), accent = color(r.accent);
  if (r.details !== undefined && (!Array.isArray(r.details) || r.details.length > 3)) return bad();
  const tripleIn = (v: unknown, lo: Triple, hi: Triple): Triple => {
    if (!Array.isArray(v) || v.length !== 3) return bad();
    return [n(v[0], lo[0], hi[0]), n(v[1], lo[1], hi[1]), n(v[2], lo[2], hi[2])];
  };
  const features = (r.details as unknown[] | undefined)?.map((part): Feature => {
    if (!part || typeof part !== 'object') return bad();
    const p = part as Record<string, unknown>, mesh = readMesh(p);
    if (!mesh) return bad();
    return { ...mesh, color: color(p.color), pos: tripleIn(p.pos, [-2, 0, -1], [2, 2, 1]), size: tripleIn(p.size, [.02,.02,.02], [1.5,1.5,1.5]) };
  });
  const finish = { paint, accent, ...(features?.length ? { details: features } : {}) };
  if (subject === 'pier') {
    if (r.kind !== 'pier' || (r.roof !== 'barrel' && r.roof !== 'gable' && r.roof !== 'butterfly') || (r.deck !== 'cedar' && r.deck !== 'teak' && r.deck !== 'gray')) return bad();
    return { kind: r.kind, ...finish, roof: r.roof, deck: r.deck, bays: n(r.bays, 2, 5, true), canopyLength: n(r.canopyLength, .30, .72) };
  }
  if ((r.kind !== 'liner' && r.kind !== 'ferry' && r.kind !== 'rowboat' && r.kind !== 'sailboat') || (subject === 'liner' && r.kind !== 'liner')) return bad();
  if (!Array.isArray(r.sections) || r.sections.length !== 5) return bad();
  const sections = r.sections.map(v => n(v, .22, 1));
  if (sections[2] < .7 || sections[4] > sections[2]) return bad();
  const passenger = r.kind === 'liner' || r.kind === 'ferry';
  return { kind: r.kind, ...finish, sections, beam: n(r.beam, .18, .42), decks: n(r.decks, r.kind === 'liner' ? 2 : 1, r.kind === 'liner' ? 4 : r.kind === 'ferry' ? 2 : 1, true), funnels: n(r.funnels, passenger ? 1 : 0, passenger ? 3 : 0, true) };
};

/**
 * The ground a vessel really covers on its berth. A hull has a fixed shape and is scaled to fit the lot,
 * so on a square lot most of the tiles are open water: only the strip under the ship is kept and the rest
 * can be built on. A side changes by whole pairs of tiles, so a ship already moored stays where it is.
 */
export const vesselFootprint = (design: MarineDesign, lot: readonly [number, number]): [number, number] => {
  if (design.kind === 'pier') return [lot[0], lot[1]];
  // The hull runs from x = -1.94 to 1.97 and is twice (section x beam x 2) wide: see the marine kit.
  let length = 3.91;
  let width = 4 * design.beam * Math.max(...design.sections);
  for (const part of design.details ?? []) {
    length = Math.max(length, 2 * (Math.abs(part.pos[0]) + part.size[0] / 2));
    width = Math.max(width, 2 * (Math.abs(part.pos[2]) + part.size[2] / 2));
  }
  const [long, short] = lot[0] >= lot[1] ? [lot[0], lot[1]] : [lot[1], lot[0]];
  // The kit draws the model at 97% of the tightest fit.
  const scale = 0.97 * Math.min(long / length, short / width);
  const keep = (side: number, used: number): number => {
    const tiles = Math.max(1, Math.ceil(used - 1e-6));
    return Math.min(side, tiles + ((side - tiles) % 2));
  };
  const l = keep(long, scale * length);
  const s = keep(short, scale * width);
  return lot[0] >= lot[1] ? [l, s] : [s, l];
};
