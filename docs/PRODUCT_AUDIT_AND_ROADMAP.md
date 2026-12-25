# INSTANTIA product audit and implementation roadmap

Audit baseline: repository `Ad3n1x/INSTANTIA`, default branch `main`, commit `0763c7e60b59d8872901151edd5587505b0d68ca` (2026-12-25).

This document separates repository evidence from the target product vision. It is not a claim that every production integration has been exercised.

## Existing systems to preserve

| Area | Existing implementation | Verified boundary |
|---|---|---|
| Studio | React 18, Vite 6, TypeScript; `src/App.tsx` and `src/lib/*` | Existing editor, options, storyboard, preview and browser rendering code are present |
| Public analysis | `server/src/pageReader.js`, `vercelAnalysis.js`, `publicFetch.js` | Bounded public HTML/profile analysis; not an authenticated browser journey |
| Browser capture | `renderer/src/browserCapture.js`, `safety.js` | Single public-page screenshot using Playwright and DNS-pinned public fetches |
| CPU renderer | `renderer/src/render.js`, `audio.js`, `visuals.js` | FFmpeg composition, captions, narration/audio and bounded camera movement |
| Vercel jobs | `api/*`, `renderer/daemon.js`, `renderer/src/store.js` | Queue/Daemon/Blob integration is implemented in source; live production operation still requires deployment verification |
| Narration | Phonon, Kokoro and optional ElevenLabs paths | Provider code and tests exist; live provider accounts are not verified by mocked tests |
| Legacy GPU | `worker/*`, Modal/Wan2.2 and ComfyUI integrations | Separate legacy/optional path; not the selected Vercel CPU renderer |

## Gaps against the product vision

### P0 — establish a safe exploration foundation
- No autonomous bounded multi-page exploration engine is present.
- No persisted website map, page-to-page journey graph, interaction evidence or exploration report is present.
- Existing browser capture is a single-page screenshot, not a tester that explores controls.
- No product-level consent/authorization flow for authenticated exploration exists.
- Existing page analysis is public-content extraction and does not sign in, handle OTP, or access private account content.
- Add full CI for frontend build, API tests, renderer tests and Python worker tests before adding browser automation.

### P1 — connect exploration to video intelligence
- Convert page observations into evidence-backed product facts, visual identity, navigation hierarchy and user journeys.
- Distinguish observed facts from inferred suggestions; retain source URL and screenshot references per fact.
- Build concepts and storyboards from selected journeys, not only static metadata and public-page text.
- Improve visual storytelling and scene-level editing without replacing the current renderer.

### P1 — authenticated testing, only with explicit authorization
- Use dedicated test accounts and isolated ephemeral browser contexts.
- Require credentials to be entered into a protected session or injected by a trusted secret provider; never persist or return passwords.
- OTP must be user-mediated or obtained from an explicitly approved test mailbox/provider integration. Do not intercept personal messages.
- Do not bypass CAPTCHA, MFA, access controls, rate limits, or site restrictions.
- Keep authenticated recordings private and apply short retention/explicit deletion controls.

### P1 — quality and rendering
- Add automated inspection of rendered frames and audio/caption timing, with evidence and human-review flags.
- Support safe scene regeneration and creative variants.
- Keep CPU as the dependable path; route GPU work only when a configured worker is available.
- WebGPU is not currently implemented. Existing WebGL and Canvas fallbacks must not be described as WebGPU or guaranteed hardware acceleration.

### P0 — known production hardening
- README documents Vercel Blob job state updates as read-modify-write, not atomic cross-process compare-and-swap.
- README documents direct external image loading in browser previews/encoding; add a bounded DNS-pinned media proxy before claiming that path is SSRF-safe.
- Exercise live Vercel Queue, Daemon, Blob, OIDC, cancellation, recovery and artifact downloads in a production-like environment.

## Incremental plan

1. CI foundation: build and run existing Node/API/renderer and Python worker suites on pull requests.
2. Explorer core: implemented in `renderer/src/websiteExplorer.js` with isolated Chromium, bounded same-origin page discovery, viewport screenshots, page text/headings, visible controls/forms, same-origin image evidence, cancellation, page/depth/time limits, and bounded request/byte/viewport budgets. Browser requests are GET/HEAD-only; redirects outside the explicit origin allowlist are rejected. It is not yet exposed through a user-facing job/API.
3. Safe interactions: click non-destructive visible controls, open menus/tabs, record state changes, block form submission and destructive actions, and enforce domain/page/time/resource budgets.
4. Explorer job lifecycle: queue, progress, cancellation, expiry, report storage and private artifact delivery using existing job/Daemon patterns.
5. Intelligence and storyboard: initial deterministic evidence extraction is implemented in `renderer/src/websiteIntelligence.js`, with `buildPlanFromWebsiteExploration()` in `renderer/src/plan.js` adapting evidence into the existing storyboard generator. Audience claims remain explicitly unset unless evidence establishes them. Next, add a model-backed creative brief that treats page content as untrusted data and requires citations for every factual claim.
6. Authorized test accounts: secure session bootstrap, user-mediated OTP, no credential persistence, and separate opt-in for authenticated capture.
7. Video QA and rendering improvements: inspect outputs, flag defects, offer safe scene repair and optional GPU routing.
8. Production hardening: atomic state, media proxy, monitoring, load/cost tests and deployment verification.

## Verification policy

- A source file or unit test proves code exists; it does not prove a live provider, Vercel resource, GPU, website or account works.
- CI results must be read from the workflow run for the exact commit.
- Do not label mocked provider tests, synthetic fixtures or local renders as live production validation.
- Browser exploration must be opt-in, bounded, isolated, and limited to resources the user is authorized to test.
