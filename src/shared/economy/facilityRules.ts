export type FacilityKind = 'kitchen' | 'seating' | 'counter' | 'guest_room' | 'exhibit' | 'tank' | 'stage' | 'playground' | 'deck';

export type FacilityDef = {
  kind: FacilityKind;
  name: string;
  /** Floor area one unit needs, in tiles. This is the only price: fittings cost no Coins. */
  area: number;
  upkeep: number;
  /** Guests one unit can hold at the same time. */
  seats: number;
  /** Items one unit can make or sell per day. */
  output: number;
  /** Different things one unit can keep on the menu or on display. */
  slots: number;
};

/**
 * What can be put inside a building. Sizes are in tiles of interior floor, so
 * the floor decides what fits and nothing here is paid for with Coins (the
 * land and the building were): a kitchen unit takes 1.2 tiles, a table 0.6, a
 * display shelf 0.5. A full meal needs two kitchen units; drinks and desserts one.
 */
export const FACILITIES: Record<FacilityKind, FacilityDef> = {
  kitchen: { kind: 'kitchen', name: 'Kitchen', area: 1.2, upkeep: 4, seats: 0, output: 900, slots: 3 },
  seating: { kind: 'seating', name: 'Table', area: 0.6, upkeep: 1, seats: 2, output: 0, slots: 0 },
  counter: { kind: 'counter', name: 'Display shelf', area: 0.5, upkeep: 2, seats: 0, output: 300, slots: 4 },
  guest_room: { kind: 'guest_room', name: 'Guest room', area: 1.0, upkeep: 5, seats: 2, output: 0, slots: 0 },
  exhibit: { kind: 'exhibit', name: 'Exhibit', area: 0.7, upkeep: 3, seats: 6, output: 0, slots: 0 },
  tank: { kind: 'tank', name: 'Fish tank', area: 0.8, upkeep: 6, seats: 4, output: 0, slots: 0 },
  stage: { kind: 'stage', name: 'Stage', area: 1.2, upkeep: 6, seats: 0, output: 0, slots: 0 },
  playground: { kind: 'playground', name: 'Play area', area: 1.0, upkeep: 3, seats: 6, output: 0, slots: 0 },
  // Room for visitors on a sight itself: a skywalk's walkway, a tower's platform, a garden path.
  deck: { kind: 'deck', name: 'Visitor deck', area: 0.8, upkeep: 2, seats: 6, output: 0, slots: 0 },
};
/** A seat is used by this many guests over a day. */
export const SEAT_TURNS = 150;
/** Guests one bed takes over a day (naps, short stays and nights). */
export const STAYS_PER_ROOM = 24;
/** Rounds of visitors a ticketed place takes in a day. */
export const SITTINGS = 100;
/** Drinks and desserts handed over the counter per kitchen unit a day, for guests who do not sit down. */
export const TAKEAWAY_PER_KITCHEN = 300;
export const FACILITY_KINDS = Object.keys(FACILITIES) as FacilityKind[];
export type FacilityCounts = Partial<Record<FacilityKind, number>>;
export const MAX_FACILITY_UNITS = 12;
