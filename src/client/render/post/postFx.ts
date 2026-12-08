import * as THREE from 'three';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { ShaderPass } from 'three/addons/postprocessing/ShaderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';

/**
 * Post stack: scene (HDR, MSAA) -> bloom -> tone map + sRGB -> "diorama" pass.
 * The diorama pass is a single fullscreen shader doing tilt-shift blur (the
 * miniature cue), split-toned color grade, saturation/contrast and vignette.
 */

const DioramaShader = {
  name: 'DioramaShader',
  uniforms: {
    tDiffuse: { value: null as THREE.Texture | null },
    uTexel: { value: new THREE.Vector2(1 / 1024, 1 / 1024) },
    uTilt: { value: 1 },
    uFocus: { value: 0.5 },
    uShadowTint: { value: new THREE.Color('#5b5f9a') },
    uHighlightTint: { value: new THREE.Color('#fff3d6') },
    uSaturation: { value: 1.1 },
    uContrast: { value: 1.04 },
    uVignette: { value: 0.11 },
    uResidentFocus: { value: new THREE.Vector3(.5, .5, 0) },
    uTime: { value: 0 },
  },
  vertexShader: /* glsl */ `
    varying vec2 vUv;
    void main() {
      vUv = uv;
      gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
    }
  `,
  fragmentShader: /* glsl */ `
    uniform sampler2D tDiffuse;
    uniform vec2 uTexel;
    uniform float uTilt;
    uniform float uFocus;
    uniform vec3 uShadowTint;
    uniform vec3 uHighlightTint;
    uniform float uSaturation;
    uniform float uContrast;
    uniform float uVignette;
    uniform vec3 uResidentFocus;
    uniform float uTime;
    varying vec2 vUv;

    float hash(vec2 p) {
      vec3 p3 = fract(vec3(p.xyx) * 0.1031);
      p3 += dot(p3, p3.yzx + 33.33);
      return fract((p3.x + p3.y) * p3.z);
    }

    void main() {
      // Tilt-shift: sharp band across the middle, soft top and bottom.
      float d = abs(vUv.y - uFocus);
      float blur = smoothstep(0.2, 0.52, d) * uTilt;
      vec3 col;
      if (blur > 0.01) {
        float r = blur * 5.0;
        float rot = hash(gl_FragCoord.xy) * 6.2831;
        vec3 acc = texture2D(tDiffuse, vUv).rgb;
        float wsum = 1.0;
        for (int i = 0; i < 12; i++) {
          float fi = float(i);
          float a = fi * 2.39996 + rot;
          float rad = sqrt((fi + 0.5) / 12.0) * r;
          vec2 o = vec2(cos(a), sin(a)) * rad * uTexel;
          acc += texture2D(tDiffuse, vUv + o).rgb;
          wsum += 1.0;
        }
        col = acc / wsum;
      } else {
        col = texture2D(tDiffuse, vUv).rgb;
      }

      // Split toning: cool lavender shadows, warm cream highlights.
      float l = dot(col, vec3(0.2126, 0.7152, 0.0722));
      vec3 sh = mix(vec3(1.0), uShadowTint * 2.0, 0.16 * (1.0 - smoothstep(0.0, 0.45, l)));
      vec3 hi = mix(vec3(1.0), uHighlightTint, 0.3 * smoothstep(0.55, 1.0, l));
      col *= sh * hi;
      // Gentle shadow lift keeps the picture airy, never crushed.
      col = col * 0.965 + 0.035 * uShadowTint;

      l = dot(col, vec3(0.2126, 0.7152, 0.0722));
      col = mix(vec3(l), col, uSaturation);
      col = (col - 0.5) * uContrast + 0.5;

      vec2 q = vUv - 0.5;
      float vig = smoothstep(0.35, 0.95, length(q * vec2(1.0, 1.15)));
      col = mix(col, col * mix(vec3(1.0), uShadowTint, 0.55), vig * uVignette);

      // Leave the selected figure in the island's own light. Ease the surrounding scenery into shade.
      if (uResidentFocus.z > .001) {
        vec2 offset = (vUv - uResidentFocus.xy) * vec2(uTexel.y / uTexel.x, .84);
        float shade = smoothstep(.10, .47, length(offset)) * uResidentFocus.z;
        vec3 dusk = mix(vec3(dot(col, vec3(.213, .715, .072))), col, .78) * vec3(.42, .49, .50);
        col = mix(col, dusk, shade);
      }

      // A touch of paper grain to hide banding in the soft gradients.
      col += (hash(gl_FragCoord.xy + uTime * 60.0) - 0.5) * 0.012;
      gl_FragColor = vec4(clamp(col, 0.0, 1.0), 1.0);
    }
  `,
};

export type PostFx = {
  composer: EffectComposer;
  bloom: UnrealBloomPass | null;
  diorama: ShaderPass;
  setSize: (w: number, h: number, pixelRatio: number) => void;
  dispose: () => void;
};

export type PostOptions = { bloom: boolean; tiltShift: number; msaa: number };

export const createPostFx = (
  renderer: THREE.WebGLRenderer,
  scene: THREE.Scene,
  camera: THREE.Camera,
  opts: PostOptions
): PostFx => {
  const size = renderer.getDrawingBufferSize(new THREE.Vector2());
  const target = new THREE.WebGLRenderTarget(size.x, size.y, {
    type: THREE.HalfFloatType,
    samples: opts.msaa,
    depthBuffer: true,
  });
  const composer = new EffectComposer(renderer, target);
  composer.addPass(new RenderPass(scene, camera));
  let bloom: UnrealBloomPass | null = null;
  if (opts.bloom) {
    bloom = new UnrealBloomPass(new THREE.Vector2(size.x / 2, size.y / 2), 0.16, 0.7, 0.92);
    composer.addPass(bloom);
  }
  composer.addPass(new OutputPass());
  const diorama = new ShaderPass(DioramaShader);
  diorama.uniforms.uTilt.value = opts.tiltShift;
  composer.addPass(diorama);

  return {
    composer,
    bloom,
    diorama,
    setSize: (w, h, pixelRatio) => {
      composer.setPixelRatio(pixelRatio);
      composer.setSize(w, h);
      diorama.uniforms.uTexel.value.set(1 / (w * pixelRatio), 1 / (h * pixelRatio));
    },
    dispose: () => {
      for (const pass of composer.passes) pass.dispose();
      composer.dispose();
    },
  };
};
