import * as THREE from 'three';
import { chibiLook, OUTFITS, type Look, type Outfit } from '../kit/chibiKit';
import { residentModel } from './residentModels';

const steps = 8;

function batch(source: THREE.BufferGeometry, material: THREE.MeshStandardMaterial, capacity: number) {
  const geometry = source.clone();
  // One RGB24 word per swatch. Two attribute slots leave room for the instance
  // matrix and ANGLE's instance ID on GPUs with 16 vertex attributes.
  const firstDyes = new THREE.InstancedBufferAttribute(new Uint32Array(capacity * 4), 4);
  const lastDyes = new THREE.InstancedBufferAttribute(new Uint32Array(capacity * 3), 3);
  geometry.setAttribute('firstDyes', firstDyes);
  geometry.setAttribute('lastDyes', lastDyes);
  const mesh = new THREE.InstancedMesh(geometry, material, capacity);
  mesh.castShadow = mesh.receiveShadow = true;
  mesh.frustumCulled = false;
  mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  const pose = geometry.morphAttributes.position ? new THREE.Mesh(geometry, material) : null;
  // Three sizes the per-instance pose texture from the visible count on first use.
  if (pose) mesh.setMorphAt(0, pose);
  mesh.count = 0;
  const assigned: Look[] = [];
  mesh.userData.characters = assigned;
  function put(matrix: THREE.Matrix4, look: Look) {
    const index = mesh.count++;
    mesh.setMatrixAt(index, matrix);
    if (assigned[index] !== look) {
      assigned[index] = look;
      const [shirt, hat, band, skin, hair, shorts, stripe] = look.colors.map(hex => Number.parseInt(hex.slice(1), 16));
      firstDyes.setXYZW(index, shirt, hat, band, skin);
      lastDyes.setXYZ(index, hair, shorts, stripe);
      firstDyes.needsUpdate = true;
      lastDyes.needsUpdate = true;
    }
    return index;
  }
  return { mesh, pose, put };
}

/** Each coat, hairstyle and hat belongs to a complete instanced playing piece. */
export function chibiCrowd(group: THREE.Object3D, walkers: number, staff: number, outfits: readonly Outfit[] = OUTFITS) {
  const material = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: .72 });
  material.onBeforeCompile = shader => {
    shader.vertexShader = `
      attribute float _dye;
      attribute highp uvec4 firstDyes;
      attribute highp uvec3 lastDyes;
      #include <colorspace_pars_fragment>
      uint residentDye(int region) {
        switch (region) {
          case 1: return firstDyes.x;
          case 2: return firstDyes.y;
          case 3: return firstDyes.z;
          case 4: return firstDyes.w;
          case 5: return lastDyes.x;
          case 6: return lastDyes.y;
          default: return lastDyes.z;
        }
      }
    ` + shader.vertexShader.replace('#include <color_vertex>', `
        #include <color_vertex>
        if (_dye > 0.0) {
          uint rgb = residentDye(int(_dye));
          uvec3 channels = uvec3(rgb >> 16u, (rgb >> 8u) & 255u, rgb & 255u);
          vColor.rgb *= sRGBTransferEOTF(vec4(vec3(channels) / 255.0, 1.0)).rgb;
        }
      `);
  };
  let disposed = false;
  const batches = new Map<Outfit, ReturnType<typeof batch>>();
  const ready = Promise.all(outfits.map(async outfit => {
    const capacity = outfit === 'staff' ? staff : walkers;
    if (capacity <= 0) return;
    const geometry = await residentModel(outfit);
    if (disposed) return;
    const b = batch(geometry, material, capacity);
    b.mesh.name = 'chibi-' + outfit;
    batches.set(outfit, b);
    group.add(b.mesh);
  })).then(() => undefined);
  const root = new THREE.Object3D();
  /**
   * Place one citizen. A seated angler can also lean forward (pitch, radians) and swing its legs
   * (swing, -1..1: the left shin forward and the right one back).
   */
  function draw(look: Look, x: number, y: number, z: number, yaw: number, phase: number | null, sit = false, stride = 1, pitch = 0, swing = 0) {
    const body = batches.get(look.outfit);
    if (!body?.pose) return;
    const weights = body.pose.morphTargetInfluences!;
    const walking = phase !== null && !sit && look.outfit !== 'angler' && weights.length > 1;
    const roll = walking ? .028 * Math.cos(phase) * stride : 0;
    root.rotation.set(pitch, yaw, roll, 'YXZ');
    root.position.set(x, y + look.scale * .165 * Math.abs(Math.sin(roll)), z);
    root.scale.setScalar(look.scale);
    root.updateMatrix();
    const i = body.put(root.matrix, look);

    weights.fill(0);
    if (sit) weights[weights.length - 1] = 1;
    if (sit && look.outfit === 'angler' && weights.length > 1) weights[weights.length - 2] = swing;
    else if (walking) {
      const frame = THREE.MathUtils.euclideanModulo(phase / (2 * Math.PI), 1) * steps;
      const current = Math.floor(frame), mix = frame - current;
      weights[current] = (1 - mix) * stride;
      weights[(current + 1) % steps] = mix * stride;
    }
    body.mesh.setMorphAt(i, body.pose);
  }
  function reset() { for (const { mesh } of batches.values()) mesh.count = 0; }
  function upload() {
    for (const { mesh } of batches.values()) {
      if (!mesh.count) continue;
      mesh.instanceMatrix.clearUpdateRanges();
      mesh.instanceMatrix.addUpdateRange(0, mesh.count * 16);
      mesh.instanceMatrix.needsUpdate = true;
      if (mesh.morphTexture) mesh.morphTexture.needsUpdate = true;
    }
  }
  function dispose() {
    disposed = true;
    for (const { mesh } of batches.values()) {
      group.remove(mesh);
      mesh.dispose();
      mesh.geometry.dispose();
    }
    batches.clear();
    material.dispose();
  }
  return { ready, reset, draw, upload, dispose };
}

export function seatFerryPassengers(ferry: THREE.Object3D) {
  const seats = new THREE.Group();
  seats.name = 'deck-passengers';
  seats.scale.setScalar(.57);
  ferry.add(seats);
  const crowd = chibiCrowd(seats, 6, 0);
  void crowd.ready.then(() => {
    for (const side of [-1, 1]) for (let i = 0; i < 3; i++) {
      const look: Look = { ...chibiLook(37, i + (side < 0 ? 3 : 0)), role: 'passenger', scale: .37 };
      crowd.draw(look, .12 + i * .28, .655, side * .27, side > 0 ? 0 : Math.PI, null, true);
    }
    crowd.upload();
  });
  return () => { crowd.dispose(); ferry.remove(seats); };
}

