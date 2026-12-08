import * as THREE from 'three';

type Slot = { body: THREE.InstancedMesh; glow: THREE.InstancedMesh | null; index: number };
type Layer = { original: THREE.InstancedMesh; depth: THREE.InstancedMesh; color: THREE.InstancedMesh<THREE.BufferGeometry, THREE.MeshStandardMaterial> };
type Fader = { layers: Layer[]; opacity: number; lastHit: number };

// Keep the material colour and the roofline legible through the entire transition.
const COVER_OPACITY = .54;
const WHITE = new THREE.Color(1, 1, 1);
const HIDDEN = new THREE.Color(-1, -1, -1);
const SAMPLES = [[0, .14], [0, -.12], [-.09, .02], [.09, .02]];

export function createSceneryFade(group: THREE.Group, slots: ReadonlyMap<string, Slot>,
  makeMaterial: (glass: boolean) => THREE.MeshStandardMaterial) {
  const active = new Map<Slot, Fader>();
  const depths = new Map<boolean, THREE.MeshStandardMaterial>();
  const first = slots.values().next().value;
  const probe = first && new THREE.Mesh(first.body.geometry, first.body.material);
  const hits: THREE.Intersection[] = [];
  const matrix = new THREE.Matrix4();
  const dir = new THREE.Vector3(), right = new THREE.Vector3(), up = new THREE.Vector3(), delta = new THREE.Vector3();
  const rays = SAMPLES.map(() => new THREE.Raycaster());
  let time = 0, nextCheck = 0;

  function layer(original: THREE.InstancedMesh, index: number, glass: boolean): Layer {
    // Only the colour pass of this instance moves out of clip space. Its normal shadow and pick geometry stay in place.
    original.setColorAt(index, HIDDEN);
    original.instanceColor!.needsUpdate = true;
    const make = (material: THREE.MeshStandardMaterial, order: number) => {
      const mesh = new THREE.InstancedMesh(original.geometry, material, 1);
      mesh.name = original.name;
      mesh.frustumCulled = false;
      mesh.renderOrder = order;
      group.add(mesh);
      return mesh;
    };
    let depthMaterial = depths.get(glass);
    if (!depthMaterial) {
      depthMaterial = makeMaterial(glass);
      depthMaterial.transparent = true;
      depthMaterial.colorWrite = false;
      depths.set(glass, depthMaterial);
    }
    // Find the nearest painted surface after opaque characters and water have drawn. Composite it once:
    // windows, walls and roof details must not each add another layer of opacity over the resident.
    const depth = make(depthMaterial, 2.1);
    const material = makeMaterial(glass);
    material.transparent = true;
    material.depthWrite = false;
    material.depthFunc = THREE.EqualDepth;
    const color = make(material, 2.2);
    color.receiveShadow = original.receiveShadow;
    return { original, depth, color };
  }

  function release(slot: Slot, fader: Fader) {
    for (const { original, depth, color } of fader.layers) {
      original.setColorAt(slot.index, WHITE);
      original.instanceColor!.needsUpdate = true;
      group.remove(depth, color);
      depth.dispose();
      color.dispose();
      color.material.dispose();
    }
    active.delete(slot);
  }

  function intersects(mesh: THREE.InstancedMesh, index: number) {
    if (!probe) return false;
    mesh.getMatrixAt(index, matrix);
    probe.matrixWorld.multiplyMatrices(mesh.matrixWorld, matrix);
    probe.geometry = mesh.geometry;
    probe.material = mesh.material;
    for (const ray of rays) {
      hits.length = 0;
      probe.raycast(ray, hits);
      if (hits.length) return true;
    }
    return false;
  }

  return {
    update(subject: THREE.Vector3 | null, camera: THREE.OrthographicCamera, dt: number) {
      time += dt;
      if (!subject) nextCheck = 0;
      else if (time >= nextCheck) {
        nextCheck = time + .09;
        camera.getWorldDirection(dir);
        right.setFromMatrixColumn(camera.matrixWorld, 0);
        up.setFromMatrixColumn(camera.matrixWorld, 1);
        const travel = delta.subVectors(subject, camera.position).dot(dir) - camera.near;
        for (let i = 0; i < rays.length; i++) {
          const ray = rays[i];
          ray.ray.direction.copy(dir);
          ray.ray.origin.copy(subject).addScaledVector(right, SAMPLES[i][0]).addScaledVector(up, SAMPLES[i][1]).addScaledVector(dir, -travel);
          ray.far = travel - .045;
        }
        for (const slot of slots.values()) {
          if (!intersects(slot.body, slot.index) && !(slot.glow && intersects(slot.glow, slot.index))) continue;
          let fader = active.get(slot);
          if (!fader) {
            const layers = [layer(slot.body, slot.index, false)];
            if (slot.glow) layers.push(layer(slot.glow, slot.index, true));
            fader = { layers, opacity: 1, lastHit: time };
            active.set(slot, fader);
          }
          fader.lastHit = time;
        }
      }
      for (const [slot, fader] of active) {
        const covered = subject && time - fader.lastHit < .16;
        fader.opacity = THREE.MathUtils.damp(fader.opacity, covered ? COVER_OPACITY : 1, covered ? 10 : 8, dt);
        if (!covered && fader.opacity > .995) { release(slot, fader); continue; }
        for (const { original, depth, color } of fader.layers) {
          color.material.opacity = fader.opacity;
          original.getMatrixAt(slot.index, matrix);
          for (const mesh of [depth, color]) {
            mesh.setMatrixAt(0, matrix);
            mesh.instanceMatrix.needsUpdate = true;
          }
        }
      }
    },
    dispose() {
      for (const [slot, fader] of active) release(slot, fader);
      for (const material of depths.values()) material.dispose();
    },
  };
}
