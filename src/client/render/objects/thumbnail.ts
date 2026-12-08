import * as THREE from 'three';
import { sharedUniforms } from '../shader/common';
import { createGlowMaterial, createObjectMaterial, getKitModel } from './objectRenderer';
import { chibiLook } from '../kit/chibiKit';
import { chibiCrowd } from '../residents/chibiCrowd';

/**
 * Renders catalog thumbnails from the real kit models with the real object
 * material, so the palette always shows exactly what will be placed —
 * including blueprints generated later. Uses the game's own WebGL context
 * (an offscreen render target), so no second context is created.
 */

export type Thumbnailer = {
  /** PNG data URL with a transparent background, or null for unknown assets. */
  render: (assetId: string, px?: number) => string | null;
  resident: (seed: number, id: number, staff: boolean) => Promise<string | null>;
  dispose: () => void;
};

export const createThumbnailer = (renderer: THREE.WebGLRenderer): Thumbnailer => {
  const scene = new THREE.Scene();
  const sun = new THREE.DirectionalLight('#fff0d4', 2.6);
  sun.position.set(-3, 6, 4);
  const hemi = new THREE.HemisphereLight('#d9e8ff', '#f0dcb4', 2.0);
  scene.add(sun, hemi);
  const objectMat = createObjectMaterial();
  const glow = { value: 0.3 };
  const glowMat = createGlowMaterial(glow);
  const empty = new THREE.BufferGeometry();
  const body = new THREE.Mesh(empty, objectMat);
  const panes = new THREE.Mesh(empty, glowMat);
  scene.add(body, panes);

  const camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0.1, 100);
  const azimuth = THREE.MathUtils.degToRad(38);
  const polar = THREE.MathUtils.degToRad(56);
  const viewDir = new THREE.Vector3(Math.sin(polar) * Math.sin(azimuth), Math.cos(polar), Math.sin(polar) * Math.cos(azimuth));

  const SS = 2; // supersampling factor
  let target: THREE.WebGLRenderTarget | null = null;
  const canvas = document.createElement('canvas');
  const big = document.createElement('canvas');
  const cache = new Map<string, { geometry: string; url: string }>();
  const corner = new THREE.Vector3();
  const right = new THREE.Vector3();
  const upv = new THREE.Vector3();
  const portraits = new Map<string, string>();
  let booth: ReturnType<typeof chibiCrowd> | null = null;
  let disposed = false;
  const portraitScene = new THREE.Scene();
  portraitScene.add(sun.clone(), hemi.clone());
  const portraitCamera = new THREE.OrthographicCamera(-.58, .58, .58, -.58, .1, 12);
  portraitCamera.position.set(.46, 1.10, 4);
  portraitCamera.lookAt(0, .53, 0);

  const render = (assetId: string, px = 128): string | null => {
    const key = `${assetId}@${px}`;
    const model = getKitModel(assetId);
    if (!model || !model.body.boundingBox) return null;
    const hit = cache.get(key);
    if (hit?.geometry === model.body.uuid) return hit.url;
    body.geometry = model.body;
    panes.geometry = model.glow ?? empty;
    panes.visible = model.glow !== null;

    // Frame the model: project its bounding box onto the camera plane.
    const box = model.body.boundingBox;
    const center = box.getCenter(new THREE.Vector3());
    camera.position.copy(center).addScaledVector(viewDir, 30);
    camera.lookAt(center);
    camera.updateMatrixWorld();
    right.setFromMatrixColumn(camera.matrixWorld, 0);
    upv.setFromMatrixColumn(camera.matrixWorld, 1);
    let halfW = 0;
    let halfH = 0;
    for (let i = 0; i < 8; i++) {
      corner.set(i & 1 ? box.max.x : box.min.x, i & 2 ? box.max.y : box.min.y, i & 4 ? box.max.z : box.min.z).sub(center);
      halfW = Math.max(halfW, Math.abs(corner.dot(right)));
      halfH = Math.max(halfH, Math.abs(corner.dot(upv)));
    }
    const half = Math.max(halfW, halfH) * 1.08;
    camera.left = -half;
    camera.right = half;
    camera.top = half;
    camera.bottom = -half;
    camera.updateProjectionMatrix();

    const url = capture(scene, camera, px);
    if (url) cache.set(key, { geometry: model.body.uuid, url });
    return url;
  };

  const capture = (subject: THREE.Scene, view: THREE.Camera, px: number): string | null => {
    const size = px * SS;
    if (!target || target.width !== size) {
      target?.dispose();
      target = new THREE.WebGLRenderTarget(size, size, { depthBuffer: true });
      target.texture.colorSpace = THREE.SRGBColorSpace;
    }
    const prevTarget = renderer.getRenderTarget();
    const prevColor = renderer.getClearColor(new THREE.Color());
    const prevAlpha = renderer.getClearAlpha();
    const shadowUpdate = renderer.shadowMap.needsUpdate;
    const spot = sharedUniforms.uSpotAmount.value;
    const pixels = new Uint8Array(size * size * 4);
    try {
      renderer.setRenderTarget(target);
      renderer.setClearColor(0x000000, 0);
      renderer.clear();
      sharedUniforms.uSpotAmount.value = 0;
      renderer.render(subject, view);
      renderer.readRenderTargetPixels(target, 0, 0, size, size, pixels);
    } finally {
      renderer.setRenderTarget(prevTarget);
      renderer.setClearColor(prevColor, prevAlpha);
      renderer.shadowMap.needsUpdate = shadowUpdate;
      sharedUniforms.uSpotAmount.value = spot;
    }

    // WebGL rows are bottom-up: flip while copying, then downsample for smooth edges.
    big.width = big.height = size;
    const bctx = big.getContext('2d');
    canvas.width = canvas.height = px;
    const ctx = canvas.getContext('2d');
    if (!bctx || !ctx) return null;
    const image = bctx.createImageData(size, size);
    for (let y = 0; y < size; y++) {
      const src = (size - 1 - y) * size * 4;
      image.data.set(pixels.subarray(src, src + size * 4), y * size * 4);
    }
    bctx.putImageData(image, 0, 0);
    ctx.clearRect(0, 0, px, px);
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(big, 0, 0, px, px);
    return canvas.toDataURL('image/png');
  };

  return {
    render,
    resident: async (seed, id, staff) => {
      if (disposed) return null;
      const look = chibiLook(seed, id, staff);
      const key = [look.outfit, ...look.colors].join('/');
      const cached = portraits.get(key);
      if (cached) return cached;
      booth ??= chibiCrowd(portraitScene, 1, 1);
      await booth.ready;
      if (disposed) return null;
      booth.reset();
      // One full-length sitting for the same model and paint used on the street.
      booth.draw({ ...look, scale: 1 }, 0, 0, 0, -.24, null);
      booth.upload();
      const url = capture(portraitScene, portraitCamera, 192);
      if (url) {
        if (portraits.size >= 96) portraits.delete(portraits.keys().next().value!);
        portraits.set(key, url);
      }
      return url;
    },
    dispose: () => {
      disposed = true;
      booth?.dispose();
      portraits.clear();
      target?.dispose();
      objectMat.dispose();
      glowMat.dispose();
      empty.dispose();
      cache.clear();
    },
  };
};
