export type QualityTier = 'low' | 'medium' | 'high';

export type QualitySettings = {
  tier: QualityTier;
  maxPixelRatio: number;
  /** Upper bound on rendered pixels (width x height), whatever the screen size. */
  pixelBudget: number;
  shadowMapSize: number;
  shadows: boolean;
  /** Grass tuft spacing in tiles (smaller = denser). */
  grassSpacing: number;
  flowers: number;
  terrainSubdivisions: number;
  fieldResolution: number;
  bloom: boolean;
  tiltShift: number;
  msaa: number;
};

export const QUALITY: Record<QualityTier, QualitySettings> = {
  low: {
    tier: 'low',
    maxPixelRatio: 1,
    pixelBudget: 1.0e6,
    shadowMapSize: 1024,
    shadows: true,
    grassSpacing: 0.3,
    flowers: 350,
    terrainSubdivisions: 3,
    fieldResolution: 6,
    bloom: false,
    tiltShift: 0,
    msaa: 0,
  },
  medium: {
    tier: 'medium',
    maxPixelRatio: 1.5,
    pixelBudget: 2.2e6,
    shadowMapSize: 2048,
    shadows: true,
    grassSpacing: 0.19,
    flowers: 900,
    terrainSubdivisions: 4,
    fieldResolution: 8,
    bloom: true,
    tiltShift: 0.8,
    msaa: 2,
  },
  high: {
    tier: 'high',
    maxPixelRatio: 2,
    pixelBudget: 4.2e6,
    shadowMapSize: 4096,
    shadows: true,
    grassSpacing: 0.125,
    flowers: 1800,
    terrainSubdivisions: 5,
    fieldResolution: 8,
    bloom: true,
    tiltShift: 1,
    msaa: 4,
  },
};

/** Conservative default: phones start at medium/low, desktops at high. */
export const detectQuality = (): QualityTier => {
  const forced = new URLSearchParams(window.location.search).get('quality');
  if (forced === 'low' || forced === 'medium' || forced === 'high') return forced;
  const gpu = gpuName().toLowerCase();
  // Software rasterizers (hardware acceleration off) cannot run the full look.
  if (/swiftshader|llvmpipe|software|basic render/.test(gpu)) return 'low';
  const coarse = window.matchMedia?.('(pointer: coarse)').matches ?? false;
  const cores = navigator.hardwareConcurrency ?? 4;
  const mem = (navigator as Navigator & { deviceMemory?: number }).deviceMemory ?? 4;
  if (coarse) return cores >= 8 && mem >= 6 ? 'medium' : 'low';
  if (/intel|uhd|iris|radeon\(tm\) graphics|vega/.test(gpu) && !/arc/.test(gpu)) return 'medium';
  return cores >= 6 ? 'high' : 'medium';
};

let cachedGpu: string | null = null;

/** Name of the graphics adapter the browser renders with ('' if unknown). */
export const gpuName = (): string => {
  if (cachedGpu !== null) return cachedGpu;
  cachedGpu = '';
  try {
    const gl = document.createElement('canvas').getContext('webgl2');
    const ext = gl?.getExtension('WEBGL_debug_renderer_info');
    if (gl && ext) cachedGpu = String(gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) ?? '');
    gl?.getExtension('WEBGL_lose_context')?.loseContext();
  } catch {
    cachedGpu = '';
  }
  return cachedGpu;
};
