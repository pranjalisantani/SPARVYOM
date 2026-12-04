# SPARVYOM — Production Readiness Audit & Roadmap

**Audit Date:** December 4, 2026
**Target Repository:** `SPARVYOM-public` (`feat/m4-3-visual-performance`)

---

## 1. Production Readiness Audit

| Category | Current Status | Severity | Impact & Notes |
| :--- | :--- | :---: | :--- |
| **Runtime Dependencies (`npm audit --omit=dev`)** | **0 vulnerabilities** | Low | All production runtime packages (`three`, `react`, `react-dom`, `lucide-react`, `@mediapipe/tasks-vision`) report 0 known CVEs. |
| **Dev Dependencies (`npm audit`)** | **6 dev-only vulnerabilities** | Medium | `esbuild <=0.24.2`, `vite <=6.4.3`, `vitest <=4.0.0-beta.19`, `tinypool <=2.1.1`, `cross-spawn` (build/test tooling only; not shipped in `dist/`). |
| **Camera Privacy & Local Processing** | **Verified Local** | Low | All video frames stay in client memory; WASM (`/wasm/`) and `hand_landmarker.task` (`/models/`) are self-hosted; zero video upload. |
| **Third-Party Asset Licensing** | **Verified** | Low | `public/models/NOTICE.md` (Apache 2.0 for `hand_landmarker.task`) and `public/fonts/LICENSE.txt` (SIL OFL 1.1 for typography). |
| **Production Asset Delivery (Offline)** | **100% Same-Origin Verified** | Low | HTML, JS, CSS, worker, WASM, model weights, and WOFF2 fonts all load from same origin (`0` external network requests). |
| **HTTP Security Headers (CSP)** | **Host-Dependent (Documented)** | High | No hosting config in repo; production host must configure CSP (`'wasm-unsafe-eval'`), `Permissions-Policy`, `Referrer-Policy`, and `X-Content-Type-Options`. |
| **Browser Compatibility** | **Modern WebGL2 + Workers** | Medium | Requires WebGL2 + `FloatType` textures + ES Module Web Workers (Chrome/Edge/Firefox/Safari 16+). |
| **Mobile Responsiveness** | **Desktop-First** | Medium | Canvas & dock scale to viewports, but touch drag/pinch gestures and mobile portrait PiP layout need dedicated tuning. |
| **Accessibility Compliance** | **Improved (WCAG Baseline)** | Low-Med | Added `aria-label`, `aria-pressed`, `role="dialog"`, `Escape` handling, and `:focus-visible` outlines; full screen-reader live-region announcements pending. |
| **Long-Session Memory Stability** | **Hardened** | Low | Async camera cancellation, `track.onended`, `ImageBitmap.close()`, two-way worker cleanup, `EffectComposer` ownership fix, and WebGL context-loss handlers verified. |

---

## 2. Prioritized Production Roadmap

### P0 — Required Before Public Production Launch
1. **Physical Webcam Sign-Off:** Complete manual real-device testing of 1-hand and 2-hand gestures (`pinch`, `open_palm`, `fist`, `thumbs_up`, two-hand span) under varied lighting and distances.
2. **Production CSP & Security Headers:** Configure hosting headers documented in `docs/engineering/M5-1-production-hardening.md`.

### P1 — High-Value Hardening (M5.2)
3. **Dev Tooling Upgrade:** Plan a dedicated breaking-change maintenance PR to upgrade `vite` / `vitest` / `esbuild` and resolve the 6 dev-only `npm audit` advisories.

### P2 — Experience Expansion (M6)
4. **Mobile Touch & Portrait Layout:** Add touch-gesture support (`touchstart` / `touchmove` / pinch-zoom) and responsive mobile PiP positioning.
5. **Optional Quality Tier Toggle:** Expose a user-facing `Balanced (DPR 1.0)` vs `HiDPI (DPR 1.5)` toggle in `SettingsDrawer` for discrete-GPU desktops.
