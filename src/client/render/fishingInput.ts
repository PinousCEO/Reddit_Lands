import { MOUSE, TOUCH } from 'three';
import type { CameraRig } from './camera/cameraRig';

/** The modal owns input while the island's original camera keeps rendering the same scene. */
export function fishingInput(rig: CameraRig, surface: HTMLElement, tap: (point: { x: number; y: number }) => void) {
  const controls = rig.controls;
  const previous = { element: controls.domElement!, mouse: controls.mouseButtons, touches: controls.touches };
  controls.connect(surface);
  controls.mouseButtons = { LEFT: MOUSE.ROTATE, MIDDLE: MOUSE.DOLLY, RIGHT: MOUSE.ROTATE };
  controls.touches = { ONE: TOUCH.ROTATE, TWO: TOUCH.DOLLY_PAN };
  const fingers = new Set<number>();
  let candidate: { id: number; x: number; y: number } | null = null;
  const down = (e: PointerEvent) => {
    fingers.add(e.pointerId);
    candidate = fingers.size === 1 && e.isPrimary && e.button === 0 && !e.ctrlKey && !e.metaKey && !e.shiftKey
      ? { id: e.pointerId, x: e.clientX, y: e.clientY } : null;
  };
  const move = (e: PointerEvent) => {
    if (candidate?.id === e.pointerId && Math.hypot(e.clientX - candidate.x, e.clientY - candidate.y) > 6)
      candidate = null;
  };
  const cancel = (e: PointerEvent) => {
    fingers.delete(e.pointerId);
    candidate = null;
  };
  const up = (e: PointerEvent) => {
    move(e);
    const hit = candidate?.id === e.pointerId && fingers.size === 1;
    cancel(e);
    if (hit && document.elementFromPoint(e.clientX, e.clientY) === surface) tap({ x: e.clientX, y: e.clientY });
  };
  surface.addEventListener('pointerdown', down);
  surface.addEventListener('pointermove', move);
  surface.addEventListener('pointerup', up);
  surface.addEventListener('pointercancel', cancel);
  surface.addEventListener('lostpointercapture', cancel);
  controls.addEventListener('start', rig.stopMove);
  return () => {
    surface.removeEventListener('pointerdown', down);
    surface.removeEventListener('pointermove', move);
    surface.removeEventListener('pointerup', up);
    surface.removeEventListener('pointercancel', cancel);
    surface.removeEventListener('lostpointercapture', cancel);
    controls.removeEventListener('start', rig.stopMove);
    controls.mouseButtons = previous.mouse;
    controls.touches = previous.touches;
    controls.connect(previous.element);
  };
}
