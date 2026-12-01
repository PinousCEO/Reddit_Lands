import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { createGlowMaterial, createObjectMaterial, getKitModel } from './objectRenderer';

export function mountModel(host: HTMLElement, id: string, turn: { current: (radians: number) => void }) {
  const model = getKitModel(id);
  if (!model?.body.boundingBox) throw new Error('Missing model');
  const renderer = new THREE.WebGLRenderer({ alpha: true, antialias: true });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
  host.appendChild(renderer.domElement);
  const scene = new THREE.Scene();
  const body = createObjectMaterial();
  const glow = createGlowMaterial({ value: 0.3 });
  const group = new THREE.Group();
  group.add(new THREE.Mesh(model.body, body));
  if (model.glow) group.add(new THREE.Mesh(model.glow, glow));
  scene.add(group, new THREE.HemisphereLight('#fff4df', '#e2c8a2', 1.8));
  const sun = new THREE.DirectionalLight('#fff4de', 2.5);
  sun.position.set(-3, 6, 4);
  scene.add(sun);
  const bounds = model.body.boundingBox.getBoundingSphere(new THREE.Sphere());
  group.position.copy(bounds.center).negate();
  const camera = new THREE.PerspectiveCamera(34, 1, .01, Math.max(100, bounds.radius * 20));
  camera.position.set(.7, .65, 1).normalize();
  const controls = new OrbitControls(camera, renderer.domElement);
  controls.enablePan = controls.enableZoom = false;
  controls.maxPolarAngle = Math.PI * .49;
  controls.minPolarAngle = Math.PI * .09;
  const draw = () => renderer.render(scene, camera);
  controls.addEventListener('change', draw);
  const resize = () => {
    const { clientWidth: w, clientHeight: h } = host;
    if (!w || !h) return;
    renderer.setSize(w, h, false);
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
    const fov = Math.atan(Math.tan(THREE.MathUtils.degToRad(17)) * Math.min(1, camera.aspect));
    camera.position.setLength(Math.max(.1, bounds.radius) * 1.04 / Math.sin(fov));
    controls.update();
    draw();
  };
  const observer = new ResizeObserver(resize);
  observer.observe(host);
  resize();
  turn.current = radians => {
    camera.position.applyAxisAngle(new THREE.Vector3(0, 1, 0), radians);
    controls.update();
  };
  return () => {
    observer.disconnect();
    controls.dispose();
    body.dispose();
    glow.dispose();
    renderer.dispose();
    renderer.forceContextLoss();
    renderer.domElement.remove();
    turn.current = () => {};
  };
}
