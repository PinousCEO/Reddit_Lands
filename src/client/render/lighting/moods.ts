import * as THREE from 'three';

/** A complete look: light rig, atmosphere, water tint and color grade. */
export type Mood = {
  sunAzimuth: number;
  sunElevation: number;
  sunColor: string;
  sunIntensity: number;
  skyColor: string;
  groundColor: string;
  hemiIntensity: number;
  horizon: string;
  waterShallow: string;
  waterMid: string;
  waterDeep: string;
  skyTint: string;
  cloud: number;
  sparkle: number;
  /** Window / lamp glow 0..1. */
  glow: number;
  bloom: number;
  /** Grade: shadows tint, highlights tint, saturation, contrast. */
  shadowTint: string;
  highlightTint: string;
  saturation: number;
  contrast: number;
  exposure: number;
};

export type MoodName = 'day' | 'golden' | 'dusk';

export const MOODS: Record<MoodName, Mood> = {
  day: {
    sunAzimuth: 128,
    sunElevation: 47,
    sunColor: '#fff0d4',
    sunIntensity: 3.0,
    skyColor: '#cfe2ff',
    groundColor: '#f0dcb4',
    hemiIntensity: 1.75,
    horizon: '#e6f5f6',
    waterShallow: '#c6f0e2',
    waterMid: '#8adbd6',
    waterDeep: '#74c6de',
    skyTint: '#c2dcf5',
    cloud: 0.15,
    sparkle: 1,
    glow: 0,
    bloom: 0.14,
    shadowTint: '#5b5f9a',
    highlightTint: '#fff3d6',
    saturation: 1.1,
    contrast: 1.04,
    exposure: 1.0,
  },
  golden: {
    sunAzimuth: 242,
    sunElevation: 21,
    sunColor: '#ffc88f',
    sunIntensity: 3.5,
    skyColor: '#c9c6ee',
    groundColor: '#f0b98c',
    hemiIntensity: 1.35,
    horizon: '#f7dcc2',
    waterShallow: '#cfe9d4',
    waterMid: '#8fcfc6',
    waterDeep: '#7fb0cf',
    skyTint: '#ffd2a8',
    cloud: 0.12,
    sparkle: 1.5,
    glow: 0.5,
    bloom: 0.26,
    shadowTint: '#5a4f95',
    highlightTint: '#ffe2b4',
    saturation: 1.12,
    contrast: 1.06,
    exposure: 1.0,
  },
  dusk: {
    sunAzimuth: 258,
    sunElevation: 12,
    sunColor: '#ffa48c',
    sunIntensity: 1.7,
    skyColor: '#9aa2ea',
    groundColor: '#a48fc6',
    hemiIntensity: 2.35,
    horizon: '#c9c0e8',
    waterShallow: '#f6e8ee',
    waterMid: '#e0d6f0',
    waterDeep: '#cfcaf0',
    skyTint: '#9a9be0',
    cloud: 0.06,
    sparkle: 0.15,
    glow: 1,
    bloom: 0.5,
    shadowTint: '#3b3f8a',
    highlightTint: '#ffd9b0',
    saturation: 1.08,
    contrast: 1.05,
    exposure: 0.98,
  },
};

const NUMERIC: (keyof Mood)[] = [
  'sunAzimuth',
  'sunElevation',
  'sunIntensity',
  'hemiIntensity',
  'cloud',
  'sparkle',
  'glow',
  'bloom',
  'saturation',
  'contrast',
  'exposure',
];
const COLORS: (keyof Mood)[] = [
  'sunColor',
  'skyColor',
  'groundColor',
  'horizon',
  'waterShallow',
  'waterMid',
  'waterDeep',
  'skyTint',
  'shadowTint',
  'highlightTint',
];

const _a = new THREE.Color();
const _b = new THREE.Color();

export const lerpMood = (a: Mood, b: Mood, t: number): Mood => {
  const out = { ...a } as Record<string, number | string>;
  for (const k of NUMERIC) out[k] = (a[k] as number) + ((b[k] as number) - (a[k] as number)) * t;
  for (const k of COLORS) out[k] = '#' + _a.set(a[k] as string).lerp(_b.set(b[k] as string), t).getHexString();
  return out as unknown as Mood;
};

export const sunDirection = (mood: Mood, target = new THREE.Vector3()): THREE.Vector3 => {
  const az = THREE.MathUtils.degToRad(mood.sunAzimuth);
  const el = THREE.MathUtils.degToRad(mood.sunElevation);
  return target.set(Math.cos(el) * Math.sin(az), Math.sin(el), Math.cos(el) * Math.cos(az)).normalize();
};

/** Looks through the island day, as [hour, mood]. Between two entries the look is blended. */
const DAY_KEYS: [number, MoodName][] = [
  [0, 'dusk'],
  [5, 'dusk'],
  [6.5, 'golden'],
  [9, 'day'],
  [16, 'day'],
  [18.5, 'golden'],
  [20.5, 'dusk'],
  [24, 'dusk'],
];

/**
 * The look at an hour of the island day (0..24). Colors blend between the
 * hand-tuned moods; the sun itself travels continuously, rising in the east
 * around 5:30, standing highest in the early afternoon and setting in the
 * west around 20:00. At night the same light source carries on round as the moon.
 */
export const moodAtHour = (hour: number): Mood => {
  const h = ((hour % 24) + 24) % 24;
  let i = 0;
  while (i < DAY_KEYS.length - 2 && h >= DAY_KEYS[i + 1][0]) i++;
  const [h0, a] = DAY_KEYS[i];
  const [h1, b] = DAY_KEYS[i + 1];
  const k = h1 > h0 ? (h - h0) / (h1 - h0) : 0;
  const mood = lerpMood(MOODS[a], MOODS[b], k * k * (3 - 2 * k));
  const up = h >= 5.5 && h < 20;
  if (up) {
    const t = (h - 5.5) / 14.5;
    mood.sunAzimuth = 70 + t * 200;
    mood.sunElevation = 10 + 42 * Math.sin(Math.PI * t);
  } else {
    const t = ((h + 24 - 20) % 24) / 9.5;
    mood.sunAzimuth = 270 + t * 160;
    mood.sunElevation = 10 + 6 * Math.sin(Math.PI * t);
  }
  return mood;
};

/** The named mood an hour is closest to (for labels and tests). */
export const moodNameAtHour = (hour: number): MoodName => {
  const h = ((hour % 24) + 24) % 24;
  if (h >= 7.75 && h < 17.25) return 'day';
  if ((h >= 5.75 && h < 7.75) || (h >= 17.25 && h < 19.5)) return 'golden';
  return 'dusk';
};
