export const postcardWidth = 576,
  postcardHeight = 384;
export const subjects = ['Resident', 'Storefront', 'Boat', 'Tree'] as const;
export type Subject = (typeof subjects)[number];
const requests: readonly (readonly [Subject, Subject])[] = [
  ['Resident', 'Storefront'],
  ['Boat', 'Tree'],
  ['Storefront', 'Tree'],
  ['Resident', 'Boat'],
];
export function postcardRequest(at: number, seed: number) {
  return requests[(Math.floor(at / 86400000) + (seed >>> 0)) % requests.length];
}
export type Postcard = {
  id: string;
  image: string;
  at: number;
  name: string;
  subjects: Subject[];
  stamped: boolean;
};
export type PhotoPrint = Pick<Postcard, 'id' | 'image' | 'subjects'>;
/** A one-tile easel that shows one postcard from its owner's album. */
export const PHOTO_FRAME = 'builtin:photo_frame';
export const isPhotoFrame = (assetId: string): boolean => assetId === PHOTO_FRAME;
