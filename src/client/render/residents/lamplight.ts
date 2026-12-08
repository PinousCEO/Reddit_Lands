/** Street light spreads a few walkable steps from each lamp, stopping at water and walls. */
export function streetLight(size: number, blocked: Uint8Array, lamps: readonly number[], radius: number): Uint8Array {
  const light = new Uint8Array(blocked.length);
  let edge = [...new Set(lamps)];
  for (const cell of edge) light[cell] = 1;
  for (let step = 0; step < radius && edge.length; step++) {
    const next: number[] = [];
    for (const cell of edge) {
      const x = cell % size, z = Math.floor(cell / size);
      for (const [nx, nz] of [[x-1,z],[x+1,z],[x,z-1],[x,z+1]]) {
        if (nx < 0 || nz < 0 || nx >= size || nz >= size) continue;
        const at = nz * size + nx;
        if (blocked[at] || light[at]) continue;
        light[at] = 1;
        next.push(at);
      }
    }
    edge = next;
  }
  return light;
}
