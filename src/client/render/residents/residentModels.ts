import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import type { Outfit } from '../kit/chibiKit';
import { bendSeated } from './seatedPose';

const files = import.meta.glob<string>('../../art/residents/*.glb', { query: '?url&inline', import: 'default' });
const library = new Map<Outfit, Promise<THREE.BufferGeometry>>();

/** Share each complete citizen mesh and its foot poses across all crowds. */
export function residentModel(outfit: Outfit) {
  const cached = library.get(outfit);
  if (cached) return cached;
  const load = async () => {
    const url = await files[`../../art/residents/${outfit}.glb`]();
    const binary = atob(url.slice(url.indexOf(',') + 1));
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < bytes.length; i++) bytes[i] = binary.charCodeAt(i);
    const { scene } = await new GLTFLoader().parseAsync(bytes.buffer, '');
    const model = scene.children[0] as THREE.Mesh<THREE.BufferGeometry, THREE.MeshStandardMaterial>;
    const geometry = model.geometry;
    const dye = geometry.getAttribute('_dye'), color = geometry.getAttribute('color');
    // Fixed details retain their painted color. Cloth, hair and skin use the resident's palette.
    for (let i = 0; i < color.count; i++) if (dye.getX(i)) color.setXYZ(i, 1, 1, 1);
    model.material.dispose();
    // The angler is the one citizen who sits for long: give it a real hip and knee bend and a leg swing.
    if (outfit === 'angler') bendSeated(geometry);
    return geometry;
  };
  const pending = load().catch(error => { library.delete(outfit); throw error; });
  library.set(outfit, pending);
  return pending;
}

