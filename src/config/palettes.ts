import * as THREE from 'three';
import { ShapeDefinition, ShapeType } from '../types/simulation';

/**
 * Formation-specific high-contrast cinematic palettes:
 * Preserves deep-navy spatial canvas (#06111D) while giving each
 * formation a distinct chromatic identity and dense-core saturation.
 */
export const SHAPE_DEFINITIONS: Record<ShapeType, ShapeDefinition> = {
  sun: {
    id: 'sun',
    name: 'Solar Sun',
    subtitle: 'Fibonacci Stellar Core',
    description: 'High-density uniform spherical star with golden amber core, molten corona, and champagne flares.',
    defaultParticleSize: 1.9,
    palette: {
      primary: new THREE.Color('#FFB703'),   // Golden amber
      secondary: new THREE.Color('#FB5607'), // Molten solar orange
      highlight: new THREE.Color('#FFF3B0'), // Champagne flare
      core: new THREE.Color('#FF7B00')       // Radiant orange core
    }
  },
  saturn: {
    id: 'saturn',
    name: 'Saturn & Rings',
    subtitle: 'Planetary Annular Disc',
    description: 'Warm golden planetary sphere encircled by violet-tinted concentric rings and ivory highlights.',
    defaultParticleSize: 1.7,
    palette: {
      primary: new THREE.Color('#E9C46A'),   // Warm gold
      secondary: new THREE.Color('#7B2CBF'), // Cosmic violet
      highlight: new THREE.Color('#FAF3DD'), // Ivory glint
      core: new THREE.Color('#D4A373')       // Amber bronze core
    }
  },
  galaxy: {
    id: 'galaxy',
    name: 'Spiral Galaxy',
    subtitle: 'Logarithmic Cosmic Vortex',
    description: 'Multi-arm swirling galaxy blending nebula purple, electric blue arms, and cyan outer dust.',
    defaultParticleSize: 1.6,
    palette: {
      primary: new THREE.Color('#3A86FF'),   // Electric blue
      secondary: new THREE.Color('#00F5D4'), // Stellar cyan
      highlight: new THREE.Color('#E0AAFF'), // Starlight lavender
      core: new THREE.Color('#9D4EDD')       // Galactic purple core
    }
  },
  heart: {
    id: 'heart',
    name: 'Cosmic Heart',
    subtitle: 'Volumetric 3D Constellation',
    description: 'Parametric 3D cardioid manifold glowing in rose pink and vibrant magenta.',
    defaultParticleSize: 1.7,
    palette: {
      primary: new THREE.Color('#FF4D8D'),   // Rose pink
      secondary: new THREE.Color('#E01E9A'), // Vibrant magenta
      highlight: new THREE.Color('#FFD6E8'), // Soft blush highlight
      core: new THREE.Color('#9B1D64')       // Deep rose core
    }
  },
  wave: {
    id: 'wave',
    name: 'Harmonic Sphere',
    subtitle: 'Sinusoidal Standing Waves',
    description: 'Spherical lattice modulated by stationary spherical harmonics in luminous cyan and sapphire.',
    defaultParticleSize: 1.6,
    palette: {
      primary: new THREE.Color('#00E5FF'),   // Luminous cyan
      secondary: new THREE.Color('#4361EE'), // Royal sapphire
      highlight: new THREE.Color('#CAF0F8'), // Ice crystal
      core: new THREE.Color('#0077B6')       // Deep sapphire core
    }
  },
  ribbon: {
    id: 'ribbon',
    name: 'Digital Silk',
    subtitle: 'Flowing Veil Manifold',
    description: 'Continuous undulating ribbon veil weaving aquamarine, deep teal, and silk violet streamlines.',
    defaultParticleSize: 1.6,
    palette: {
      primary: new THREE.Color('#2EC4B6'),   // Aquamarine
      secondary: new THREE.Color('#8338EC'), // Silk violet
      highlight: new THREE.Color('#CBF3F0'), // Pale aqua
      core: new THREE.Color('#0A9396')       // Deep teal core
    }
  },
  nebula: {
    id: 'nebula',
    name: 'Cosmic Nebula',
    subtitle: 'Freeform Starfield',
    description: 'Dispersed open universe of indigo clouds, nebula magenta filaments, and stellar gold dust.',
    defaultParticleSize: 1.5,
    palette: {
      primary: new THREE.Color('#D9048E'),   // Nebula magenta
      secondary: new THREE.Color('#FFB703'), // Stellar gold
      highlight: new THREE.Color('#FFE5EC'), // Stardust ivory
      core: new THREE.Color('#3C096C')       // Deep cosmic indigo
    }
  }
};

export const SHAPE_SEQUENCE: ShapeType[] = ['sun', 'saturn', 'galaxy', 'heart', 'wave', 'ribbon', 'nebula'];
