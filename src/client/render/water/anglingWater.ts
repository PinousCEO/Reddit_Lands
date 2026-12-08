import * as T from 'three';
import { createRng } from '../../../shared/core/rng';

const rippleCount = 96,
  dropCount = 100;

export function anglingWater(parent: T.Group, onSplash: (strength: number) => void) {
  const clock = { value: 0 },
    tint = { value: new T.Color('#e5fff4') };
  const plane = new T.PlaneGeometry(2, 2),
    rippleGeo = new T.InstancedBufferGeometry();
  rippleGeo.index = plane.index;
  rippleGeo.setAttribute('position', plane.getAttribute('position'));
  const impacts = new T.InstancedBufferAttribute(new Float32Array(rippleCount * 4), 4).setUsage(T.DynamicDrawUsage);
  const shapes = new T.InstancedBufferAttribute(new Float32Array(rippleCount * 2), 2).setUsage(T.DynamicDrawUsage);
  for (let i = 0; i < rippleCount; i++) impacts.setW(i, 0);
  rippleGeo.setAttribute('impact', impacts);
  rippleGeo.setAttribute('shape', shapes);
  rippleGeo.instanceCount = rippleCount;
  const material = new T.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    side: T.DoubleSide,
    uniforms: { clock, tint },
    vertexShader: `attribute vec4 impact; attribute vec2 shape; uniform float clock;
      varying vec2 st; varying float life; varying float strength; varying float salt; varying float trail;
      void main(){ st=position.xy;float age=max(0.,clock-impact.z);strength=impact.w;
        life=age/(1.1+impact.w*.7);salt=impact.x*6.3+impact.y*3.2;
        trail=step(shape.y, -.01);
        float reach=(.11+sqrt(min(life,1.))*.97)*strength;
        vec2 p=st*reach*vec2(1.,abs(shape.y));float c=cos(shape.x),s=sin(shape.x);
        p=mat2(c,s,-s,c)*p;
        vec3 world=vec3(impact.x+p.x,.016,impact.y+p.y);
        gl_Position=projectionMatrix*modelViewMatrix*vec4(world,1.);}`,
    fragmentShader: `varying vec2 st;varying float life; varying float strength; varying float salt; varying float trail;uniform vec3 tint;
      void main(){if(life>=1.||strength<=0.)discard;
        float r=length(st);float a=atan(st.y,st.x);
        float rim=r+.022*sin(a*5.+salt+life*2.)+.014*sin(a*9.-salt);
        float aa=max(.009,fwidth(rim));float fade=(1.-smoothstep(.32,1.,life))*smoothstep(0.,.035,life);
        float crest=1.-smoothstep(.017,.040+aa,abs(rim-.88));
        float shell=1.-smoothstep(.022,.047+aa,abs(rim-(.63+.12*life)));
        float shadow=1.-smoothstep(.025,.072+aa,abs(rim-.815));
        float flecks=smoothstep(-.37,.71,sin(a*3.+salt)+.56*sin(a*7.-life*3.));
        float foam=crest*(.31+.65*flecks)+shell*.51*flecks;
        float alpha=(foam+shadow*.25)*fade*clamp(.4+strength,.4,.94);
        if(trail>.5){
          float back=clamp((.70-st.y)/1.56,0.,1.);
          float edge=abs(st.x)-(.08+.62*pow(back,.76));
          float wisps=.70+.30*sin(13.*st.y+salt);
          foam=(1.-smoothstep(.018,.095+aa,abs(edge)))*wisps;
          alpha=.68*foam*fade*smoothstep(-.94,-.52,st.y)*(1.-smoothstep(.53,.72,st.y));
        }
        if(alpha<.008)discard;
        gl_FragColor=vec4(mix(vec3(.08,.36,.39),tint,foam/(foam+shadow*.25+.0001)),alpha);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }`,
  });
  const ripples = new T.Mesh(rippleGeo, material);
  ripples.name = 'breaking-ripples';
  ripples.frustumCulled = false;
  ripples.renderOrder = 5;
  parent.add(ripples);
  plane.dispose();
  let nextRing = 0,
    nextDrop = 0;
  // Open sheets curl outwards for a fraction of a second when something breaks the surface.
  const crownGeo = new T.InstancedBufferGeometry();
  const verts: number[] = [],
    ids: number[] = [];
  for (let arc = 0; arc < 3; arc++)
    for (let i = 0; i <= 18; i++) {
      const u = i / 18,
        angle = arc * 2.09 + u * (arc === 1 ? 1.66 : 1.45);
      for (const height of [0, 1]) verts.push(angle, height, u);
      if (i < 18) {
        const k = (arc * 19 + i) * 2;
        ids.push(k, k + 1, k + 2, k + 1, k + 3, k + 2);
      }
    }
  crownGeo.setAttribute('position', new T.Float32BufferAttribute(verts, 3));
  crownGeo.setIndex(ids);
  const crowns = new T.InstancedBufferAttribute(new Float32Array(8 * 4), 4).setUsage(T.DynamicDrawUsage);
  crownGeo.setAttribute('impact', crowns);
  crownGeo.instanceCount = 8;
  const crownMaterial = new T.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    side: T.DoubleSide,
    uniforms: { clock, tint },
    vertexShader: `attribute vec4 impact; uniform float clock; varying float height;varying float life; varying float width;
      void main(){ life=clamp((clock-impact.z)/(.38+.18*impact.w),0.,1.);height=position.y;width=position.z;
        float a=position.x+impact.x*1.6+impact.y*.67;float arc=pow(max(0.,sin(width*3.14159)),.68);
        float crest=sin(life*3.14159)*arc*(.78+.22*sin(a*8.3+1.));
        float size=impact.w;
        float r=(.06+.47*life+.074*height*crest)*size;
        vec3 p=vec3(impact.x+cos(a)*r,.018+height*size*.32*crest,impact.y+sin(a)*r);
        gl_Position=projectionMatrix*modelViewMatrix*vec4(p,1.);}`,
    fragmentShader: `uniform vec3 tint;varying float height;varying float life;varying float width;
      void main(){float fade=sin(3.14159*life)*smoothstep(0.,.15,width)*(1.-smoothstep(.86,1.,width));
        float lip=smoothstep(.65,.96,height);
        gl_FragColor=vec4(mix(vec3(.18,.68,.66),tint,lip),fade*(.30+lip*.51));
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }`,
  });
  const crown = new T.Mesh(crownGeo, crownMaterial);
  crown.name = 'angler-splash-crowns';
  crown.frustumCulled = false;
  crown.renderOrder = 6;
  parent.add(crown);
  let nextCrown = 0;
  const random = createRng('pier-spray');
  const dropMaterial = new T.MeshPhongMaterial({
    color: '#b2e7df',
    emissive: '#619f9f',
    emissiveIntensity: 0.48,
    specular: '#fff7db',
    shininess: 65,
    transparent: true,
    opacity: 0.73,
    depthWrite: false,
  });
  const drops = new T.InstancedMesh(new T.SphereGeometry(1, 10, 8), dropMaterial, dropCount);
  drops.renderOrder = 7;
  drops.frustumCulled = false;
  drops.instanceMatrix.setUsage(T.DynamicDrawUsage);
  drops.count = 0;
  parent.add(drops);
  const spray = Array.from({ length: dropCount }, () => ({ x: 0, y: 0, z: 0, vx: 0, vz: 0, vy: 0, r: 0, born: -100 }));
  const dummy = new T.Object3D();
  function wave(x: number, z: number, time: number, size: number, yaw = 0, aspect = 1) {
    impacts.setXYZW(nextRing, x, z, time, size);
    shapes.setXY(nextRing, yaw, aspect);
    impacts.needsUpdate = shapes.needsUpdate = true;
    nextRing = (nextRing + 1) % rippleCount;
  }
  function wake(x: number, z: number, time: number, size: number, yaw: number) {
    wave(x, z, time, size, -yaw, -1.3);
  }
  function splash(x: number, z: number, time: number, size: number) {
    if (size >= 0.45) onSplash(size);
    wave(x, z, time, size);
    if (size >= 0.45) {
      crowns.setXYZW(nextCrown, x, z, time, size);
      crowns.needsUpdate = true;
      nextCrown = (nextCrown + 1) % 8;
    }
    sprayAt(x, 0.012, z, time, size);
  }
  function sprayAt(x: number, y: number, z: number, time: number, size: number) {
    const count = Math.ceil(19 * size);
    for (let i = 0; i < count; i++) {
      const angle = ((i + random.range(-0.28, 0.28)) * Math.PI * 2) / count,
        radial = random.range(0.4, 1.45) * Math.sqrt(size);
      const d = spray[nextDrop];
      nextDrop = (nextDrop + 1) % dropCount;
      Object.assign(d, {
        y,
        x: x + 0.055 * Math.cos(angle),
        z: z + 0.055 * Math.sin(angle),
        vx: Math.cos(angle) * radial,
        vz: Math.sin(angle) * radial,
        vy: random.range(1.15, 2.9) * Math.sqrt(size),
        born: time,
        r: random.range(0.008, 0.027) * Math.sqrt(size),
      });
    }
  }
  function frame(time: number, glow: number) {
    clock.value = time;
    tint.value.setRGB(0.76 + 0.21 * glow, 0.95 - 0.12 * glow, 0.91 - 0.15 * glow);
    let n = 0;
    for (const d of spray) {
      const t = time - d.born,
        y = d.y + d.vy * t - 3.8 * t * t;
      if (t < 0 || y < 0) continue;
      dummy.position.set(d.x + d.vx * t, y, d.z + d.vz * t);
      dummy.rotation.set(d.vz * 0.26, 0, -d.vx * 0.26);
      dummy.scale.set(d.r, d.r * (1.25 + Math.abs(d.vy - 7.6 * t) * 0.33), d.r);
      dummy.updateMatrix();
      drops.setMatrixAt(n++, dummy.matrix);
    }
    drops.count = n;
    if (n) drops.instanceMatrix.needsUpdate = true;
  }
  return { wave, wake, splash, sprayAt, frame };
}
