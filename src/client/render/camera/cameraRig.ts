import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';

/**
 * Orthographic diorama camera. Drag pans across the ground, right-drag /
 * two-finger twist rotates, wheel / pinch zooms. All motion is damped, and
 * focus moves are eased so selecting a building glides the view to it.
 */

export type CameraRig = {
  camera: THREE.OrthographicCamera;
  controls: OrbitControls;
  resize: (width: number, height: number) => void;
  update: (dt: number) => void;
  /** Glide to look at a world position. */
  focus: (target: THREE.Vector3, zoom?: number, seconds?: number) => void;
  /** Frame the whole island. */
  overview: (seconds?: number) => void;
  setCinematic: (on: boolean) => void;
  setInteractive: (on: boolean) => void;
  isMoving: () => boolean;
  dispose: () => void;
};

const easeInOut = (t: number): number => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);

export const createCameraRig = (dom: HTMLElement, islandTiles: number): CameraRig => {
  const VIEW = islandTiles * 0.7;
  const camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0.1, 400);
  const DIST = 120;
  const azimuth = THREE.MathUtils.degToRad(38);
  const polar = THREE.MathUtils.degToRad(54);
  const home = new THREE.Vector3(0, 0.4, 1.2);
  camera.position.set(
    home.x + DIST * Math.sin(polar) * Math.sin(azimuth),
    home.y + DIST * Math.cos(polar),
    home.z + DIST * Math.sin(polar) * Math.cos(azimuth)
  );
  camera.lookAt(home);

  const controls = new OrbitControls(camera, dom);
  controls.target.copy(home);
  controls.enableDamping = true;
  controls.dampingFactor = 0.085;
  controls.screenSpacePanning = false;
  controls.minPolarAngle = THREE.MathUtils.degToRad(22);
  controls.maxPolarAngle = THREE.MathUtils.degToRad(74);
  controls.minZoom = 0.55;
  controls.maxZoom = 7;
  controls.zoomSpeed = 1.1;
  controls.rotateSpeed = 0.55;
  controls.panSpeed = 1.0;
  controls.zoomToCursor = true;
  controls.mouseButtons = { LEFT: THREE.MOUSE.PAN, MIDDLE: THREE.MOUSE.DOLLY, RIGHT: THREE.MOUSE.ROTATE };
  controls.touches = { ONE: THREE.TOUCH.PAN, TWO: THREE.TOUCH.DOLLY_ROTATE };
  controls.autoRotateSpeed = 0.55;

  let aspect = 1;
  const resize = (width: number, height: number): void => {
    aspect = width / Math.max(1, height);
    // Keep the island framed in both portrait and landscape.
    const halfH = aspect >= 1 ? VIEW / 2 : VIEW / 2 / Math.max(0.5, aspect * 0.98);
    camera.top = halfH;
    camera.bottom = -halfH;
    camera.left = -halfH * aspect;
    camera.right = halfH * aspect;
    camera.updateProjectionMatrix();
  };

  type Tween = { t: number; dur: number; fromTarget: THREE.Vector3; toTarget: THREE.Vector3; fromZoom: number; toZoom: number };
  let tween: Tween | null = null;
  const limit = islandTiles * 0.48;

  const focus = (target: THREE.Vector3, zoom = 3.1, seconds = 1.15): void => {
    tween = {
      t: 0,
      dur: seconds,
      fromTarget: controls.target.clone(),
      toTarget: target.clone(),
      fromZoom: camera.zoom,
      toZoom: zoom,
    };
  };

  const update = (dt: number): void => {
    if (tween) {
      tween.t = Math.min(1, tween.t + dt / tween.dur);
      const k = easeInOut(tween.t);
      const next = tween.fromTarget.clone().lerp(tween.toTarget, k);
      const delta = next.clone().sub(controls.target);
      controls.target.copy(next);
      camera.position.add(delta);
      // Zoom in log space so the move feels constant-speed.
      camera.zoom = Math.exp(Math.log(tween.fromZoom) + (Math.log(tween.toZoom) - Math.log(tween.fromZoom)) * k);
      camera.updateProjectionMatrix();
      if (tween.t >= 1) tween = null;
    }
    // Keep the view over the island.
    const t = controls.target;
    const cx = THREE.MathUtils.clamp(t.x, -limit, limit);
    const cz = THREE.MathUtils.clamp(t.z, -limit, limit);
    if (cx !== t.x || cz !== t.z) {
      camera.position.x += cx - t.x;
      camera.position.z += cz - t.z;
      t.x = cx;
      t.z = cz;
    }
    controls.update(dt);
  };

  const cancel = (): void => {
    tween = null;
  };
  dom.addEventListener('pointerdown', cancel);
  dom.addEventListener('wheel', cancel, { passive: true });

  return {
    camera,
    controls,
    resize,
    update,
    focus,
    overview: (seconds = 1.2) => focus(home, 1, seconds),
    setCinematic: (on) => {
      controls.autoRotate = on;
    },
    setInteractive: (on) => {
      controls.enabled = on;
    },
    isMoving: () => tween !== null,
    dispose: () => {
      dom.removeEventListener('pointerdown', cancel);
      dom.removeEventListener('wheel', cancel);
      controls.dispose();
    },
  };
};
