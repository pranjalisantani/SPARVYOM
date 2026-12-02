export const particleVertexShader = /* glsl */ `
precision highp float;

uniform sampler2D uPositionTexture;
uniform sampler2D uVelocityTexture;

uniform vec3 uColorPrimary;
uniform vec3 uColorSecondary;
uniform vec3 uColorHighlight;
uniform vec3 uColorCore;

uniform float uParticleBaseSize;
uniform float uDpr;
uniform float uTime;

attribute vec2 aReference; // UV coordinates (u, v) into GPGPU textures

varying vec3 vColor;
varying float vAlpha;

void main() {
  vec4 posData = texture2D(uPositionTexture, aReference);
  vec4 velData = texture2D(uVelocityTexture, aReference);

  vec3 pos = posData.xyz;
  float phase = posData.w;
  float speed = length(velData.xyz);

  // Stable deterministic per-particle seeds derived from reference UV
  float seed = fract(sin(dot(aReference, vec2(12.9898, 78.233))) * 43758.5453);
  float seed2 = fract(seed * 17.371);

  vec4 mvPosition = modelViewMatrix * vec4(pos, 1.0);
  gl_Position = projectionMatrix * mvPosition;

  // Particle Size Attenuation based on distance to camera + stable per-particle variation
  float distToCam = max(-mvPosition.z, 1.0);
  float size = uParticleBaseSize * (16.0 / distToCam) * uDpr;
  size *= mix(0.78, 1.32, seed);

  // High-speed particles enlarge subtly
  size *= (1.0 + clamp(speed * 0.12, 0.0, 0.55));
  gl_PointSize = clamp(size, 1.25, 8.5);

  // Dynamic 3-stop chromatic interpolation with per-particle color richness
  float rDist = length(pos) / 7.5;
  vec3 col = mix(uColorCore, uColorPrimary, smoothstep(0.0, 0.40, rDist));
  col = mix(col, uColorSecondary, smoothstep(0.35, 0.90, rDist));
  col = mix(col, uColorSecondary, seed2 * 0.24);

  // Highlight accents for high-velocity particles and subtle phase shimmer
  float spark = smoothstep(2.0, 6.5, speed) + 0.22 * max(0.0, sin(phase * 6.2831 + uTime * 2.0));
  col = mix(col, uColorHighlight, clamp(spark * 0.45, 0.0, 0.65));

  // Depth-dependent luminosity for volumetric 3D separation
  float depthLum = mix(0.62, 1.18, smoothstep(30.0, 7.0, distToCam));
  vColor = col * depthLum;

  // Density-aware alpha with stable per-particle brightness variation
  float densityAtten = smoothstep(0.0, 0.55, rDist);
  float baseAlpha = mix(0.26, 0.48, densityAtten) * mix(0.75, 1.20, seed2);
  vAlpha = clamp(baseAlpha + spark * 0.14, 0.18, 0.65);
}
`;
