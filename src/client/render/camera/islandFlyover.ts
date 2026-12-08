import * as THREE from 'three';
import type { CameraRig } from './cameraRig';

/** One continuous crane shot over the island center into the player's orbit camera. */
export function islandFlyover(scene: THREE.Scene, rig: CameraRig, center: THREE.Vector3, lantern: THREE.Vector3 | undefined, done: () => void) {
  const { camera, controls } = rig;
  const home = controls.target.clone();
  const eye = camera.position.clone();
  const zoom = camera.zoom;
  const orbit = new THREE.Spherical().setFromVector3(eye.clone().sub(home));
  const heading = orbit.theta;
  const elevation = orbit.phi;
  const look = new THREE.Vector3();

  // A flock banks past the lens. Each wing has an elbow and a dark outer flight feather.
  const count = 7;
  const positions = new Float32Array(count * 15 * 3);
  const colors = new Float32Array(positions.length);
  const cream = new THREE.Color('#fff5dc'), slate = new THREE.Color('#405564');
  for (let i = 0; i < count * 15; i++) (i % 15 === 5 || i % 15 === 11 ? slate : cream).toArray(colors, i * 3);
  const geometry = new THREE.BufferGeometry();
  const attribute = new THREE.BufferAttribute(positions, 3).setUsage(THREE.DynamicDrawUsage);
  geometry.setAttribute('position', attribute);
  geometry.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  const material = new THREE.MeshBasicMaterial({ vertexColors: true, side: THREE.DoubleSide });
  const flock = new THREE.Mesh(geometry, material);
  flock.frustumCulled = false;
  scene.add(flock);
  // Translucent, tapered light in world space, occluded by the tower and trees.
  const beamGeometry = new THREE.CylinderGeometry(1.05, .12, 11, 24, 1, true);
  const beamColors = [];
  for (let i = 0; i < beamGeometry.attributes.position.count; i++) {
    const far = beamGeometry.attributes.position.getY(i) > 0;
    beamColors.push(1, .74, .32, far ? 0 : .38);
  }
  beamGeometry.setAttribute('color', new THREE.Float32BufferAttribute(beamColors, 4));
  beamGeometry.translate(0, 5.5, 0).rotateZ(-Math.PI / 2);
  const glow = new THREE.MeshBasicMaterial({ vertexColors: true, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending });
  const beam = new THREE.Mesh(beamGeometry, glow);
  if (lantern) { beam.position.copy(lantern); scene.add(beam); }
  let start: number | undefined;
  const duration = 3900;
  function update(now: number) {
    start ??= now;
    const t = Math.min(1, (now - start) / duration);
    const ease = t * t * (3 - 2 * t);
    beam.rotation.y = -2.45 + t * 4.1;
    glow.opacity = 1 - ease;
    look.lerpVectors(center, home, ease);
    orbit.theta = heading - (1 - ease) * 1.12;
    orbit.phi = elevation + (1 - ease) * .34;
    camera.position.setFromSpherical(orbit).add(look);
    controls.target.copy(look);
    camera.lookAt(look);
    camera.zoom = zoom * Math.exp((1 - ease) * Math.log(3.25));
    camera.updateProjectionMatrix();
    for (let i = 0; i < count; i++) {
      const rank = Math.ceil(i / 2);
      const x = center.x - 7 + 22 * t - rank * .94;
      const z = center.z + 3.2 - 4 * t + (i % 2 ? -1 : 1) * rank * .76;
      const y = center.y + 1.6 + .24 * Math.sin(7 * t + i);
      let v = i * 15;
      const point = (dx: number, dy: number, dz: number) => attribute.setXYZ(v++, x + dx, y + dy, z + dz);
      const flap = Math.sin(t * 23 + i * 1.45);
      for (const side of [-1, 1]) {
        point(.16,0,0); point(-.16,0,0); point(.04,.16 + flap * .19,side * .57);
        point(-.16,0,0); point(.04,.16 + flap * .19,side * .57); point(-.25,flap * .43,side * .95);
      }
      point(.32,.045,0); point(-.24,0,-.095); point(-.24,0,.095);
    }
    attribute.needsUpdate = true;
    if (t === 1) done();
  }
  function dispose() {
    scene.remove(flock, beam);
    beamGeometry.dispose();
    glow.dispose();
    geometry.dispose();
    material.dispose();
    controls.target.copy(home);
    camera.position.copy(eye);
    camera.lookAt(home);
    camera.zoom = zoom;
    camera.updateProjectionMatrix();
  }
  return { update, dispose };
}
