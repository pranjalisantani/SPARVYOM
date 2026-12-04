# SPARVYOM M5.1 — Production Hardening

**Milestone:** M5.1 (Camera Lifecycle, Self-Hosted Typography, Resource Ownership, Security Preparation)
**Branch:** `feat/m4-3-visual-performance`
**Status:** Implemented & Verified (Physical Webcam Sign-Off Pending)

---

## 1. Confirmed Bugs & Resolutions

### M5.1.1 — Camera Lifecycle Reliability (`CameraManager.ts`, `App.tsx`)
- **Stream Leak on `video.play()` Failure:** Previously, if `navigator.mediaDevices.getUserMedia()` succeeded and `videoElement.play()` threw, the acquired `MediaStream` tracks were never stopped. `startStream()` now tracks `acquiredStream` and stops all tracks in the `catch` block and on cancellation.
- **Late `getUserMedia()` / `play()` Responses & Concurrent Switching:** Added a monotonically increasing `streamRequestId` in `CameraManager` and `cameraRequestIdRef` / `isMountedRef` in `App.tsx`. Any call superseded by `stopStream()`, `dispose()`, or a newer `startStream(deviceId)` immediately stops the superseded stream and aborts without activating tracking.
- **Permission-Change Listener Leak:** Added `permissionStatus` tracking and `CameraManager.dispose()` to clear `permissionStatus.onchange = null`, active streams, and subscribers on unmount.

### M5.1.2 — Self-Hosted Fonts (`public/fonts/`, `src/index.css`, `index.html`)
- Bundled official Latin variable WOFF2 fonts from Google Fonts (`fonts.gstatic.com`):
  - `public/fonts/plus-jakarta-sans-latin.woff2` (27,348 bytes, weights `300–700`)
  - `public/fonts/space-grotesk-latin.woff2` (22,288 bytes, weights `400–700`)
- Recorded **SIL Open Font License 1.1** attribution and exact source URLs in `public/fonts/LICENSE.txt`.
- Configured `@font-face` rules with `font-display: swap` in `src/index.css` and removed external `fonts.googleapis.com` / `fonts.gstatic.com` links from `index.html`.
- Browser network audit confirmed **0 external HTTP requests** across all 17 page/worker requests.

### M5.1.3 — Rendering Resource Ownership (`PostProcessing.ts`)
- Audited `EffectComposer.js` (`node_modules/three/examples/jsm/postprocessing/EffectComposer.js:185-227`): `EffectComposer` takes ownership of the supplied `renderTarget` (`renderTarget1`), clones `renderTarget2`, and disposes both in `composer.dispose()`.
- Removed the duplicate `this.renderTarget.dispose()` call from `PostProcessingManager.dispose()`, retaining `bloomPass.dispose()`, `renderPass.dispose()`, `outputPass.dispose()`, and `composer.dispose()`.

### M5.1.4 — Production Security & Dependency Audit
- **Proposed Production HTTP Headers** (no hosting platform config exists in repo; apply at CDN/reverse-proxy layer):
  - `Content-Security-Policy: default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; worker-src 'self' blob:; style-src 'self' 'unsafe-inline'; img-src 'self' blob: data:; font-src 'self'; connect-src 'self'; object-src 'none'; frame-ancestors 'none';`
  - `Permissions-Policy: camera=(self), microphone=(), geolocation=()`
  - `Referrer-Policy: strict-origin-when-cross-origin`
  - `X-Content-Type-Options: nosniff`
- **Dependency Audit:**
  - `npm audit --omit=dev`: **0 production runtime vulnerabilities**.
  - `npm audit` (devDependencies): 6 dev-only advisories (`esbuild <=0.24.2`, `vite <=6.4.3`, `vitest <=4.0.0-beta.19`, `tinypool <=2.1.1`, `cross-spawn`). Remediation requires a dedicated major tooling upgrade (`vite@8` / `vitest@5`) in a future maintenance PR.

---

## 2. Verification Results

- **`npm test` (`vitest run`):** **33/33 tests passing** across 4 suites (`CameraManager.test.ts`: 8, `HandTracker.lifecycle.test.ts`: 13, `GestureRecognizer.test.ts`: 5, `shapes.test.ts`: 7).
- **`npm run build` (`tsc && vite build`):** **Passed** (`0` TypeScript errors, `4.13s`).
- **Browser Runtime (`http://localhost:4173`, DPR 1.0):**
  - Loaded self-hosted fonts: `Plus Jakarta Sans` (`300 700`), `Space Grotesk` (`400 700`).
  - Repeated camera + worker init/cleanup (3 cycles): `3/3` clean (`ack: true`).
  - Idle FPS: `60.1 FPS` (`16.7 ms` p50, `16.9 ms` p95); Active CPU Tracking FPS: `59.2 FPS` (`16.7 ms` p50, `17.0 ms` p95).
  - All 7 formation transitions: `true`.
  - External network requests: `0`; Console errors: `0`; Page exceptions: `0`.

---

## 3. Remaining Production Blockers

1. **Physical Webcam Acceptance (Manual):** Live 1-hand and 2-hand gesture accuracy (`pinch`, `open_palm`, `fist`, `thumbs_up`, two-hand span) requires physical-device sign-off by the Product Owner.
2. **Hosting Security Headers:** Configure the documented CSP, `Permissions-Policy`, `Referrer-Policy`, and `X-Content-Type-Options` headers on the chosen deployment host.
