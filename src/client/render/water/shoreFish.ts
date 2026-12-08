import * as T from 'three';
import { SPECIES } from '../../../shared/world/fishing';
import { createRng } from '../../../shared/core/rng';

// All fish face +Z. A narrow wrist before the tail keeps even a distant swimming fish recognizable.
const skins = [
  {
    back: '#486957',
    flank: '#a2bba5',
    band: '#d6aaa0',
    belly: '#f6e2bd',
    fin: '#bb9174',
    trim: '#83795b',
    beam: 0.092,
    height: 0.121,
  },
  {
    back: '#285b6c',
    flank: '#82bbc0',
    band: '#b6cdd1',
    belly: '#f3e7cb',
    fin: '#759d9d',
    trim: '#466979',
    beam: 0.077,
    height: 0.091,
  },
  {
    back: '#586a4c',
    flank: '#b5bc93',
    band: '#b6c2a5',
    belly: '#f4e5c1',
    fin: '#b7aa74',
    trim: '#707958',
    beam: 0.109,
    height: 0.137,
  },
];
const profile = [
  [0, 0.08, 0.13],
  [0.08, 0.17, 0.23],
  [0.22, 0.45, 0.54],
  [0.42, 0.85, 0.9],
  [0.59, 1, 1],
  [0.73, 0.97, 0.94],
  [0.83, 0.83, 0.82],
  [0.92, 0.58, 0.53],
  [0.978, 0.29, 0.25],
  [1, 0.035, 0.06],
];

function widthAt(t: number, column: number) {
  const i = Math.max(0, profile.findIndex((v) => v[0] >= t) - 1);
  const a = profile[i],
    b = profile[i + 1],
    before = profile[Math.max(i - 1, 0)],
    after = profile[Math.min(i + 2, profile.length - 1)];
  const span = b[0] - a[0],
    u = (t - a[0]) / span,
    k = u * u;
  const left = (span * (b[column] - before[column])) / (b[0] - before[0]),
    right = (span * (after[column] - a[column])) / (after[0] - a[0]);
  return (
    (2 * k * u - 3 * k + 1) * a[column] +
    (k * u - 2 * k + u) * left +
    (-2 * k * u + 3 * k) * b[column] +
    (k * u - k) * right
  );
}

function skinMap(kind: number) {
  const palette = skins[kind],
    canvas = document.createElement('canvas');
  canvas.width = 512;
  canvas.height = 256;
  const ctx = canvas.getContext('2d')!;
  const random = createRng('angler-skin-' + kind);
  const grad = ctx.createLinearGradient(0, 0, 0, 128);
  for (const [at, color] of [
    [0, palette.back],
    [0.2, palette.back],
    [0.42, palette.flank],
    [0.53, palette.band],
    [0.72, palette.belly],
    [1, palette.belly],
  ] as const)
    grad.addColorStop(at, color);
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, 512, 129);
  ctx.lineWidth = 1;
  // Thin overlapping scale rims disappear naturally into the texture's mip levels.
  for (let row = 0; row < 15; row++)
    for (let col = 0; col < 43; col++) {
      const x = col * 9.4 + (row % 2) * 4.7,
        y = 19 + row * 5.1;
      ctx.strokeStyle = 'rgba(255,244,211,' + random.range(0.08, 0.32) + ')';
      ctx.beginPath();
      ctx.ellipse(x, y, 5.5, 3.7, 0, -0.95, 0.98);
      ctx.stroke();
    }
  if (kind === 0) {
    for (let i = 0; i < 97; i++) {
      const x = random.range(10, 391),
        y = random.range(3, 62),
        r = random.range(0.9, 2.9);
      ctx.fillStyle = i % 8 === 0 ? '#a16e57' : '#48645a';
      ctx.beginPath();
      ctx.ellipse(x, y, r * 1.25, r, 0, 0, 2 * Math.PI);
      ctx.fill();
    }
  } else if (kind === 1) {
    ctx.strokeStyle = '#305465';
    ctx.lineWidth = 3.2;
    ctx.lineCap = 'round';
    for (let i = 0; i < 17; i++) {
      const x = 17 + i * 21,
        end = random.range(31, 56);
      ctx.beginPath();
      ctx.moveTo(x, 0);
      ctx.bezierCurveTo(x - 15, 14, x + 14, 24, x - 6, end);
      ctx.stroke();
    }
  } else {
    for (let i = 0; i < 3; i++) {
      ctx.beginPath();
      ctx.moveTo(18, 36 + i * 10);
      ctx.bezierCurveTo(113, 41 + i * 10, 235, 31 + i * 12, 364, 32 + i * 12);
      ctx.strokeStyle = i === 2 ? '#d6d3ad' : '#82957d';
      ctx.lineWidth = 2;
      ctx.stroke();
    }
  }
  // Collar, lip and amber iris follow the curvature of the head.
  ctx.strokeStyle = '#79897a';
  ctx.lineWidth = 2.6;
  ctx.beginPath();
  ctx.moveTo(362, 31);
  ctx.bezierCurveTo(398, 43, 401, 71, 365, 84);
  ctx.stroke();
  ctx.strokeStyle = '#f1ddaf';
  ctx.beginPath();
  ctx.moveTo(359, 32);
  ctx.bezierCurveTo(393, 47, 396, 70, 363, 82);
  ctx.stroke();
  ctx.strokeStyle = '#646e61';
  ctx.beginPath();
  ctx.moveTo(473, 68);
  ctx.quadraticCurveTo(484, 73, 512, 64);
  ctx.stroke();
  const eye = (x: number, y: number, rx: number, ry: number, color: string) => {
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.ellipse(x, y, rx, ry, 0, 0, Math.PI * 2);
    ctx.fill();
  };
  eye(447, 51, 15, 12, '#526255');
  eye(448, 50, 12.7, 10.4, '#eac68a');
  eye(449, 50, 8.9, 8.3, '#213d44');
  eye(452, 46, 3.6, 3, '#fff8da');
  ctx.save();
  ctx.translate(0, 256);
  ctx.scale(1, -1);
  ctx.drawImage(canvas, 0, 0, 512, 128, 0, 0, 512, 128);
  ctx.restore();
  const texture = new T.CanvasTexture(canvas);
  texture.colorSpace = T.SRGBColorSpace;
  texture.anisotropy = 4;
  return texture;
}

function bodyGeometry(kind: number) {
  const p: number[] = [],
    uv: number[] = [],
    indices: number[] = [];
  const rows = 44,
    sides = 32,
    skin = skins[kind];
  for (let i = 0; i <= rows; i++) {
    const t = i / rows,
      w = widthAt(t, 1) * skin.beam,
      h = widthAt(t, 2) * skin.height;
    for (let j = 0; j <= sides; j++) {
      const a = (j / sides) * 2 * Math.PI;
      p.push(w * Math.sin(a), h * Math.cos(a) + 0.013 * Math.sin(t * Math.PI * 1.2), -0.31 + t * 0.62);
      uv.push(t, 1 - j / sides);
      if (i < rows && j < sides) {
        const v = i * (sides + 1) + j;
        indices.push(v, v + sides + 1, v + 1, v + 1, v + sides + 1, v + sides + 2);
      }
    }
  }
  const geo = new T.BufferGeometry();
  geo.setAttribute('position', new T.Float32BufferAttribute(p, 3));
  geo.setAttribute('uv', new T.Float32BufferAttribute(uv, 2));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  const normals = geo.getAttribute('normal'),
    normal = new T.Vector3(),
    other = new T.Vector3();
  for (let i = 0; i <= rows; i++) {
    const first = i * (sides + 1),
      last = first + sides;
    normal.fromBufferAttribute(normals, first).add(other.fromBufferAttribute(normals, last)).normalize();
    for (const index of [first, last]) normals.setXYZ(index, normal.x, normal.y, normal.z);
  }
  return geo;
}

type Point = [number, number, number];
function finGeometry(kind: number) {
  const palette = skins[kind],
    positions: number[] = [],
    colors: number[] = [],
    indices: number[] = [];
  const base = new T.Color(palette.trim),
    edge = new T.Color(palette.fin),
    c = new T.Color();
  // Each membrane grows from a row of rays; the raised rays catch light as the tail turns.
  function membrane(rays: number, root: (s: number) => Point, tip: (s: number) => Point) {
    const first = positions.length / 3;
    for (let i = 0; i <= rays; i++) {
      const s = i / rays,
        a = root(s),
        b = tip(s);
      for (let j = 0; j < 4; j++) {
        const f = j / 3;
        positions.push(
          T.MathUtils.lerp(a[0], b[0], f) + 0.004 * Math.sin(f * Math.PI),
          T.MathUtils.lerp(a[1], b[1], f),
          T.MathUtils.lerp(a[2], b[2], f)
        );
        c.copy(base)
          .lerp(edge, 0.2 + 0.66 * f)
          .multiplyScalar(i % 2 === 0 ? 1.07 : 0.9);
        colors.push(c.r, c.g, c.b);
        if (i < rays && j < 3) {
          const k = first + i * 4 + j;
          indices.push(k, k + 4, k + 1, k + 1, k + 4, k + 5);
        }
      }
    }
  }
  const fork = kind === 1 ? 0.158 : kind === 2 ? 0.113 : 0.128;
  membrane(
    20,
    (s) => [0, (s - 0.5) * 0.048, -0.292],
    (s) => [0.009 * Math.cos(s * Math.PI), (s - 0.5) * 2 * fork, -0.373 - 0.105 * Math.pow(Math.abs(2 * s - 1), 1.7)]
  );
  const top = (z: number) => widthAt((z + 0.31) / 0.62, 2) * palette.height + 0.01;
  function dorsal(z0: number, z1: number, height: number) {
    membrane(
      14,
      (s) => [0, top(z0 + (z1 - z0) * s) * 0.87, z0 + (z1 - z0) * s],
      (s) => [
        0.006,
        top(z0 + (z1 - z0) * s) + height * Math.sin(s * Math.PI) ** 0.8 * (0.5 + 0.51 * s),
        z0 + (z1 - z0) * s - 0.052 * Math.sin(s * Math.PI),
      ]
    );
  }
  dorsal(-0.14, 0.047, kind === 2 ? 0.091 : 0.069);
  if (kind === 2) dorsal(0.035, 0.13, 0.071);
  if (kind === 1) for (let i = 0; i < 4; i++) dorsal(-0.26 + i * 0.027, -0.234 + i * 0.027, 0.017);
  for (const side of [-1, 1]) {
    membrane(
      12,
      (s) => [side * 0.079, -0.005 + s * 0.023, 0.11 - s * 0.03],
      (s) => [side * (0.079 + 0.09 * Math.sin(s * Math.PI)), -0.008 - 0.067 * Math.sin(s * Math.PI), 0.11 - 0.15 * s]
    );
    membrane(
      9,
      (s) => [side * 0.038, -0.067, -0.028 + s * 0.045],
      (s) => [side * (0.04 + 0.04 * Math.sin(s * Math.PI)), -0.055 - 0.081 * Math.sin(s * Math.PI), -0.073 + 0.076 * s]
    );
  }
  const g = new T.BufferGeometry();
  g.setAttribute('position', new T.Float32BufferAttribute(positions, 3));
  g.setAttribute('color', new T.Float32BufferAttribute(colors, 3));
  g.setIndex(indices);
  g.computeVertexNormals();
  return g;
}

/** Shared geometry and skin for the residents of the shallows. */
export function swimmingFishKit() {
  return { body: bodyGeometry(0), fins: finGeometry(0), skin: skinMap(0) };
}

export function shoreFish() {
  const group = new T.Group(),
    spineCurl = { value: 0 };
  const variants = new Map<number, { body: T.Mesh; fins: T.Mesh; texture: T.CanvasTexture }>();
  function swimMaterial(material: T.MeshStandardMaterial) {
    material.onBeforeCompile = (shader) => {
      shader.uniforms.spineCurl = spineCurl;
      shader.vertexShader = shader.vertexShader
        .replace(
          '#include <common>',
          `#include <common>
        uniform float spineCurl;
        // Bend each cross-section around a circular spine. The head and the line attachment stay put.
        float spineAngle(float z){return min(0.,z-.13)*spineCurl;}
        float sinc(float a){return abs(a)<.004 ? 1.-a*a/6. : sin(a)/a;}
        vec2 curvedSpine(vec2 xz){
          float d=min(0.,xz.y-.13), a=d*spineCurl;
          return vec2(xz.x*cos(a)+d*sin(.5*a)*sinc(.5*a),
                      xz.y-d+d*sinc(a)-xz.x*sin(a));
        }`
        )
        .replace(
          '#include <beginnormal_vertex>',
          `#include <beginnormal_vertex>
          float arc=spineAngle(position.z);
          objectNormal.xz=mat2(cos(arc),-sin(arc),sin(arc),cos(arc))*objectNormal.xz;`
        )
        .replace(
          '#include <begin_vertex>',
          `#include <begin_vertex>
          transformed.xz = curvedSpine(position.xz);`
        );
    };
    return material;
  }
  let shown = -1;
  function species(id: number) {
    if (shown === id) return;
    const old = variants.get(shown);
    if (old) {
      old.body.visible = false;
      old.fins.visible = false;
    }
    shown = id;
    let variant = variants.get(id);
    if (!variant) {
      const texture = skinMap(id);
      const body = new T.Mesh(
        bodyGeometry(id),
        swimMaterial(
          new T.MeshStandardMaterial({
            map: texture,
            emissiveMap: texture,
            emissive: '#d2ddd5',
            emissiveIntensity: 0.16,
            roughness: 0.45,
            metalness: 0.07,
          })
        )
      );
      const fins = new T.Mesh(
        finGeometry(id),
        swimMaterial(new T.MeshStandardMaterial({ vertexColors: true, side: T.DoubleSide, roughness: 0.54 }))
      );
      body.name = SPECIES[id];
      group.add(body, fins);
      variant = { body, fins, texture };
      variants.set(id, variant);
    }
    variant.body.visible = variant.fins.visible = true;
  }
  return {
    group,
    species,
    curl(curvature: number) {
      spineCurl.value = curvature;
    },
    dispose() {
      for (const variant of variants.values()) variant.texture.dispose();
    },
  };
}
