/** Colors for other players' land: one stable color per owner, so neighbours can be told apart. */
const PALETTE = ['#e2806c', '#6fa8dc', '#b78ad6', '#e6b04a', '#58b7a8', '#e58bb0', '#8f9be0', '#d99152'];

export const ownerColor = (owner: string): string => {
  let h = 0;
  for (let i = 0; i < owner.length; i++) h = (h * 31 + owner.charCodeAt(i)) >>> 0;
  return PALETTE[h % PALETTE.length];
};

// Stable appraisal bands across islands. The legend and terrain share the same upper bounds.
export const landValueBands = (base: number) => [
  { max: base, color: '#64a4bd' },
  { max: Math.round(base * 1.1), color: '#5bc79e' },
  { max: Math.round(base * 1.3), color: '#eab467' },
  { max: Infinity, color: '#da8495' },
];
