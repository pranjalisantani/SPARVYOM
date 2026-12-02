export const particleFragmentShader = /* glsl */ `
precision highp float;

varying vec3 vColor;
varying float vAlpha;

void main() {
  // Center-relative coordinates [-0.5, 0.5]
  vec2 coord = gl_PointCoord - vec2(0.5);
  float dist = length(coord);

  // Circular point sprite mask with fwidth-based edge anti-aliasing
  if (dist > 0.5) {
    discard;
  }
  float aa = clamp(fwidth(dist), 0.02, 0.12);
  float edgeAA = 1.0 - smoothstep(0.5 - aa, 0.5, dist);

  // Controlled soft halo + crisp starlight core (reconciled without double-alpha squaring)
  float halo = exp(-dist * dist * 22.0) * 0.42;
  float coreSpark = exp(-dist * dist * 72.0) * 0.90;

  vec3 finalColor = vColor * (halo + coreSpark);

  // Premultiply vAlpha & edgeAA into rgb with alpha=1.0 so AdditiveBlending
  // accumulates linear chromatic energy without squaring the falloff curve
  gl_FragColor = vec4(finalColor * vAlpha * edgeAA, 1.0);
}
`;
