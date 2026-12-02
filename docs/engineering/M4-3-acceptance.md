# SPARVYOM M4.3 — Visual Fidelity & Performance Acceptance

**Milestone:** M4.3 (Cinematic Particle Fidelity & Performance Finalization)  
**Branch:** `feat/m4-3-visual-performance`  
**Status:** Engineering Verification Complete (Physical Webcam Acceptance Pending)  

---

## 1. Approved Final Configuration

### Rendering & Post-Processing
- **Particle Count:** `131,072` (`512 × 256` GPGPU `FloatType` ping-pong render targets)
- **WebGL2 Context:** `preserveDrawingBuffer: false` (zero `toDataURL` / `readPixels` dependencies), `ACESFilmicToneMapping`, `toneMappingExposure: 1.0`
- **Balanced Default DPR Cap:** `1.0` (`Math.min(window.devicePixelRatio || 1, 1.0)` synchronized across `WebGLRenderer` and `uDpr` in `ParticleSystem.ts`)
- **Bloom Pipeline:** True quarter-resolution `UnrealBloomPass` (`width * dpr * 0.5` passed after `EffectComposer.addPass`), `strength: 0.32`, `radius: 0.35`, `threshold: 0.72`
- **Particle Shaders:**
  - Derivative-based edge anti-aliasing (`clamp(fwidth(dist), 0.02, 0.12)`)
  - Reconciled `coreSpark` (`exp(-72.0 * dist²)`) + soft `halo` (`exp(-22.0 * dist²)`)
  - Premultiplied `AdditiveBlending` (`vec4(finalColor * vAlpha * edgeAA, 1.0)`) avoiding double-alpha squaring
  - Deterministic `aReference` hash for stable particle size/brightness/hue variation and depth-dependent luminosity
- **Formation Palettes:** Distinct palettes for all 7 formations (`Solar Sun`, `Saturn & Rings`, `Spiral Galaxy`, `Cosmic Heart`, `Harmonic Sphere`, `Digital Silk`, `Cosmic Nebula`)

### Tracking & Telemetry
- **Default Delegate:** `CPU` (XNNPACK) in `handLandmarker.worker.ts`, eliminating D3D11 cross-context GPU contention on integrated GPUs
- **GPU Override:** Retained via `new HandTracker({ delegate: 'GPU' })`
- **Camera Input:** Native `640 × 480` `createImageBitmap(video)` zero-copy `Transferable`
- **Session Telemetry Isolation:** `resetTelemetrySamples()` clears `inferenceSamples`, `transferSamples`, `latencySamples`, `resultTimestamps`, and frame counters on `reset()`, `dispose()`, and non-recovery `initialize()`

---

## 2. Reference Benchmark Measurements (M4.3.3 Baseline)

Tested on `ANGLE (AMD Radeon(TM) Graphics Direct3D11)` with `1440 × 900` window (`1422 × 748` canvas, quarter-res bloom `356 × 187`):

| Condition | Render FPS | P50 Frame (ms) | P95 Frame (ms) | P99 Frame (ms) | CPU Inf P50 / P95 | Tracking Hz |
| :--- | :---: | :---: | :---: | :---: | :---: | :---: |
| **Camera Disabled (DPR 1.0)** | **60.1 FPS** | 16.70 | 16.80 | 17.00 | N/A | 0 Hz |
| **CPU Tracking (`640×480`, DPR 1.0)** | **60.1 FPS** | 16.70 | 16.80 | 17.00 | 49.3 / 80.0 ms | **16.07 Hz** |
| **Active 2-Hand Tracking (DPR 1.0)** | **60.1 FPS** | 16.60 | 16.81 | 17.00 | 55.0 / 104.2 ms | **14.02 Hz** |
| **Explicit GPU Worker (DPR 1.0)** | 18.6 FPS | 16.80 | 105.77 | 615.49 | 46.5 / 60.1 ms | 10.02 Hz |

### M4.4 Regression Check (`windowDpr = 2` capped to `1.0`)
- Effective DPR verified: `1.0` (`uDpr = 1.0`), `bloomBright = 356 × 187`
- `p50Ms = 16.70 ms` (Camera Disabled & CPU Tracking)
- `telemetryClearedOnReset: true`, `ackDisposed: true`, `allSevenFormations: true`
- Console errors: `0`, Page exceptions: `0`

---

## 3. Known Limitations & Remaining Acceptance

1. **Physical Webcam Verification Pending:** Automated browser verification uses Chrome's synthetic video stream (`fake_device_0`). Real-device 1-hand and 2-hand gesture responsiveness (`pinch`, `open_palm`, `fist`, `thumbs_up`, `two-hand span`) across lighting and distance variations requires manual Product-Owner sign-off.
2. **APU Bandwidth Coupling at HiDPI (`DPR > 1.0`):** Capping effective DPR at `1.0` avoids shared memory-bandwidth throttling on integrated GPUs.
