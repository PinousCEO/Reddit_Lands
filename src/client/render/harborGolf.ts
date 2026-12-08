import * as T from 'three';
import type { Engine } from './Engine';
import { golfMooring } from './harborSites';
import { GeoBuilder, rbox, xf, cyl } from './kit/builder';
import { sharedUniforms } from './shader/common';
import {
  golfLevel,
  golfPrizes,
  halfLength as dz,
  halfWidth as dx,
  ballRadius,
  cupRadius,
  type GolfPoint,
} from '../../shared/world/harborGolf';

const turf = 0.61;
// Seen from its long side the deck, green and umbrella span 13.4 x 7.3 world units on screen, centred
// 0.67 above the aim point (measured in the browser). Frame that box with a little margin.
const SIDE_WIDTH = 13.8,
  SIDE_HEIGHT = 7.6,
  SIDE_LIFT = 0.67;
const colors = ['#cf6658', '#487c92', '#d6974b'];
function pennantFace(level: number, mirrored: boolean) {
  const canvas = document.createElement('canvas');
  canvas.width = 512;
  canvas.height = 176;
  const texture = new T.CanvasTexture(canvas);
  texture.colorSpace = T.SRGBColorSpace;
  const c = canvas.getContext('2d')!;
  c.clearRect(0, 0, 512, 176);
  c.beginPath();
  c.moveTo(1, 4);
  c.quadraticCurveTo(110, -4, 244, 12);
  c.lineTo(508, 27);
  c.lineTo(474, 86);
  c.lineTo(508, 146);
  c.quadraticCurveTo(408, 157, 249, 147);
  c.quadraticCurveTo(100, 132, 1, 170);
  c.closePath();
  c.fillStyle = colors[(level - 1) % colors.length];
  c.fill();
  c.strokeStyle = '#ffdea5';
  c.lineWidth = 8;
  c.stroke();
  c.fillStyle = '#fff4d8';
  c.textBaseline = 'middle';
  c.textAlign = 'center';
  c.font = 'bold 100px Georgia';
  // The back of the cloth is seen through: its number is printed mirrored so it reads the right way round.
  c.save();
  if (mirrored) {
    c.translate(470, 0);
    c.scale(-1, 1);
  }
  c.fillText(String(level).padStart(2, '0'), 235, 79, 414);
  c.restore();
  texture.needsUpdate = true;
  return texture;
}
function pennant(level: number) {
  const front = pennantFace(level, false),
    back = pennantFace(level, true);
  const material = new T.MeshBasicMaterial({ map: front, side: T.DoubleSide, transparent: true, forceSinglePass: true, alphaTest: 0.18 });
  material.onBeforeCompile = (shader) => {
    shader.uniforms.backMap = { value: back };
    shader.fragmentShader = shader.fragmentShader
      .replace('void main() {', 'uniform sampler2D backMap;\nvoid main() {')
      .replace(
        '#include <map_fragment>',
        '#ifdef USE_MAP\n  diffuseColor *= gl_FrontFacing ? texture2D(map, vMapUv) : texture2D(backMap, vMapUv);\n#endif'
      );
  };
  material.customProgramCacheKey = () => 'golf-pennant';
  const mesh = new T.Mesh(new T.PlaneGeometry(1.35, 0.49, 12, 1), material);
  const pos = mesh.geometry.attributes.position;
  for (let i = 0; i < pos.count; i++) pos.setZ(i, 0.034 * Math.sin(6 * pos.getX(i)));
  mesh.name = 'golf-flag';
  return {
    mesh,
    dispose() {
      front.dispose();
      back.dispose();
      mesh.geometry.dispose();
      material.dispose();
    },
  };
}

/**
 * The sea laps at the floating deck: a broken foam line hugs every edge that meets the water,
 * small wavelets push off the hull, and the water darkens where the boards sit in it.
 */
function deckFoam(rects: [number, number, number, number][]) {
  const reach = 1.6;
  let x0 = Infinity, x1 = -Infinity, z0 = Infinity, z1 = -Infinity;
  for (const [cx, cz, hx, hz] of rects) {
    x0 = Math.min(x0, cx - hx - reach); x1 = Math.max(x1, cx + hx + reach);
    z0 = Math.min(z0, cz - hz - reach); z1 = Math.max(z1, cz + hz + reach);
  }
  const geometry = new T.PlaneGeometry(x1 - x0, z1 - z0).rotateX(-Math.PI / 2).translate((x0 + x1) / 2, 0, (z0 + z1) / 2);
  const material = new T.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    uniforms: {
      uTime: sharedUniforms.uTime,
      uRects: { value: Array.from({ length: 4 }, (_, i) => new T.Vector4(...(rects[i] ?? [0, 0, -1, -1]))) },
    },
    vertexShader: /* glsl */ `
      varying vec2 vP;
      void main() {
        vP = position.xz;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }`,
    fragmentShader: /* glsl */ `
      uniform float uTime;
      uniform vec4 uRects[4];
      varying vec2 vP;
      float box(vec2 p, vec2 b) { vec2 d = abs(p) - b; return length(max(d, 0.0)) + min(max(d.x, d.y), 0.0); }
      float hash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
      float noise(vec2 p) {
        vec2 i = floor(p), f = fract(p), u = f * f * (3.0 - 2.0 * f);
        return mix(mix(hash(i), hash(i + vec2(1, 0)), u.x), mix(hash(i + vec2(0, 1)), hash(i + vec2(1, 1)), u.x), u.y);
      }
      void main() {
        float d = 1e3;
        for (int i = 0; i < 4; i++) {
          if (uRects[i].z < 0.0) continue;
          d = min(d, box(vP - uRects[i].xy, uRects[i].zw) - 0.05);
        }
        if (d < -0.01) discard;
        float n = noise(vP * 2.6 + vec2(uTime * 0.31, -uTime * 0.23));
        float fine = noise(vP * 9.0 + vec2(-uTime * 0.7, uTime * 0.5));
        // The line where water slaps the boards swells and pulls back.
        float lap = 0.17 + 0.08 * sin(uTime * 1.9 + vP.x * 1.7 + vP.y * 1.3) + n * 0.1;
        float edge = (1.0 - smoothstep(lap * 0.55, lap, d)) * (0.62 + 0.38 * smoothstep(0.25, 0.7, fine));
        // Loose bubbles just past the line.
        float bubbles = smoothstep(0.7, 0.9, fine) * (1.0 - smoothstep(lap, lap + 0.24, d));
        // Wavelets pushed off the hull travel outward and fade.
        float wave = sin(d * 9.0 - uTime * 2.2 + n * 3.5);
        float rings = smoothstep(0.74, 0.98, wave) * exp(-d * 1.7) * smoothstep(0.14, 0.32, d) * (0.55 + 0.45 * n);
        float foamA = clamp(max(edge, bubbles * 0.9) + rings * 0.6, 0.0, 1.0);
        // Shallow light around the hull: the sea turns a brighter aqua where it meets the boards.
        float glowA = exp(-max(d, 0.0) * 3.0) * 0.4;
        float a = foamA + glowA * (1.0 - foamA);
        vec3 col = (vec3(0.96, 0.99, 0.97) * foamA + vec3(0.42, 0.84, 0.78) * glowA * (1.0 - foamA)) / max(a, 1e-4);
        float fade = smoothstep(${reach.toFixed(2)}, ${(reach * 0.55).toFixed(2)}, d);
        gl_FragColor = vec4(col, a * fade);
      }`,
  });
  const mesh = new T.Mesh(geometry, material);
  mesh.name = 'golf-foam';
  mesh.position.y = 0.012;
  mesh.renderOrder = 3;
  return { mesh, dispose() { geometry.dispose(); material.dispose(); } };
}
/** A soft round shade under the ball, drawn once. The ball is not in the island's cached shadow map. */
function softShade() {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 64;
  const c = canvas.getContext('2d')!;
  const g = c.createRadialGradient(32, 32, 2, 32, 32, 31);
  g.addColorStop(0, 'rgba(255,255,255,1)');
  g.addColorStop(0.45, 'rgba(255,255,255,0.55)');
  g.addColorStop(1, 'rgba(255,255,255,0)');
  c.fillStyle = g;
  c.fillRect(0, 0, 64, 64);
  return new T.CanvasTexture(canvas);
}
export function harborCourse(engine: Engine, w: number) {
  const root = new T.Group();
  root.name = 'harbor-mini-golf';
  const mooring = golfMooring(w);
  root.position.set(mooring.x, 0, mooring.z);
  root.rotation.y = -Math.PI / 2;
  function pieces() {
    const build = new GeoBuilder();
    const box = (w: number, h: number, d: number, x: number, y: number, z: number, color: string, r = 0.018) =>
      build.add(rbox(w, h, d, r, 1), color, xf(x, y, z));
    const round = (radius: number, height: number, x: number, y: number, z: number, color: string) =>
      build.add(cyl(radius, radius, height, 16), color, xf(x, y, z));
    return { build, box, round };
  }
  function paintedDeck(builder: GeoBuilder) {
    const mesh = new T.Mesh(builder.build(), new T.MeshStandardMaterial({ vertexColors: true, roughness: .81 }));
    mesh.receiveShadow = mesh.castShadow = true;
    return mesh;
  }
  const terrace = (() => {
    const { build, box, round } = pieces();
    // A flower seller's jetty beside the tee, with a canvas sunshade and a wooden club rack.
    const jetty = -3.42;
    for (let j = 0; j < 14; j++)
      box(1.88, 0.17, 0.18, jetty, 0.38, 1.12 + j * 0.195, j % 3 ? '#c9a77e' : '#b99670');
    for (const xx of [-0.81, 0.81])
      for (const zz of [1.13, 3.66]) round(0.075, 0.89, jetty + xx, 0.2, zz, '#80674e');
    round(0.034, 1.8, jetty, 0.45 + 0.9, 1.94, '#b78955');
    // Alternating sewn panels, softly scalloped at the hem.
    for (let k = 0; k < 10; k++) {
      const start = (k * Math.PI) / 5,
        end = ((k + 1) * Math.PI) / 5;
      const canopy = new T.LatheGeometry(
        [
          new T.Vector2(0.88, 1.94),
          new T.Vector2(0.9, 2.02),
          new T.Vector2(0.65, 2.17),
          new T.Vector2(0.22, 2.24),
          new T.Vector2(0.012, 2.27),
        ],
        4,
        start,
        end - start
      );
      build.add(canopy, k % 2 ? '#e18a72' : '#ffdfaa', xf(jetty, 0, 1.94));
    }
    round(0.45, 0.07, jetty, 0.91, 1.94, '#daa977');
    for (const xx of [-0.58, 0.58]) {
      round(0.2, 0.08, jetty + xx, 0.71, 2.19, '#75a59c');
      round(0.045, 0.25, jetty + xx, 0.56, 2.19, '#98774f');
    }
    box(1.53, 0.29, 0.34, jetty, 0.65, 3.39, '#84a69a', 0.04);
    for (let k = 0; k < 16; k++) {
      const x = jetty - 0.65 + (1.3 * k) / 15,
        z = 3.39 + 0.09 * Math.sin(k * 3.2),
        y = 0.81 + 0.07 * Math.cos(k * 4);
      build.add(new T.IcosahedronGeometry(0.11, 0), '#7d9c68', xf(x, y, z, 0, k, 0, 1, 0.78, 1));
      for (let m = 0; m < 5; m++)
        build.add(
          new T.SphereGeometry(0.035, 6, 4),
          '#fff2c6',
          xf(x + 0.034 * Math.cos(m * 1.257), y + 0.105, z + 0.034 * Math.sin(m * 1.257), 0, 0, 0, 1, 0.55, 1)
        );
      round(0.028, 0.032, x, y + 0.126, z, '#daae53');
    }
    box(0.6, 0.25, 0.35, jetty - 0.52, 0.61, 2.87, '#91694e');
    for (let k = 0; k < 3; k++) {
      round(0.019, 0.58, jetty - 0.73 + 0.15 * k, 1.0, 2.87, '#b6bfc1');
      box(0.12, 0.052, 0.08, jetty - 0.7 + 0.15 * k, 1.28, 2.87, '#3e5c54');
    }
    return paintedDeck(build);
  })();
  root.add(terrace);
  const leaveTerrace = engine.registerActivityMesh(terrace, 'golf');
  function makeGreen(level: number) {
    const { build, box, round } = pieces();
    const hole = golfLevel(level);
    const palette = (level - 1) % colors.length;
    const split = !!hole.bridge;
    const spans = split
      ? [
          [-dz, -0.58],
          [0.58, dz],
        ]
      : [[-dz, dz]];
    // Water meets the hull of each deck half and the flower seller's jetty (x 3.42 to the west, z 1.03 to 3.75).
    const hulls: [number, number, number, number][] = [[-3.42, 2.39, 0.94, 1.36]];
    for (const [start, finish] of spans) {
      const mid = (start + finish) / 2,
        len = finish - start;
      const outer = split ? Math.sign(mid) * 0.18 : 0;
      hulls.push([0, mid + outer, 2.48, (len + (split ? 0.38 : 0.79)) / 2]);
      box(4.96, 0.39, len + (split ? 0.38 : 0.79), 0, 0.27, mid + outer, '#826448', 0.12);
      box(4.89, 0.11, len + (split ? 0.36 : 0.72), 0, 0.48, mid + outer, '#dab484', 0.07);
      box(dx * 2, 0.1, len, 0, turf - 0.052, mid, ['#70a575', '#669d8b', '#84a471'][palette], 0.04);
    }
    // Alternating mowing stripes and weathered boards make the playable surface read at island scale.
    for (let row = 0; row < 8; row++) {
      const z = -dz + 0.31 + row * 1.05;
      if (!hole.bridge || Math.abs(z) > 0.86)
        box(dx * 2 - 0.03, 0.008, 0.52, 0, turf - 0.003, z, ['#7cac79', '#75a997', '#90b07d'][palette], 0.002);
    }
    if (hole.bridge) {
      for (let j = 0; j < 9; j++)
        box(hole.bridge.width, 0.12, 0.129, hole.bridge.x, turf - 0.056, -0.527 + j * 0.132, j % 3 ? '#e0b783' : '#cf9a69', 0.009);
      for (const x of [hole.bridge.x - hole.bridge.width / 2, hole.bridge.x + hole.bridge.width / 2]) box(0.07, 0.14, 1.18, x, turf + 0.04, 0, '#d1ad7d');
      for (const b of hole.bumpers.slice(hole.beds.length))
        for (const s of [-1, 1]) box(b.width, 0.13, 0.065, b.x, turf + 0.04, s * 0.59, '#d1ad7d');
    }
    for (const s of [-1, 1]) {
      box(0.115, 0.16, dz * 2 + 0.2, s * (dx + 0.056), turf + 0.04, 0, '#ebd3a3');
      box(dx * 2, 0.16, 0.115, 0, turf + 0.04, s * (dz + 0.056), '#ebd3a3');
      for (let j = 0; j < 14; j++) {
        box(0.186, 0.028, 0.61, s * 2.33, 0.54, -4.22 + j * 0.65, j % 3 ? '#b98c60' : '#cab083');
      }
      for (const z of [-4.46, 0, 4.46]) {
        round(0.087, 0.98, s * 2.38, 0.26, z, '#806246');
        round(0.096, 0.09, s * 2.38, 0.68, z, '#fae9be');
      }
    }
    // Raised planting beds are physical bank-shot obstacles.
    for (const b of hole.beds) {
      box(b.width, 0.16, b.depth, b.x, turf + 0.075, b.z, '#cdb181', 0.055);
      box(b.width - 0.08, 0.1, b.depth - 0.08, b.x, turf + 0.19, b.z, '#648c69', 0.09);
      const count = Math.max(2, Math.floor(b.width * 3));
      for (let n = 0; n < count; n++) {
        const x = b.x + b.width * ((n + 0.5) / count - 0.5) * 0.86,
          z = b.z + 0.13 * Math.sin(n * 4);
        build.add(new T.IcosahedronGeometry(0.145, 1), '#86ac73', xf(x, turf + 0.26, z, 0, n, 0, 1, 0.93, 0.92));
        for (let k = 0; k < 5; k++)
          build.add(
            new T.SphereGeometry(0.038, 6, 4),
            palette === 1 ? '#f4c56f' : '#f4e8c8',
            xf(x + 0.034 * Math.sin(k * 1.26), turf + 0.39, z + 0.034 * Math.cos(k * 1.26), 0, 0, 0, 1, 0.44, 1)
          );
      }
    }
    // Three brass studs mark the tee; a dark inset and a thin brass lip mark the cup.
    for (const s of [-1, 0, 1])
      round(0.034, 0.012, hole.tee.x + 0.19 * s, turf + 0.009, hole.tee.z + 0.21, '#ecdfae');
    round(cupRadius + 0.034, 0.014, hole.cup.x, turf + 0.009, hole.cup.z, '#decf9d');
    round(cupRadius, 0.018, hole.cup.x, turf + 0.02, hole.cup.z, '#24493e');
    const pole = hole.cup.x;
    round(0.024, 1.44, pole, turf + 0.73, hole.cup.z, '#fff2cf');
    for (let j = 0; j < 3; j++) round(0.026, 0.14, pole, turf + 0.28 + j * 0.35, hole.cup.z, colors[palette]);
    build.add(new T.SphereGeometry(0.058, 12, 8), '#dbab56', xf(pole, turf + 1.49, hole.cup.z));
    const flag = pennant(level);
    flag.mesh.position.set(hole.cup.x + 0.67, turf + 1.19, hole.cup.z);
    for (let j = 0; j < 3; j++) {
      const x = -1.6 + j * 1.6;
      round(0.16, 0.085, x, 0.35, 4.57, '#34545a');
      box(0.16, 0.08, 0.07, x, 0.35, 4.69, '#ddcfaa');
    }
    const deck = paintedDeck(build);
    deck.name = 'harbor-green';
    deck.userData.level = level;
    const foam = deckFoam(hulls);
    root.add(deck, flag.mesh, foam.mesh);
    const unregisterDeck = engine.registerActivityMesh(deck, 'golf');
    const unregisterFlag = engine.registerActivityMesh(flag.mesh, 'golf');
    root.updateMatrixWorld(true);
    engine.renderer.shadowMap.needsUpdate = true;
    return () => {
      unregisterDeck(); unregisterFlag();
      root.remove(deck, flag.mesh, foam.mesh);
      deck.geometry.dispose(); deck.material.dispose();
      flag.dispose();
      foam.dispose();
    };
  }
  let level = 1;
  let removeGreen = makeGreen(level);
  const ball = new T.Mesh(
    new T.SphereGeometry(ballRadius, 22, 16),
    new T.MeshStandardMaterial({ color: '#fff9df', roughness: 0.4 })
  );
  ball.name = 'harbor-golf-ball';
  // The island's shadow map is cached and redrawn only on edits, so a rolling ball would leave its shadow behind.
  ball.castShadow = false;
  const stripe = new T.Mesh(new T.SphereGeometry(ballRadius + .0015, 22, 8, 0, Math.PI * 2, 1.12, .58),
    new T.MeshStandardMaterial({ color: '#e88772', roughness: .32 }));
  stripe.rotation.z = -.48;
  stripe.visible = false;
  ball.add(stripe);
  const shade = softShade();
  const shadow = new T.Mesh(
    new T.PlaneGeometry(0.36, 0.3).rotateX(-Math.PI / 2),
    new T.MeshBasicMaterial({ map: shade, color: '#173a2c', opacity: 0.62, transparent: true, depthWrite: false })
  );
  shadow.renderOrder = 1;
  const guide = new T.Group(),
    dots = new T.InstancedMesh(
      new T.SphereGeometry(0.038, 8, 6),
      new T.MeshBasicMaterial({ color: '#ffedbf' }),
      11
    );
  guide.add(dots);
  const dummy = new T.Object3D();
  const club = new T.Group(),
    head = new T.Mesh(
      new T.BoxGeometry(0.32, 0.12, 0.105),
      new T.MeshStandardMaterial({ color: '#b49869', metalness: 0.28, roughness: 0.4 })
    );
  const stick = new T.Mesh(
    cyl(0.019, 0.024, 0.72, 10),
    new T.MeshStandardMaterial({ color: '#acb5a8', metalness: 0.3 })
  );
  stick.position.set(-0.22, 0.34, 0.01);
  stick.rotation.z = 0.35;
  const grip = new T.Mesh(cyl(0.03, 0.026, 0.21, 10), new T.MeshStandardMaterial({ color: '#4e6556' }));
  grip.position.set(-0.374, 0.75, 0.01);
  grip.rotation.z = 0.35;
  club.add(head, stick, grip);
  const playerClub = new T.Group();
  playerClub.add(club);
  root.add(ball, shadow, guide, playerClub);
  ball.visible = shadow.visible = guide.visible = playerClub.visible = false;
  engine.scene.add(root);
  root.updateMatrixWorld(true);
  engine.renderer.shadowMap.needsUpdate = true;
  // The ball is drawn a little larger in the side-on landscape view (see focus); the cup still swallows it.
  let ballScale = 1;
  function locate(p: GolfPoint, sink = 0) {
    const { x } = p;
    ball.position.set(x, turf + ballRadius * ballScale * (1 - sink * 1.9) + 0.018, p.z);
    ball.visible = sink < 0.95;
    // Contact shade sits right under the ball, a little toward the low afternoon side, and shrinks into the cup.
    shadow.position.set(x + 0.03, turf + 0.006, p.z + 0.02);
    shadow.scale.setScalar(Math.max(0.05, 1 - sink * 1.2));
    shadow.visible = ball.visible;
    guide.position.set(x, turf + 0.055, p.z);
  }
  function aim(angle: number, power: number, visible: boolean) {
    guide.visible = visible;
    guide.rotation.y = -angle;
    playerClub.visible = visible;
    playerClub.position.copy(guide.position);
    playerClub.rotation.y = -angle;
    club.position.set(0, 0.045, 0.19 + power * 0.16);
    for (let j = 0; j < dots.count; j++) {
      dummy.position.set(0, 0, -(0.26 + (j / 10) * (0.5 + power * 2.4)));
      dummy.scale.setScalar(1 - 0.043 * j);
      dummy.updateMatrix();
      dots.setMatrixAt(j, dummy.matrix);
    }
    dots.instanceMatrix.needsUpdate = true;
    dots.computeBoundingSphere();
  }
  /** Frame the whole course in the part of the screen below the game's top bar (`covered` is that bar's share of the height). */
  function focus(covered = 0) {
    const cam = engine.rig.camera,
      target = root.localToWorld(new T.Vector3(0, turf, 0.12));
    // A phone on its side (the same short-landscape screens harborGames.css lays out in one slim bar)
    // looks at the course from its long side: the green runs across the wide screen, tee on the left,
    // and the course and ball are drawn about 1.7 times as large as with the end-on view.
    const side = innerHeight <= 520 && innerWidth >= 580 && innerWidth > innerHeight * 1.3;
    const offset = (side ? new T.Vector3(0.85, 0.99, -0.09) : new T.Vector3(0.09, 0.99, 0.85))
      .applyQuaternion(root.quaternion)
      .normalize()
      .multiplyScalar(120);
    const free = 1 - Math.min(0.45, Math.max(0, covered));
    const height = cam.top - cam.bottom;
    const zoom = side
      ? Math.min((cam.right - cam.left) / SIDE_WIDTH, (height * free) / SIDE_HEIGHT)
      : Math.min((cam.right - cam.left) / 6.9, (height * free) / 11.9);
    ballScale = side ? 1.2 : 1;
    ball.scale.setScalar(ballScale);
    if (ball.visible) ball.position.y = turf + ballRadius * ballScale + 0.018;
    // Lift the view by half the covered band so the course sits centred in the open part of the screen.
    const forward = offset.clone().negate().normalize();
    const right = forward.clone().cross(new T.Vector3(0, 1, 0)).normalize();
    const up = right.cross(forward).normalize();
    target.addScaledVector(up, ((1 - free) / 2) * (height / zoom) + (side ? SIDE_LIFT : 0));
    engine.rig.restoreView({ target, offset, zoom });
  }
  function onPlane(x: number, y: number) {
    const r = engine.renderer.domElement.getBoundingClientRect(),
      ray = new T.Raycaster();
    ray.setFromCamera(
      new T.Vector2((2 * (x - r.left)) / r.width - 1, 1 - (2 * (y - r.top)) / r.height),
      engine.rig.camera
    );
    const point = ray.ray.intersectPlane(new T.Plane(new T.Vector3(0, 1, 0), -turf), new T.Vector3());
    return point ? root.worldToLocal(point) : null;
  }
  /** Where a point on the turf appears on screen, in client pixels. */
  function screenOf(p: GolfPoint) {
    const r = engine.renderer.domElement.getBoundingClientRect();
    const v = root.localToWorld(new T.Vector3(p.x, turf, p.z)).project(engine.rig.camera);
    return { x: r.left + ((v.x + 1) / 2) * r.width, y: r.top + ((1 - v.y) / 2) * r.height };
  }
  return {
    focus,
    locate,
    aim,
    onPlane,
    screenOf,
    followThrough(t: number) {
      playerClub.visible = t < 0.16;
      club.position.z = 0.27 - Math.min(1, t / 0.11) * 0.39;
    },
    hide() {
      ball.visible = guide.visible = shadow.visible = playerClub.visible = false;
    },
    showLevel(next: number, points: number) {
      if (next !== level) {
        removeGreen();
        level = next;
        removeGreen = makeGreen(level);
      }
      const prize = [...golfPrizes].reverse().find(p => points >= p.at);
      stripe.visible = !!prize;
      stripe.material.color.set(prize?.color ?? '#ffffff');
      ball.material.metalness = prize?.ball === 'Sun Pearl' ? .33 : .05;
      ball.material.color.set(prize?.ball === 'Sea Glass' ? '#d8fff2' : '#fff9df');
    },
    dispose() {
      leaveTerrace();
      removeGreen();
      root.removeFromParent();
      dots.dispose();
      root.traverse((o) => {
        if (o instanceof T.Mesh) {
          o.geometry.dispose();
          o.material.dispose();
        }
      });
      shade.dispose();
      engine.renderer.shadowMap.needsUpdate = true;
    },
  };
}
export type HarborCourse = ReturnType<typeof harborCourse>;
