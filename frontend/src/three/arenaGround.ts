import * as THREE from 'three'

import type { ScenePalette } from './scenePalette'

// The visible field is generated from ground coordinates, not a texture stretched to the arena.
const vertexShader = /* glsl */ `
  #include <common>
  #include <shadowmap_pars_vertex>
  varying vec2 vGround;
  varying vec4 vClip;
  void main() {
    #include <beginnormal_vertex>
    #include <defaultnormal_vertex>
    #include <begin_vertex>
    #include <project_vertex>
    #include <worldpos_vertex>
    #include <shadowmap_vertex>
    vGround = (modelMatrix * vec4(position, 1.0)).xz;
    vClip = gl_Position;
  }
`

const fragmentShader = /* glsl */ `
  #include <common>
  #include <bsdfs>
  #include <lights_pars_begin>
  #include <shadowmap_pars_fragment>
  #include <shadowmask_pars_fragment>
  uniform vec3 backgroundInk;
  uniform vec3 cellInk;
  uniform vec3 lineInk;
  uniform float lineStrength;
  varying vec2 vGround;
  varying vec4 vClip;
  void main() {
    // Half-metre squares. A pixel-sized footprint keeps a single hairline at any zoom.
    vec2 cell = vGround / 0.5;
    vec2 footprint = max(fwidth(cell), vec2(0.0001));
    vec2 nearest = abs(fract(cell + 0.5) - 0.5) / footprint;
    float line = 1.0 - smoothstep(0.12, 1.0, min(nearest.x, nearest.y));
    line *= 1.0 - smoothstep(0.18, 0.9, max(footprint.x, footprint.y));

    // Feather only the ground, not the objects or telemetry drawn over it.
    vec2 ndc = vClip.xy / vClip.w;
    vec2 pixel = fwidth(ndc);
    float aspect = pixel.y / max(pixel.x, 0.000001);
    vec2 radii = vec2(1.18, clamp(1.18 * aspect * 0.6, 0.78, 1.30));
    float radial = length(ndc / radii);
    float visibility = 1.0 - smoothstep(0.24, 1.0, radial);
    // Disappear before the clipping plane, even when looking across the ground in Chase.
    visibility *= 1.0 - smoothstep(64.0, 82.0, vClip.w);

    vec3 field = mix(backgroundInk, cellInk, 0.10);
    field = mix(field, lineInk, line * lineStrength);
    vec3 surface = mix(backgroundInk, field, visibility);
    gl_FragColor = vec4(surface * mix(0.65, 1.0, getShadowMask()), 1.0);
    #include <colorspace_fragment>
  }
`

export function createArenaGround(initial: ScenePalette) {
  const uniforms = THREE.UniformsUtils.merge([
    THREE.UniformsLib.lights,
    {
      backgroundInk: { value: new THREE.Color() },
      cellInk: { value: new THREE.Color() },
      lineInk: { value: new THREE.Color() },
      lineStrength: { value: 0 },
    },
  ])
  const setPalette = ({ colors, mode }: ScenePalette) => {
    uniforms.backgroundInk.value.set(colors.background)
    uniforms.cellInk.value.set(colors.floor)
    uniforms.lineInk.value.set(colors.grid)
    uniforms.lineStrength.value = mode === 'dark' ? 0.44 : 0.65
  }
  setPalette(initial)
  // The quad extends beyond the camera frustum in every supported preset and pan extent.
  const mesh = new THREE.Mesh(
    new THREE.PlaneGeometry(512, 512),
    new THREE.ShaderMaterial({
      uniforms,
      vertexShader,
      fragmentShader,
      lights: true,
      toneMapped: false,
    }),
  )
  mesh.name = 'Arena floor'
  mesh.rotation.x = -Math.PI / 2
  mesh.receiveShadow = true
  return { mesh, setPalette }
}
