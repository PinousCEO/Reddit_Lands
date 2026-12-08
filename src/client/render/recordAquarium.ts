import * as T from 'three';
import { SPECIES, type FishingRecord } from '../../shared/world/fishing';
import { GeoBuilder, xf } from './kit/builder';
import { shoreFish } from './water/shoreFish';

type Profile = [radius: number, height: number][];
const lathe = (points: Profile) =>
  new T.LatheGeometry(
    points.map(([r, y]) => new T.Vector2(r, y)),
    72
  );
const brass = '#d99f54',
  gold = '#f1c477',
  enamel = '#226467';
const surfaceY = 4.46;

function trophyFrame() {
  const metal = new GeoBuilder();
  const turn = (points: Profile, color: string) => metal.add(lathe(points), color);
  const rim = (r: number, y: number, tube: number, color: string) =>
    metal.add(new T.TorusGeometry(r, tube, 10, 72), color, xf(0, y, 0, Math.PI / 2));

  turn(
    [
      [0, 1.915],
      [0.79, 1.915],
      [0.84, 1.966],
      [0.8, 2.015],
      [0.58, 2.065],
      [0.33, 2.12],
      [0.2, 2.22],
      [0.19, 2.29],
      [0.28, 2.35],
      [0.45, 2.37],
      [0.66, 2.42],
      [0.89, 2.51],
      [1.11, 2.62],
      [1.2, 2.74],
    ],
    brass
  );
  rim(0.8, 1.985, 0.035, gold);
  rim(0.225, 2.28, 0.036, enamel);
  turn(
    [
      [1.11, 2.62],
      [1.19, 2.69],
      [1.21, 2.76],
    ],
    enamel
  );
  rim(1.2, 2.76, 0.042, gold);
  rim(1.43, 4.64, 0.047, gold);
  for (const side of [-1, 1]) {
    const path = new T.CatmullRomCurve3(
      [
        [1.42, 4.6],
        [1.61, 4.74],
        [1.94, 4.72],
        [2.1, 4.49],
        [2.04, 4.11],
        [1.84, 3.82],
        [1.53, 3.52],
        [1.29, 3.16],
        [1.14, 2.74],
      ].map(([x, y]) => new T.Vector3(side * x, y, 0))
    );
    metal.add(new T.TubeGeometry(path, 48, 0.072, 12, false), gold);
    for (const [x, y] of [
      [1.42, 4.62],
      [1.16, 2.76],
    ]) {
      metal.add(new T.SphereGeometry(0.106, 16, 12), brass, xf(side * x, y, 0, 0, 0, 0, 1.16, 0.95, 1));
    }
  }
  const mesh = new T.Mesh(
    metal.build(),
    new T.MeshStandardMaterial({ vertexColors: true, roughness: 0.32, metalness: 0.28 })
  );
  mesh.castShadow = mesh.receiveShadow = true;
  return mesh;
}

function plantedBed() {
  const bed = new GeoBuilder();
  bed.add(new T.SphereGeometry(1, 48, 12), '#e1cc9e', xf(0, 2.72, 0, 0, 0, 0, 1.17, 0.108, 1.17));
  for (const [x, z, size] of [
    [-0.55, -0.32, 0.19],
    [-0.83, -0.29, 0.13],
    [-0.64, -0.48, 0.09],
    [0.7, -0.18, 0.16],
    [0.5, -0.32, 0.12],
    [0.25, 0.65, 0.065],
    [-0.64, 0.4, 0.052],
  ]) {
    bed.add(
      new T.IcosahedronGeometry(1, 1),
      size > 0.14 ? '#798c83' : '#a6aea0',
      xf(x, 2.808, z, 0.15, x, 0, size * 1.12, size * 0.58, size)
    );
  }
  const blade = new T.Shape();
  blade.moveTo(-0.026, 0);
  blade.bezierCurveTo(-0.14, 0.19, 0.09, 0.36, 0.018, 0.57);
  blade.bezierCurveTo(0.18, 0.39, -0.012, 0.15, 0.04, 0);
  blade.closePath();
  const leaf = new T.ExtrudeGeometry(blade, { depth: 0.012, bevelEnabled: false, curveSegments: 7 });
  for (const [x, z, height] of [
    [-0.72, -0.24, 0.95],
    [-0.4, -0.76, 0.7],
    [0.78, -0.36, 0.78],
  ]) {
    for (let i = 0; i < 5; i++) {
      const angle = i * 2.4 + x;
      bed.add(
        leaf.clone(),
        i % 2 ? '#508d76' : '#79a383',
        xf(
          x + 0.08 * Math.sin(angle),
          2.79,
          z + 0.08 * Math.cos(angle),
          0.2 + 0.06 * i,
          angle,
          0.06,
          height,
          height * (0.74 + 0.13 * (i % 3)),
          height
        )
      );
    }
  }
  leaf.dispose();
  return new T.Mesh(bed.build(), new T.MeshStandardMaterial({ vertexColors: true, roughness: 0.8 }));
}

const glassVertex = `
  varying vec3 localPos;
  varying vec3 eyeNormal;
  void main() {
    localPos = position;
    eyeNormal = normalMatrix * normal;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.);
  }`;
const colorOutput = `
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
`;

export function recordAquarium() {
  const root = new T.Group();
  root.name = 'anglers-cup';
  root.add(trophyFrame(), plantedBed());
  const clock = { value: 0 },
    dusk = { value: 0 };
  const shell = lathe([
    [1.17, 2.72],
    [1.29, 2.83],
    [1.43, 3.02],
    [1.56, 3.31],
    [1.64, 3.62],
    [1.66, 3.91],
    [1.63, 4.15],
    [1.55, 4.38],
    [1.45, 4.56],
    [1.43, 4.64],
  ]);
  // The far wall gives the water depth. Opaque fish and plants occlude it.
  // A separate front reflection keeps the specimen readable without a refraction pass.
  const back = new T.Mesh(
    shell,
    new T.ShaderMaterial({
      side: T.BackSide,
      transparent: true,
      depthWrite: false,
      uniforms: { clock, dusk },
      vertexShader: glassVertex,
      fragmentShader: `varying vec3 localPos; varying vec3 eyeNormal; uniform float clock; uniform float dusk;
    void main(){
      float level = smoothstep(2.80,4.46,localPos.y);
      float wet = 1.-smoothstep(4.45,4.47,localPos.y);
      float angle = atan(localPos.z,localPos.x);
      float ribbon = sin(10.*angle+localPos.y*5.+.5*sin(6.*angle-clock*.48)+clock*.32);
      float light = smoothstep(.82,.99,ribbon)*(1.-level)*.15;
      vec3 tint = mix(vec3(.035,.34,.34),vec3(.36,.77,.72),level)+light;
      tint *= 1.-.39*dusk;
      gl_FragColor = vec4(tint,wet*(.66-.18*level)+.035);
      ${colorOutput}
    }`,
    })
  );
  back.renderOrder = 3;
  const glass = new T.Mesh(
    shell,
    new T.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      uniforms: { dusk },
      vertexShader: glassVertex,
      fragmentShader: `varying vec3 localPos; varying vec3 eyeNormal; uniform float dusk;
    void main(){
      vec3 n=normalize(eyeNormal);
      float edge=pow(1.-clamp(n.z,0.,1.),2.8);
      float gleam=pow(max(0.,dot(n,normalize(vec3(-.79,.44,.43)))),54.);
      float reflection=pow(max(0.,dot(n,normalize(vec3(.83,.29,.47)))),100.);
      float waterline=1.-smoothstep(.008,.024,abs(localPos.y-4.46));
      vec3 tint=mix(vec3(.48,.85,.84),vec3(.94,1.,.96),edge+gleam);
      gl_FragColor=vec4(tint*(1.-.26*dusk),clamp(.027+.61*edge+.36*gleam+.22*reflection+.38*waterline,0.,.86));
      ${colorOutput}
    }`,
    })
  );
  glass.renderOrder = 6;
  root.add(back, glass);
  const water = new T.Mesh(
    new T.CircleGeometry(1.49, 72).rotateX(-Math.PI / 2),
    new T.ShaderMaterial({
      side: T.DoubleSide,
      transparent: true,
      depthWrite: false,
      uniforms: { clock, dusk },
      vertexShader: glassVertex,
      fragmentShader: `varying vec3 localPos; uniform float clock; uniform float dusk;
    void main(){
      vec2 p=localPos.xz;
      float radius=length(p);
      float rim=smoothstep(1.38,1.49,radius);
      float wave=sin(13.*radius-clock*1.3+1.45*sin(2.7*p.x+1.5*p.y));
      float glint=smoothstep(.91,1.,wave)*smoothstep(.65,1.37,radius)*smoothstep(-.12,.75,p.y);
      gl_FragColor=vec4(mix(vec3(.40,.84,.83),vec3(.92,1.,.95),glint)*(1.-.26*dusk),.12+.32*rim+.24*glint);
      ${colorOutput}
    }`,
    })
  );
  water.position.y = surfaceY;
  water.renderOrder = 5;
  root.add(water);
  const bubbles = new T.InstancedMesh(
    new T.SphereGeometry(1, 10, 8),
    new T.MeshStandardMaterial({
      color: '#c6f3e7',
      roughness: 0.17,
      transparent: true,
      opacity: 0.52,
      depthWrite: false,
    }),
    7
  );
  bubbles.renderOrder = 4;
  bubbles.frustumCulled = false;
  bubbles.instanceMatrix.setUsage(T.DynamicDrawUsage);
  root.add(bubbles);
  const bubble = new T.Object3D();

  const exhibit = shoreFish();
  const fish = exhibit.group;
  fish.name = 'record-specimen';
  fish.visible = false;
  fish.rotation.order = 'YXZ';
  root.add(fish);
  function display(record: FishingRecord | null) {
    const kind = SPECIES.findIndex((name) => name === record?.species);
    fish.visible = !!record && kind >= 0 && Number.isFinite(record.cm) && record.cm > 0;
    if (!record || !fish.visible) return;
    exhibit.species(kind);
    // All three catch meshes measure .788 from snout to tail. One display scale for every catch.
    fish.scale.setScalar((record.cm * 0.027) / 0.788);
    swim(clock.value);
  }

  function swim(seconds: number) {
    const a = seconds * 0.55 + 0.12;
    // Leave room for the outer sweep of a full-length sea bass tail.
    fish.position.set(0.55 * Math.sin(a), 3.65 + 0.065 * Math.sin(2 * a), 0.40 * Math.cos(a));
    const dx = 0.55 * Math.cos(a),
      dz = -0.40 * Math.sin(a);
    fish.rotation.set(
      -Math.atan2(0.13 * Math.cos(2 * a), Math.hypot(dx, dz)),
      Math.atan2(dx, dz),
      0.046 * Math.sin(a + 0.3),
      'YXZ'
    );
    exhibit.curl(0.52 + 0.95 * Math.sin(seconds * 5.2));
  }
  function frame(seconds: number, night: number) {
    clock.value = seconds;
    dusk.value = night;
    if (fish.visible) swim(seconds);
    for (let i = 0; i < bubbles.count; i++) {
      const rise = (seconds * (0.19 + 0.012 * (i % 3)) + i * 0.317) % 1;
      const flank = i % 2 ? 1 : -1;
      bubble.position.set(
        flank * (0.86 + 0.048 * Math.sin(rise * 7 + i)),
        2.87 + 1.55 * rise,
        -0.31 + 0.07 * Math.cos(i + rise * 5)
      );
      const r = (0.019 + 0.008 * (i % 3)) * Math.sin(Math.PI * rise) ** 0.6;
      bubble.scale.setScalar(r);
      bubble.updateMatrix();
      bubbles.setMatrixAt(i, bubble.matrix);
    }
    bubbles.instanceMatrix.needsUpdate = true;
  }
  frame(0, 0);
  return {
    root,
    display,
    frame,
    dispose() {
      exhibit.dispose();
      bubbles.dispose();
    },
  };
}
