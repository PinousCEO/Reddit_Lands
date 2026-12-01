import * as THREE from 'three';
import { sharedUniforms } from '../shader/common';
import { createGlowMaterial, createObjectMaterial, getKitModel } from './objectRenderer';

/** Render real product geometry with the island's existing GPU context. A fixed pose travels with its card. */
export function mountShelfModels(body: HTMLElement, onError: () => void) {
  const scene = new THREE.Scene();
  const empty = new THREE.BufferGeometry();
  const solid = new THREE.Mesh(empty, createObjectMaterial());
  const glass = new THREE.Mesh(empty, createGlowMaterial({ value: .3 }));
  const sun = new THREE.DirectionalLight('#fff0d4', 2.6);
  sun.position.set(-3, 6, 4);
  scene.add(sun, new THREE.HemisphereLight('#d9e8ff', '#f0dcb4', 2), solid, glass);
  const camera = new THREE.OrthographicCamera(-1, 1, 1, -1, .01, 150);
  const center = new THREE.Vector3(), size = new THREE.Vector3();
  const pitch = .36, sin = Math.sin(.56), cos = Math.cos(.56);
  const eye = new THREE.Vector3(sin * Math.cos(pitch), Math.sin(pitch), cos * Math.cos(pitch));
  const target = new THREE.WebGLRenderTarget(1, 1, { samples: 4 });
  target.texture.colorSpace = THREE.SRGBColorSpace;
  const observed = new Set<HTMLCanvasElement>();
  const visible = new Set<HTMLCanvasElement>();
  const pending = new Set<HTMLCanvasElement>();
  let frame = 0, busy = false, active = true;
  let prepared = false;
  // Goods are put out together. Painting takes a frame or two each, and a shelf that fills one model
  // at a time looks like it is struggling: the stall shows them once everything in view is ready.
  const reveal = () => {
    if (!active || body.hasAttribute('data-models-ready')) return;
    body.setAttribute('data-models-ready', '');
    body.dispatchEvent(new Event('modelsready', { bubbles: true }));
  };
  let fallback = window.setTimeout(reveal, 1500);

  async function draw(canvas: HTMLCanvasElement, renderer: THREE.WebGLRenderer) {
    const id = canvas.dataset.asset!;
    const model = getKitModel(id);
    const box = model?.body.boundingBox;
    if (!model || !box || !canvas.clientWidth || !canvas.clientHeight) return;
    const ratio = Math.min(devicePixelRatio, 2, 512 / Math.max(canvas.clientWidth, canvas.clientHeight));
    const w = Math.max(1, Math.round(canvas.clientWidth * ratio));
    const h = Math.max(1, Math.round(canvas.clientHeight * ratio));
    const version = model.body.uuid;
    if (canvas.dataset.painted === version && canvas.width === w && canvas.height === h) return;

    solid.geometry = model.body;
    glass.visible = !!model.glow;
    glass.geometry = model.glow ?? empty;
    box.getCenter(center);
    box.getSize(size);
    camera.position.copy(eye).multiplyScalar(60).add(center);
    camera.lookAt(center);
    const modelWidth = size.x * cos + size.z * sin;
    const modelHeight = size.y * Math.cos(pitch) + (size.x * sin + size.z * cos) * Math.sin(pitch);
    const aspect = w / h;
    const half = Math.max(modelHeight, modelWidth / aspect, .01) * .54;
    const lift = (half - modelHeight / 2) * .86;
    camera.left = -half * aspect;
    camera.right = half * aspect;
    camera.top = half + lift;
    camera.bottom = -half + lift;
    camera.updateProjectionMatrix();

    target.setSize(w, h);
    if (!prepared) {
      // The driver can link both shop materials in the background while the stall is interactive.
      const beforeCompile = renderer.getRenderTarget();
      let compilation: Promise<THREE.Object3D>;
      try {
        renderer.setRenderTarget(target);
        compilation = renderer.compileAsync(scene, camera);
      } finally { renderer.setRenderTarget(beforeCompile); }
      await compilation;
      if (!active) return;
      prepared = true;
      if (!visible.has(canvas) || canvas.dataset.asset !== id) return;
    }
    const previousTarget = renderer.getRenderTarget();
    const previousColor = renderer.getClearColor(new THREE.Color());
    const previousAlpha = renderer.getClearAlpha();
    const spotlight = sharedUniforms.uSpotAmount.value;
    const pixels = new Uint8Array(w * h * 4);
    let readback: Promise<unknown>;
    try {
      renderer.setRenderTarget(target);
      renderer.setClearColor(0, 0);
      sharedUniforms.uSpotAmount.value = 0;
      renderer.clear();
      renderer.render(scene, camera);
      readback = renderer.readRenderTargetPixelsAsync(target, 0, 0, w, h, pixels);
    } finally {
      sharedUniforms.uSpotAmount.value = spotlight;
      renderer.setRenderTarget(previousTarget);
      renderer.setClearColor(previousColor, previousAlpha);
    }
    await readback;
    if (!active || !observed.has(canvas) || canvas.dataset.asset !== id) return;
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Missing shelf canvas context');
    // WebGL sends rows bottom-up. CSS flips the canvas without copying every row.
    ctx.putImageData(new ImageData(new Uint8ClampedArray(pixels.buffer), w, h), 0, 0);
    canvas.dataset.painted = version;
  }

  function schedule() {
    if (!active || frame || busy || !pending.size) return;
    frame = requestAnimationFrame(async () => {
      frame = 0;
      const renderer = window.__engine?.renderer;
      if (!renderer) { schedule(); return; }
      const canvas = pending.values().next().value;
      if (!canvas) return;
      pending.delete(canvas);
      busy = true;
      try { await draw(canvas, renderer); }
      catch { if (active) onError(); }
      finally {
        busy = false;
        if (active && !pending.size) reveal();
        if (active) schedule();
        else disposeResources();
      }
    });
  }

  const visibility = new IntersectionObserver(entries => {
    for (const entry of entries) {
      const canvas = entry.target as HTMLCanvasElement;
      if (entry.isIntersecting && observed.has(canvas)) {
        visible.add(canvas);
        pending.add(canvas);
      } else {
        visible.delete(canvas);
        pending.delete(canvas);
      }
    }
    schedule();
    // The next page of the shelf is painted before it is slid into view.
  }, { root: body, rootMargin: '0px 110% 0px 110%' });
  const resize = new ResizeObserver(entries => {
    for (const { target } of entries) {
      const canvas = target as HTMLCanvasElement;
      if (visible.has(canvas)) pending.add(canvas);
    }
    schedule();
  });
  function sync() {
    for (const canvas of observed) if (!body.contains(canvas)) {
      visibility.unobserve(canvas);
      resize.unobserve(canvas);
      observed.delete(canvas);
      visible.delete(canvas);
      pending.delete(canvas);
    }
    const fresh = [...body.querySelectorAll<HTMLCanvasElement>('.market-model-canvas')].some(canvas => !observed.has(canvas));
    if (fresh && ![...observed].some(canvas => canvas.dataset.painted)) {
      // A new shelf (another tab): it too is shown whole.
      body.removeAttribute('data-models-ready');
      window.clearTimeout(fallback);
      fallback = window.setTimeout(reveal, 1500);
    }
    for (const canvas of body.querySelectorAll<HTMLCanvasElement>('.market-model-canvas')) {
      if (!observed.has(canvas)) {
        observed.add(canvas);
        visibility.observe(canvas);
        resize.observe(canvas);
      } else if (visible.has(canvas)) pending.add(canvas);
    }
    schedule();
  }
  const changes = new MutationObserver(sync);
  changes.observe(body, { childList: true, subtree: true, attributes: true, attributeFilter: ['data-asset'] });
  sync();
  function disposeResources() {
    target.dispose();
    solid.material.dispose();
    glass.material.dispose();
    empty.dispose();
  }
  return () => {
    active = false;
    window.clearTimeout(fallback);
    changes.disconnect();
    resize.disconnect();
    visibility.disconnect();
    cancelAnimationFrame(frame);
    // An outstanding GPU fence or shader compile owns these resources until it settles.
    if (!busy) disposeResources();
  };
}
