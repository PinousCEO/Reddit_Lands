import type { Prim } from './recipe';

const wearableNoun = /장신구|악세사리|액세서리|주얼리|쥬얼리|목걸이|펜던트|팬던트|키링|열쇠고리|브로치|귀걸이|팔찌|반지(?!하|름|갑)|노리개|부적(?!절|합|응)|\b(?:jewel(?:lery|ry)|necklaces?|pendants?|trinkets?|charms?|amulets?|lockets?|key[ -]?chains?|key[ -]?rings?|brooch(?:es)?|earrings?|bracelets?|finger rings?)\b/iu;
const venueNoun = /상점|가게|판매점|전문점|공방|매장|보석점|장신구점|가판|노점|쇼핑몰|숍|샵|\b(?:shops?|stores?|boutiques?|stalls?|workshops?)\b/iu;
const otherSubject = /박물관|전시장|진열장|건물|간판|동상|조각상|자판기|카페|\b(?:museum|gallery|display case|sign|statue|monument|building|vending machine|cafe)\b/iu;

/** Resolve the requested item before interpreting its motif, the shop it came from or its display location. */
export const ornamentSubject = (prompt: string): 'item' | 'shop' | undefined => {
  const text = prompt.normalize('NFC').toLowerCase();
  if (!wearableNoun.test(text)) return;
  const subject = text.split(/\s+(?:with|featuring|selling|stocked with|displaying|for|from|next to|beside|near|in the shape of|shaped like)\s+/u)[0]
    .replace(/\b[\w-]+-shaped\s+/gu, '')
    .replace(/[^,.!?]*?(?:옆|근처|안|앞|뒤|맞은편)(?:에|의|에서)\s*/gu, ' ')
    .replace(/[^,.!?]*?(?:가게|상점|공방|카페|매장)(?:용|에서|에\s*놓을|에\s*전시할)\s*/gu, ' ')
    .replace(/[^,.!?]*?(?:모양(?:의)?|형태의|형상의)\s*/gu, ' ');
  if (otherSubject.test(subject)) return;
  if (venueNoun.test(subject)) return 'shop';
  if (wearableNoun.test(subject)) return 'item';
};

export const isWearableOrnament = (prompt: string): boolean => ornamentSubject(prompt) === 'item';

export const isGladiusCharm = (text: string): boolean => isWearableOrnament(text)
  && /글라디우스|글래디우스|\bgladius\b/iu.test(text)
  && !/반지|팔찌|귀걸이|\b(?:finger ring|bracelet|earring)s?\b/iu.test(text);

const woods = ['maple', 'cherry', 'walnut'] as const;
const finishes = [...woods, 'bronze', 'silver', 'gold', 'jade'] as const;
const outlines = ['leaf', 'straight', 'tapered'] as const;
const grips = ['wrapped', 'carved', 'beaded'] as const;
const woodRequested = (text: string) => /목재|목제|나무|원목|\b(?:wood(?:en)?|walnut|cherrywood|maple|oak|cedar)\b/iu.test(text);
const choice = (options: readonly string[]) => ({ type: 'string', enum: options });
const tint = { type: 'string', pattern: '^#[0-9a-fA-F]{6}$' };

/** A miniature carved sword-shaped fob. Its loop, silhouette and material survive generation as structural fields. */
export const gladiusCharmSchema = (prompt: string) => ({
  type: 'object', additionalProperties: false,
  required: ['finish', 'outline', 'grip', 'cord', 'accent', 'inlay'],
  properties: {
    finish: choice(woodRequested(prompt) ? woods : finishes),
    outline: choice(outlines), grip: choice(grips), cord: tint, accent: tint,
    inlay: { type: 'array', description: 'A small engraved motif on the face of the charm, as an ordered stroke of 2D [x,y] points from 0 to 1.',
      minItems: 2, maxItems: 9, items: { type: 'array', minItems: 2, maxItems: 2, items: { type: 'number', minimum: 0, maximum: 1 } } },
  },
});

const materials = {
  maple: ['#c38a50', '#efcf92', '#8d5a32'], cherry: ['#a85f42', '#e6ac79', '#6b3d32'], walnut: ['#875036', '#cf9963', '#563528'],
  bronze: ['#a0774d', '#dec894', '#634c42'], silver: ['#acb8bc', '#e6eeee', '#71818c'], gold: ['#d5a645', '#fff0ae', '#996f37'], jade: ['#6ba694', '#b9d6af', '#3e7169'],
};

export const mockCharmStyle = (text: string) => ({
  finish: /호두|walnut/iu.test(text) ? 'walnut' : /벚|cherry/iu.test(text) ? 'cherry' : woodRequested(text) ? 'maple'
    : /은색|은제|silver/iu.test(text) ? 'silver' : /황금|금색|gold/iu.test(text) ? 'gold' : 'bronze',
  outline: 'leaf', grip: 'wrapped', cord: '#645044', accent: '#5a9d92', inlay: [[.5, .05], [.28, .38], [.69, .58], [.5, .93]],
});

export const gladiusCharmRecipe = (raw: unknown, prompt: string) => {
  const style = raw as ReturnType<typeof mockCharmStyle> | null;
  if (!style || !Object.hasOwn(materials, style.finish) || (woodRequested(prompt) && !woods.some(v => v === style.finish))
    || !outlines.some(v => v === style.outline) || !grips.some(v => v === style.grip)
    || ![style.cord, style.accent].every(color => typeof color === 'string' && /^#[a-f\d]{6}$/iu.test(color))
    || !Array.isArray(style.inlay) || style.inlay.length < 2 || style.inlay.length > 9
    || !style.inlay.every(p => Array.isArray(p) && p.length === 2 && p.every(n => typeof n === 'number' && n >= 0 && n <= 1))) {
    throw new Error('Generated pendant has invalid features or material');
  }
  const [wood, grain, dark] = materials[style.finish as keyof typeof materials];
  const waist = style.outline === 'leaf' ? .073 : style.outline === 'straight' ? .089 : .099;
  const lobe = style.outline === 'tapered' ? .075 : .108;
  const parts: Prim[] = [
    { shape: 'extrude', pos: [0, .015, 0], size: [.22, .57, .068], color: wood, points: [
      [-.013, 0], [-lobe, .18], [-waist, .38], [-.103, .55], [.103, .55], [waist, .38], [lobe, .18], [.013, 0],
    ] },
    { shape: 'extrude', pos: [0, .53, 0], size: [.38, .1, .10], color: dark, points: [
      [-.19, .02], [-.17, .085], [-.07, .105], [.07, .105], [.17, .085], [.19, .02], [.12, .03], [0, .05], [-.12, .03],
    ] },
    { shape: 'lathe', pos: [0, .61, 0], size: [.1,.17,.1], color: wood, points: [[.055,0],[.038,.035],[.045,.12],[.054,.16]] },
    { shape: 'sphere', pos: [0,.795,0], size: [.145,.105,.095], color: grain },
    { shape: 'torus', pos: [0,.864,0], size: [.093,.011,.095], color: style.accent },
    { shape: 'tube', pos: [0,.874,0], size: [.31,.26,.1], color: style.cord, radius: .023,
      points: [[0,0,.016],[-.095,.09,.026],[-.145,.197,.012],[-.087,.258,0],[.036,.254,-.015],[.109,.181,-.02],[.078,.09,-.006],[0,0,.016]] },
    { shape: 'tube', pos: [0,.11,.045], size: [.06,.38,.03], radius: .009, color: grain,
      points: style.inlay.map(([x,y]) => [(x-.5)*.075, y*.365,0]) },
    { shape: 'sphere', pos: [0,.585,.057], size: [.048,.042,.025], color: style.accent },
  ];
  for (let i = 0; i < 3; i++) {
    parts.push({
      shape: style.grip === 'beaded' ? 'sphere' : 'torus', pos: [0, .649 + .04 * i, 0], size: [.092, .017, .092],
      rot: [90, 0, style.grip === 'wrapped' ? -12 : 0], color: style.grip === 'carved' ? dark : grain,
    });
  }
  return { footprint: [1, 1], use: 'art', parts };
};

/** Compact mock stand-in for the free-form model used for other wearable subjects. */
export const mockOrnamentRecipe = (text: string) => {
  if (isGladiusCharm(text)) return gladiusCharmRecipe(mockCharmStyle(text), text);
  const [base, accent] = materials[mockCharmStyle(text).finish as keyof typeof materials];
  const band = /반지|팔찌|\b(?:ring|bracelet)s?\b/iu.test(text);
  if (band) return { footprint: [1, 1], use: 'art', parts: [
    { shape: 'torus', pos: [0,.25,0], size: [.5,.055,.5], color: base },
    { shape: 'sphere', pos: [0,.47,.018], size: [.13,.12,.10], color: accent },
  ] };
  let outline: number[][];
  if (/별|star/iu.test(text)) {
    outline = Array.from({ length: 10 }, (_, i) => {
      const angle = i * Math.PI / 5;
      const radius = i % 2 ? .083 : .18;
      return [Math.sin(angle) * radius, .18 + Math.cos(angle) * radius];
    });
  } else if (/하트|심장|heart/iu.test(text)) {
    outline = [[0,0],[-.16,.15],[-.16,.24],[-.09,.29],[0,.23],[.09,.29],[.16,.24],[.16,.15]];
  } else if (/나뭇잎|이파리|잎사귀|leaf/iu.test(text)) {
    outline = [[-.10,0],[-.13,.15],[-.04,.26],[.12,.33],[.12,.19],[.04,.09]];
  } else {
    outline = [[0,0],[-.13,.07],[-.16,.17],[-.10,.27],[0,.31],[.10,.27],[.16,.17],[.13,.07]];
  }
  const brooch = /브로치|brooch/iu.test(text);
  const offsets = /귀걸이|earrings?/iu.test(text) ? [-.19, .19] : [0];
  const parts: Prim[] = [];
  for (const x of offsets) {
    parts.push({ shape: 'extrude', pos: [x,0,0], points: outline, size: [.32,.34,.055], color: base });
    if (!brooch) parts.push({ shape: 'torus', pos: [x,.34,0], size: [.12,.026,.16], color: accent });
    else parts.push({ shape: 'box', pos: [x,.15,-.041], size: [.16,.035,.04], color: accent });
  }
  return { footprint: [1, 1], use: 'art', parts };
};
