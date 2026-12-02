# SPARVYOM — Production Readiness Audit & Roadmap

**Audit Date:** December 2, 2026  
**Target Repository:** `SPARVYOM-public` (`feat/m4-3-visual-performance`)  

---

## 1. Production Readiness Audit

| Category | Current Status | Severity | Impact & Notes |
| :--- | :--- | :---: | :--- |
| **Runtime Dependencies (`npm audit --omit=dev`)** | **0 vulnerabilities** | Low | All production runtime packages (`three`, `react`, `react-dom`, `lucide-react`, `@mediapipe/tasks-vision`) report 0 known CVEs. |
| **Dev Dependencies (`npm audit`)** | **6 dev-only vulnerabilities** | Medium | `esbuild <=0.24.2`, `vite <=6.4.3`, `vitest <=4.0.0-beta.19`, `tinypool <=2.1.1`, `cross-spawn` (build/test tooling only; not shipped in `dist/`). |
| **Camera Privacy & Local Processing** | **Verified Local** | Low | All video frames stay in client memory; WASM (`/wasm/`) and `hand_landmarker.task` (`/models/`) are self-hosted; zero video upload. |
| **Third-Party Asset Licensing** | **Verified Apache 2.0** | Low | `public/models/NOTICE.md` records Apache 2.0 attribution and SHA-256 checksum for `hand_landmarker.task`. |
| **Production Asset Delivery (Offline Gap)** | **Partial Offline** | Medium | Vision WASM and model weights are local, but `index.html` still loads `Plus Jakarta Sans` and `Space Grotesk` from `fonts.googleapis.com`. |
| **HTTP Security Headers (CSP)** | **Host-Dependent** | High | Static preview does not emit CSP headers; production host must configure `script-src 'self' 'wasm-unsafe-eval'; worker-src 'self' blob:;`. |
| **Browser Compatibility** | **Modern WebGL2 + Workers** | Medium | Requires WebGL2 + `FloatType` textures + ES Module Web Workers (Chrome/Edge/Firefox/Safari 16+). |
| **Mobile Responsiveness** | **Desktop-First** | Medium | Canvas & dock scale to viewports, but touch drag/pinch gestures and mobile portrait PiP layout need dedicated tuning. |
| **Accessibility Compliance** | **Improved (WCAG Baseline)** | Low-Med | Added `aria-label`, `aria-pressed`, `role="dialog"`, `Escape` handling, and `:focus-visible` outlines; full screen-reader live-region announcements pending. |
| **Long-Session Memory Stability** | **Improved** | Low | Worker two-way cleanup, `ImageBitmap.close()`, WebGL context-loss handlers, and `PostProcessing.dispose()` verified. |

---

## 2. Prioritized Production Roadmap

### P0 — Required Before Public Production Launch
1. **Physical Webcam Sign-Off:** Complete manual real-device testing of 1-hand and 2-hand gestures (`pinch`, `open_palm`, `fist`, `thumbs_up`, two-hand span) under varied lighting and distances.
2. **Production CSP & Security Headers:** Configure hosting headers (`Content-Security-Policy` with `'wasm-unsafe-eval'`, `X-Content-Type-Options: nosniff`, `Permissions-Policy: camera=(self)`).

### P1 — High-Value Hardening (M5)
3. **Self-Host Web Fonts:** Bundle `Plus Jakarta Sans` and `Space Grotesk` in `public/fonts/` to remove the final external `fonts.googleapis.com` request and achieve 100% air-gapped offline capability.
4. **Dev Tooling Upgrade:** Plan a dedicated breaking-change maintenance PR to upgrade `vite` / `vitest` / `esbuild` and resolve the 6 dev-only `npm audit` advisories.

### P2 — Experience Expansion (M6)
5. **Mobile Touch & Portrait Layout:** Add touch-gesture support (`touchstart` / `touchmove` / pinch-zoom) and responsive mobile PiP positioning.
6. **Optional Quality Tier Toggle:** Expose a user-facing `Balanced (DPR 1.0)` vs `HiDPI (DPR 1.5)` toggle in `SettingsDrawer` for discrete-GPU desktops.
