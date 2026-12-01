type Triple = [number, number, number];

/** Model-local coordinates in a unit box. Part size and rotation place it in the world. */
export type IndexedMesh = { vertices: Triple[]; faces: Triple[] };
export const MESH_LIMITS = { parts: 3, vertices: 48, faces: 96 } as const;

export const meshProperties = {
  vertices: {
    type: 'array', minItems: 3, maxItems: MESH_LIMITS.vertices,
    items: { type: 'array', minItems: 3, maxItems: 3, items: { type: 'number', minimum: -0.5, maximum: 0.5 } },
  },
  faces: {
    type: 'array', minItems: 1, maxItems: MESH_LIMITS.faces,
    items: { type: 'array', minItems: 3, maxItems: 3, items: { type: 'integer', minimum: 0, maximum: MESH_LIMITS.vertices - 1 } },
  },
} as const;

const isTriple = (value: unknown): value is Triple =>
  Array.isArray(value) && value.length === 3 && value.every(n => typeof n === 'number' && Number.isFinite(n));

const triangleAreaSquared = (a: Triple, b: Triple, c: Triple): number => {
  const ux = b[0] - a[0], uy = b[1] - a[1], uz = b[2] - a[2];
  const vx = c[0] - a[0], vy = c[1] - a[1], vz = c[2] - a[2];
  return (uy * vz - uz * vy) ** 2 + (uz * vx - ux * vz) ** 2 + (ux * vy - uy * vx) ** 2;
};

export const readMesh = (p: Record<string, unknown>): IndexedMesh | null => {
  if (!Array.isArray(p.vertices) || p.vertices.length < 3 || p.vertices.length > MESH_LIMITS.vertices ||
      !Array.isArray(p.faces) || p.faces.length < 1 || p.faces.length > MESH_LIMITS.faces) return null;
  const vertices: Triple[] = [];
  for (const vertex of p.vertices) {
    if (!isTriple(vertex) || vertex.some(n => Math.abs(n) > 0.5)) return null;
    vertices.push([...vertex]);
  }
  const faces: Triple[] = [], seen = new Set<string>();
  for (const face of p.faces) {
    if (!isTriple(face) || !face.every(i => Number.isInteger(i) && i >= 0 && i < vertices.length)) return null;
    const [a, b, c] = face;
    if (triangleAreaSquared(vertices[a], vertices[b], vertices[c]) < 1e-12) return null;
    const key = [...face].sort((i, j) => i - j).join(',');
    if (seen.has(key)) return null;
    seen.add(key);
    faces.push([...face]);
  }
  return { vertices, faces };
};
