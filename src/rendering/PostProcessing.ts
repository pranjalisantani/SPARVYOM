import * as THREE from 'three';
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/examples/jsm/postprocessing/OutputPass.js';
import { POST_PROCESSING_DEFAULTS } from '../config/constants';

export class PostProcessingManager {
  private composer: EffectComposer;
  private bloomPass: UnrealBloomPass;
  private renderPass: RenderPass;
  private outputPass: OutputPass;
  private renderTarget: THREE.WebGLRenderTarget;

  constructor(
    renderer: THREE.WebGLRenderer,
    scene: THREE.Scene,
    camera: THREE.PerspectiveCamera,
    width: number,
    height: number
  ) {
    this.renderPass = new RenderPass(scene, camera);

    // Quarter-resolution bloom pass (UnrealBloomPass halves the passed dimensions internally)
    const dpr = renderer.getPixelRatio();
    const bloomResolution = new THREE.Vector2(
      Math.max(1, Math.round(width * dpr * 0.5)),
      Math.max(1, Math.round(height * dpr * 0.5))
    );
    this.bloomPass = new UnrealBloomPass(
      bloomResolution,
      POST_PROCESSING_DEFAULTS.bloomStrength,
      POST_PROCESSING_DEFAULTS.bloomRadius,
      POST_PROCESSING_DEFAULTS.bloomThreshold
    );

    this.outputPass = new OutputPass();

    // Create high-dynamic-range render target for WebGL2 float buffer support
    this.renderTarget = new THREE.WebGLRenderTarget(width, height, {
      type: THREE.HalfFloatType,
      format: THREE.RGBAFormat,
      minFilter: THREE.LinearFilter,
      magFilter: THREE.LinearFilter
    });

    this.composer = new EffectComposer(renderer, this.renderTarget);
    this.composer.addPass(this.renderPass);
    this.composer.addPass(this.bloomPass);
    this.composer.addPass(this.outputPass);

    // Apply quarter-resolution bloom sizing after addPass (EffectComposer.addPass resets pass size)
    this.bloomPass.setSize(
      Math.max(1, Math.round(width * dpr * 0.5)),
      Math.max(1, Math.round(height * dpr * 0.5))
    );
  }

  public setSize(width: number, height: number): void {
    this.composer.setSize(width, height);
    const dpr = this.composer.renderer.getPixelRatio();
    this.bloomPass.setSize(
      Math.max(1, Math.round(width * dpr * 0.5)),
      Math.max(1, Math.round(height * dpr * 0.5))
    );
  }

  public setBloom(strength: number, radius: number, threshold: number): void {
    this.bloomPass.strength = strength;
    this.bloomPass.radius = radius;
    this.bloomPass.threshold = threshold;
  }

  public render(): void {
    this.composer.render();
  }

  public dispose(): void {
    // Note: EffectComposer owns and disposes renderTarget1 (this.renderTarget) and renderTarget2
    this.bloomPass.dispose();
    this.renderPass.dispose();
    this.outputPass.dispose();
    this.composer.dispose();
  }
}
