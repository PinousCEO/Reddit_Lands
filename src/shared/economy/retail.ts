import type { Need } from '../model/models';

type RetailProfile = { names: string[]; satisfies: Partial<Record<Need, number>> };
/** A purpose describes why a resident makes this purchase. No model-provided weight is accepted. */
export const RETAIL_PROFILES = {
  reading: { names: ['book', 'books', 'bookstore', 'novel', 'novels', 'comic', 'comics', 'magazine', 'manga', '책', '서점', '도서', '소설', '만화책', '잡지'], satisfies: { knowledge: 0.55, culture: 0.2, rest: 0.1 } },
  playthings: { names: ['toy', 'toys', 'puzzle', 'puzzles', 'plush', 'doll', 'dolls', 'board game', 'video game', 'games', '장난감', '완구', '인형', '보드게임', '퍼즐'], satisfies: { fun: 0.6, social: 0.15, adventure: 0.1 } },
  flowers: { names: ['flower', 'flowers', 'florist', 'bouquet', 'bouquets', 'roses', 'tulips', '꽃', '꽃집', '꽃다발', '장미', '튤립'], satisfies: { nature: 0.43, social: 0.27, art: 0.15 } },
  electronics: { names: ['computer', 'computers', 'laptop', 'laptops', 'phone', 'phones', 'tablet', 'tablets', 'electronics', '컴퓨터', '노트북', '휴대폰', '스마트폰', '전자제품'], satisfies: { luxury: 0.45, knowledge: 0.28, fun: 0.12 } },
  fashion: { names: ['clothes', 'clothing', 'shoes', 'shirt', 'coat', 'dress', 'handbag', 'watch', 'jewelry', 'jewellery', '옷', '의류', '신발', '가방', '보석'], satisfies: { luxury: 0.48, social: 0.24, art: 0.13 } },
  arts: { names: ['painting', 'paintings', 'print', 'pottery', 'ceramics', 'art supplies', 'crafts', '그림', '판화', '도자기', '공예품', '화구'], satisfies: { art: 0.58, culture: 0.2, luxury: 0.07 } },
  outdoors: { names: ['bicycle', 'bicycles', 'bike', 'bikes', 'tent', 'tents', 'camping gear', 'hiking gear', '자전거', '등산용품', '캠핑용품', '텐트'], satisfies: { adventure: 0.53, nature: 0.22, fun: 0.1 } },
  home: { names: ['furniture', 'sofa', 'chair', 'pillow', 'bedding', 'candle', 'candles', '가구', '소파', '의자', '베개', '침구', '양초'], satisfies: { rest: 0.44, luxury: 0.25, art: 0.16 } },
  pets: { names: ['puppy', 'puppies', 'kitten', 'kittens', 'pet', 'pets', '강아지', '고양이', '반려동물'], satisfies: { social: 0.46, nature: 0.24, fun: 0.15 } },
  general: { names: ['souvenir', 'souvenirs', 'gift', 'gifts', 'postcard', 'postcards', '기념품', '선물', '엽서'], satisfies: { luxury: 0.5, art: 0.2, fun: 0.15 } },
} satisfies Record<string, RetailProfile>;
export type RetailPurpose = keyof typeof RETAIL_PROFILES;
export const RETAIL_PURPOSES = Object.keys(RETAIL_PROFILES) as RetailPurpose[];

export const retailPurpose = (name: string, proposed: unknown, profiles = RETAIL_PROFILES): RetailPurpose => {
  const item = name.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim()
    .replace(/\s+(?:shop|store|boutique)$|\s*(?:전문점|상점|가게)$/u, '').trim();
  const known = RETAIL_PURPOSES.find(purpose => profiles[purpose].names.some(alias =>
    item === alias || item.endsWith(' ' + alias) || (/[가-힣]/u.test(alias) && item.endsWith(alias))));
  return known ?? RETAIL_PURPOSES.find(purpose => purpose === proposed) ?? 'general';
};
