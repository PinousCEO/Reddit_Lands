import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';

/**
 * Orthographic diorama camera. Drag pans across the ground, right-drag /
 * two-finger twist rotates, wheel / pinch zooms. All motion is damped, and
 * focus moves are eased so selecting a building glides the view to it.
 */

export type CameraView = { target: THREE.Vector3; offset: THREE.Vector3; zoom: number };

export type CameraRig = {
  camera: THREE.OrthographicCamera;
  controls: OrbitControls;
  resize: (width: number, height: number) => void;
  update: (dt: number, subject?: THREE.Vector3 | null) => void;
  /** Glide to look at a world position. */
  focus: (target: THREE.Vector3, zoom?: number, seconds?: number) => void;
  track: (target: THREE.Vector3, zoom: number) => void;
  stopMove: () => void;
  captureView: () => CameraView;
  restoreView: (view: CameraView) => void;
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
  controls.maxZoom = 36;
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

  type Tween = {
    t: number; dur: number; fromTarget: THREE.Vector3; toTarget: THREE.Vector3; fromZoom: number; toZoom: number;
    tracking?: boolean; orbit?: { from: THREE.Vector3; to: THREE.Vector3 };
  };
  let tween: Tween | null = null;
  const limit = islandTiles * 0.48;
  const harborLimit = islandTiles / 2 + 12;
  let southLimit = harborLimit;
  let westLimit = -harborLimit;
  const next = new THREE.Vector3(), delta = new THREE.Vector3();

  const focus = (target: THREE.Vector3, zoom = 3.1, seconds = 1.15): Tween => {
    westLimit = Math.min(-harborLimit, controls.target.x, target.x - 2);
    southLimit = Math.max(harborLimit, controls.target.z, target.z + 3);
    tween = {
      t: 0,
      dur: seconds,
      fromTarget: controls.target.clone(),
      toTarget: target.clone(),
      fromZoom: camera.zoom,
      toZoom: zoom,
    };
    return tween;
  };

  const currentView = (): CameraView => ({
    target: controls.target.clone(), offset: camera.position.clone().sub(controls.target), zoom: camera.zoom,
  });
  // The view to come back to. While the camera is still gliding somewhere (Whole island, closing a follow or a
  // game), that is where it is going, not the half-way frame it happens to be in: a game opened mid-glide must
  // return to the wide view, not freeze at zoom 2.9. Following a walker has no fixed end, so it keeps the frame.
  const captureView = (): CameraView => {
    if (!tween || tween.tracking) return currentView();
    return {
      target: tween.toTarget.clone(),
      offset: tween.orbit ? tween.orbit.to.clone() : camera.position.clone().sub(controls.target),
      zoom: tween.toZoom,
    };
  };

  const update = (dt: number, subject?: THREE.Vector3 | null): void => {
    if (tween?.tracking && !subject) tween = null;
    if (tween) {
      tween.t = Math.min(1, tween.t + dt / tween.dur);
      const k = tween.tracking || tween.orbit ? 1 - (1 - tween.t) ** 3 : easeInOut(tween.t);
      // Zoom in log space so the move feels constant-speed.
      camera.zoom = Math.exp(Math.log(tween.fromZoom) + (Math.log(tween.toZoom) - Math.log(tween.fromZoom)) * k);
      if (tween.tracking && subject) {
        // Contract the original on-screen offset even as magnification grows and the subject walks.
        next.subVectors(tween.fromTarget, tween.toTarget).multiplyScalar((1 - k) * tween.fromZoom / camera.zoom).add(subject);
      } else next.lerpVectors(tween.fromTarget, tween.toTarget, k);
      if (tween.orbit) camera.position.lerpVectors(tween.orbit.from, tween.orbit.to, k).add(next);
      else camera.position.add(delta.subVectors(next, controls.target));
      controls.target.copy(next);
      camera.updateProjectionMatrix();
      if (tween.t >= 1) tween = null;
    } else if (subject) {
      camera.position.add(delta.subVectors(subject, controls.target));
      controls.target.copy(subject);
    }
    // Keep the view over the island.
    const t = controls.target;
    const cx = THREE.MathUtils.clamp(t.x, westLimit, limit);
    const cz = THREE.MathUtils.clamp(t.z, -limit, southLimit);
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
  // A tap on another walker must not snap the previous walker to center before release.
  const onPointerDown = (): void => { if (!tween?.tracking) cancel(); };
  dom.addEventListener('pointerdown', onPointerDown);
  dom.addEventListener('wheel', cancel, { passive: true });

  return {
    camera,
    controls,
    resize,
    update,
    focus,
    track: (target, zoom) => { focus(target, zoom, .36).tracking = true; },
    stopMove: cancel,
    captureView,
    restoreView: view => {
      const current = currentView();
      // Consume residual gesture damping so a twist just before closing cannot drift past the saved view.
      const damping = controls.enableDamping;
      controls.enableDamping = false;
      controls.update(0);
      controls.enableDamping = damping;
      controls.target.copy(current.target);
      camera.position.copy(current.offset).add(current.target);
      focus(view.target, view.zoom, .42).orbit = { from: current.offset, to: view.offset };
    },
    overview: (seconds = 1.2) => focus(home, 1, seconds),
    setCinematic: (on) => {
      controls.autoRotate = on;
    },
    setInteractive: (on) => {
      controls.enabled = on;
    },
    isMoving: () => tween !== null,
    dispose: () => {
      dom.removeEventListener('pointerdown', onPointerDown);
      dom.removeEventListener('wheel', cancel);
      controls.dispose();
    },
  };
};
