import { describe, expect, it } from 'vitest';
import { getBuiltinAsset } from '../assets/catalog';
import { compileBusiness, mockInterpreter, planFloor, shopLabel, type BusinessSnapshot, type OfferKind, type ProposedOffer } from './business';

/** The keyword interpreter is what the standalone game and every self-opening building use: it must read common places right. */
const read = (text: string) => mockInterpreter.interpret(text, null as never) as { label: string; offers: ProposedOffer[] };
const menu = (text: string) => read(text).offers.map(o => `${o.name.toLowerCase()}:${o.kind}:${o.tier}`);

/** The license a description gets in a roomy building of this kind, laid out for what it sells. */
const license = (assetId: string, text: string) => {
  const empty: BusinessSnapshot = { asset: getBuiltinAsset(assetId)!, facilities: {}, roadAccess: true, surroundingsValue: 0, nearbyAttractions: 0 };
  const proposal = read(text);
  const facilities = planFloor(empty, proposal.offers.map(o => ({ name: o.name, kind: o.kind as OfferKind }))).facilities;
  return compileBusiness({ ...empty, facilities }, proposal, 'mock');
};

describe('keyword interpreter', () => {
  it('names a place by itself: a cafe sells coffee and cake, a bakery bread, a market stall produce', () => {
    expect(menu('Seaside Cafe')).toEqual(['coffee:drink:everyday', 'cake:dessert:everyday']);
    expect(menu('Bakery')).toEqual(['bread:dessert:everyday', 'pastry:dessert:everyday']);
    expect(menu('Market Stall')).toEqual(['fresh fruit:grocery:everyday', 'vegetables:grocery:everyday']);
    expect(menu('Restaurant')).toEqual(['daily special:meal:nice']);
    expect(menu('오션뷰 카페')).toEqual(['커피:drink:everyday', '케이크:dessert:everyday']);
    // Anything particular that is named wins over the place's usual menu.
    expect(menu('A cafe. We serve coffee and cake.')).toEqual(['coffee:drink:everyday', 'cake:dessert:everyday']);
    expect(menu('a bakery selling bread')).toEqual(['bread:dessert:everyday']);
    expect(menu('A cafe serving cake')).toEqual(['coffee:drink:everyday', 'cake:dessert:everyday']);
  });

  it('calls dishes and goods by their names, one offer each, and keeps a list apart at its commas', () => {
    expect(menu('Restaurant serving pasta and steak')).toEqual(['pasta:meal:nice', 'steak:meal:nice']);
    expect(menu('Coffee, cake and sandwiches')).toEqual(['sandwiches:meal:everyday', 'coffee:drink:everyday', 'cake:dessert:everyday']);
    expect(menu('Flower shop')).toEqual(['flowers:goods:nice']);
    expect(menu('flower shop that sells roses and tulips')).toEqual(['flowers:goods:nice']);
    expect(menu('Bookstore')).toEqual(['books:goods:nice']);
    expect(menu('Toy shop')).toEqual(['toys:goods:nice']);
    expect(menu('Souvenir shop')).toEqual(['souvenirs:goods:everyday']);
    expect(menu('pet shop')).toEqual(['pets:goods:premium']);
    expect(menu('꽃집')).toEqual(['꽃:goods:nice']);
    expect(menu('ferris wheel')).toEqual(['ferris wheel ride:sightseeing:everyday']);
    expect(menu('A shop')).toEqual(['goods:goods:everyday']);
  });

  it('prices electronics, phones and computers as the dear things they are', () => {
    expect(menu('electronics store')).toEqual(['electronics:goods:luxury']);
    expect(menu('Electronics store selling computers and laptops')).toEqual(['computers:goods:luxury', 'laptops:goods:luxury']);
    expect(menu('a phone and tablet shop')).toEqual(['phones:goods:luxury', 'tablets:goods:luxury']);
    // Measured: the auto-opened electronics store sold at 11 Coins, like a souvenir.
    const store = license('builtin:cafe', 'electronics store').approved[0];
    const souvenir = license('builtin:cafe', 'Souvenir shop').approved[0];
    expect(store.price).toBeGreaterThan(souvenir.price * 10);
    expect(store.purpose).toBe('electronics');
  });

  it('prices a night as lodging, a resort above an inn, never like a cup of coffee', () => {
    expect(menu('Resort hotel with rooms')).toEqual(['resort room:lodging:premium']);
    expect(menu('선박 모양 리조트')).toEqual(['resort room:lodging:premium']);
    expect(menu('a small inn with rooms')).toEqual(['inn room:lodging:nice']);
    const coffee = license('builtin:cafe', 'coffee').approved[0];
    const inn = license('builtin:townhouse', 'a small inn with rooms').approved[0];
    const resort = license('builtin:townhouse', 'Resort hotel with rooms').approved[0];
    expect(inn.kind).toBe('lodging');
    expect(inn.price).toBeGreaterThan(coffee.price * 2);
    expect(resort.price).toBeGreaterThan(inn.price * 2);
  });

  it('is deterministic and keeps the kinds the older rules found', () => {
    for (const text of ['Seaside Cafe', 'Restaurant serving pasta and steak', 'electronics store']) expect(read(text)).toEqual(read(text));
    const kinds = (text: string) => read(text).offers.map(o => o.kind);
    expect(kinds('A coffee shop serving coffee.')).toEqual(['drink']);
    expect(kinds('A pet store with a coffee counter')).toEqual(['drink', 'goods']);
    expect(kinds('A museum with a gift shop')).toEqual(['goods', 'exhibition']);
    expect(kinds('Coke vending machine')).toEqual(['beverage']);
  });

  it('a roof shows the shop’s name, not the kind of place the keyword rules called it', () => {
    expect(shopLabel('Cafe', 'Seaside Cafe')).toBe('Seaside Cafe');
    expect(shopLabel('Drink', 'Cola Machine')).toBe('Cola Machine');
    expect(shopLabel('Shop', 'Flower Shop')).toBe('Flower Shop');
    expect(shopLabel('Animal Experience', 'Cat House')).toBe('Cat House');
    expect(shopLabel('Cat Cafe', 'Blue House')).toBe('Cat Cafe');
  });
});
