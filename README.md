# URL2VIDEO — URL to narrated video

URL2VIDEO turns a public URL or public profile into a narrated MP4 with SRT captions. The selected production path is **Vercel Functions + a Vercel CPU Daemon + FFmpeg**. Browser rendering and the older Modal/GPU worker remain available as local/legacy fallbacks; they are not required for the Vercel CPU path.

## Selected Vercel CPU architecture

```text
React / Vite frontend
        |
        +-- POST /api/analyze
        |       bounded public-page/profile reader
        |       server-held, revisioned analysis receipts
        |
        +-- POST /api/jobs
        |       validated render request -> Vercel Queue url2video-render
        |
        +-- GET /api/jobs/:id       durable status and progress
        |     POST /api/jobs/:id/cancel
        |
        +-- GET /api/voices         local + configured ElevenLabs catalog
        +-- POST /api/speech        server-side Kokoro/ElevenLabs WAV narration
        |
        v
Vercel Daemon (renderer/)
        |
        +-- source images, optional routed Chromium capture, or labeled placeholders
        +-- bounded CPU camera movement; no GPU AI clips on this path
        +-- server-side Phonon, Kokoro, or ElevenLabs narration
        +-- music mixing, burned-in captions, FFmpeg H.264/AAC
        |
        v
Private Vercel Blob -> scoped signed MP4/SRT downloads
```

The frontend uses this path when `VITE_VERCEL=1`. It sends relative `/api` URLs, so the same deployment can serve the UI and Functions. `VITE_API_URL=same-origin` is also useful for the local Vite proxy. The browser renderer is used only when neither Vercel nor the hybrid API is configured, or when the user explicitly chooses the browser fallback in a hybrid deployment.

### Public pages and profiles

The reader accepts ordinary public HTTP(S) pages and supported public Instagram, TikTok, and YouTube profiles. It extracts headings, paragraphs, metadata, images, source links, and a bounded set of public posts. It does not execute page JavaScript during HTML analysis, log in, or access private/login-only content. Profile pagination uses a validated cursor and explicit coverage states such as `public-profile-complete` and `public-profile-incomplete`; incomplete profiles cannot be rendered as though the whole profile had been read. Raw page text is not returned to the browser. Redirects, credentials, private IP addresses, oversized HTML, and URLs outside the requested profile are rejected.

On Vercel, the Studio's **Analyze** action for an ordinary public website starts the same read-only website explorer as the explorer panel when the CPU Daemon is available, and uses its sanitized evidence for metadata and the storyboard. Remote **Analyze** in Vercel or the legacy hybrid API requires an available CPU Daemon; without one it shows an explicit unavailable message instead of substituting basic metadata or silently using the legacy analyzer. The legacy hybrid API returns an explicit `EXPLORER_NOT_CONFIGURED` response for `/api/explore` rather than pretending to support explorer jobs. The standalone no-API browser metadata path remains available. Profile roots continue to use the complete-profile cursor analyzer when that runtime is available so an explorer landing-page report cannot bypass coverage checks. A completed explorer job is accepted as a server-side analysis reference for eligible rendering; browser-supplied analysis fields are still ignored. The older `/api/analyze` cursor flow remains available for direct HTML/profile analysis and legacy API clients.

Public HTML and image fetches resolve DNS once, reject every non-public answer, and connect only to those validated addresses; every redirect is validated again. Server metadata and analysis use this pinned reader rather than a third-party URL-fetching service. The browser uses the configured API for rich metadata and otherwise keeps a basic offline link preview. The optional `browserCapture` render option uses Playwright/Chromium for a real screenshot. Its HTTP(S) requests are routed through the same bounded pinned fetcher, WebSockets are closed, and unrouted browser DNS is disabled. Capture does not make JavaScript-only profile analysis complete: coverage warnings still apply. If Chromium cannot launch, the render explicitly warns and uses source imagery or placeholders instead.

The API supports resuming an analysis by passing the previous response's `nextCursor` as `cursor` with the same URL. Vercel cursors are opaque, revisioned references to analysis state held in the private job store; they are not client-editable JSON claims. The browser follows cursors automatically and retains the last cursor in the same browser session. A failed or interrupted HTML analysis can be resumed by clicking Analyze again, while stale, cross-URL, or forged cursors fail closed. Explorer polling timeouts do not cancel the durable job: **Check exploration again** resumes a queued or processing job, and retrying **Analyze** for the same URL reuses its active or completed report without starting another crawl. Applying a completed report keeps its server-side job reference for rendering; a failed exploration is not silently replaced with basic metadata. Render creation accepts only a completed analysis receipt through `analysisJobId` or a separately validated completed read-only explorer reference through `explorerJobId`, never a browser-supplied `analysis` object or an explorer ID masquerading as a receipt, so profile completeness and source evidence cannot be forged by the caller. Coverage warnings are shown in the studio and must be addressed before profile rendering is enabled.

### Editable storyboards and camera compositing

The Studio exposes scene titles, body/narration text, optional image URLs, reordering, add/remove, and per-scene seconds. Supported output ratios are 16:9, 9:16, 1:1, and 4:5; 4:5 uses a 1080×1350 canvas. The backend accepts at most 12 scenes, server-assigns dimensions from the selected aspect ratio, and requires integer durations totaling the selected video length. Both the Express/Redis worker and Vercel CPU renderer consume the validated plan; the browser renderer uses the same per-scene timings.

The CPU FFmpeg path applies a bounded zoom/pan camera move to static captures and source images. Browser mode uses WebGL for camera composition and vignette when a WebGL context is available, while retaining the Canvas 2D rasterizer as the source of text and imagery. A Canvas/MediaRecorder fallback is labeled in the result; WebGL may itself use a software implementation and is not represented as WebGPU or guaranteed hardware acceleration. WebGPU compositing is not claimed by this implementation.

### Pre-render QA and safe variations

The Studio's **Pre-render QA** panel runs deterministic storyboard heuristics for invalid durations, timeline mismatches, missing visuals, short scenes, repeated narration, narration pacing, and aspect mismatches. Critical structural issues block rendering; warnings include scene-specific evidence and a recommendation for human review. This is not visual inspection, media-rights verification, or an audio/video synchronization measurement.

Safe creative variations provide hook-focused pacing and alternative visual templates. They preserve every narration line, factual statement, image reference, scene, and the exact total timeline duration. Apply a variation and review the resulting storyboard before exporting. Actual rendered-video QA and automatic visual repair remain separate future increments.

## Vercel setup

1. Deploy the root Vite app to Vercel with `VITE_VERCEL=1` and same-origin API URLs.
2. Create a **private** Vercel Blob store and connect it to the project. On Vercel the SDK can use OIDC automatically; outside Vercel set `BLOB_READ_WRITE_TOKEN` (and, when using OIDC explicitly, `BLOB_STORE_ID`). Do not commit either value.
3. Optional narration providers: set `ELEVENLABS_API_KEY` in the Vercel project environment to enable the account's ElevenLabs voice catalog and cloud synthesis. The existing `ELEVEN_LABS_API_KEY` variable name is also accepted. Kokoro is available without that key, but its first CPU request downloads the ONNX model from Hugging Face and needs sufficient network, memory, and Function/Daemon duration. The key is used only by `/api/voices` and `/api/speech`; never expose it through `VITE_` variables.
4. Create the Queue topic `url2video-render` in region `iad1` (or set `QUEUE_REGION` consistently for both producer and Daemon). Set `RENDER_QUEUE_TOPIC` and `RENDER_QUEUE_GROUP` if different names are needed. Both clients explicitly use an unpinned deployment scope so jobs remain consumable across production rollouts.
5. Deploy a **production** or custom environment. The included `vercel.json` declares one `cpu_renderer` Daemon in `iad1`, using the repository-root Docker context and `Dockerfile.cpu`, 2 GiB memory, and a port-8080 `/health` probe. The image copies the pinned `public/phonon` assets to `/app/assets/phonon` and installs Chromium plus its Linux runtime libraries. Chromium capture is opt-in and may require increasing the Daemon to 4 GiB or more; review the memory and cost implications before enabling it. Hobby currently permits 1 GiB or 2 GiB Daemon instances; a continuously running 2 GiB instance also consumes the documented monthly Provisioned Memory quota.
6. Verify `/api/health`, then submit a render and poll its status. The Daemon stores progress in Blob and acknowledges queue deliveries only after processing. Long renders are not expected to fit in one standard Function invocation.

Daemons do not support Preview deployments, inbound HTTP/TCP traffic, persistent local storage, autoscaling, or `vercel dev` in the current beta. Use production/custom environments for live Daemon testing and run the image locally for development. `/api/health` reports `VERCEL_ENV` and `cpuDaemonSupported`; the Studio probes that endpoint and uses its browser renderer when a Daemon is unavailable, so Preview remains usable instead of forcing a failing server render. Set `CPU_DAEMON_ENABLED=1` or `0` only when a custom runtime needs an explicit override. Large MP4 and SRT files are stored in Blob, not returned as JSON Function responses. Downloads use short-lived, pathname-scoped signed URLs; the app routes do not expose store credentials.

### Universal read-only website explorer

`POST /api/explore` creates a durable `kind: "explore"` job on the existing render Queue and CPU Daemon when the current runtime supports them. Read-only mode accepts any public HTTP(S) URL; the server derives a single-site origin boundary from that URL instead of requiring `EXPLORER_ALLOWED_ORIGINS` or trusting a caller-supplied allowlist. Read-only input accepts `url`, `maxPages` (1–5), `maxDepth` (0–2), `viewport` (`desktop`, `tablet`, or `mobile`), and `includeImages`. Credentials, private network addresses, non-GET/HEAD requests, and form submissions remain blocked.

The read-only explorer uses isolated Chromium contexts, DNS-pinned bounded GET/HEAD requests, origin checks on every redirect, a 250-request/16 MiB resource budget, and viewport-only screenshots capped at 4 MiB. It records visible text, headings, links, controls, forms, and same-origin images without submitting forms or reading form values. The Studio's **Website explorer** panel and **Analyze** action start the job with the selected aspect ratio, show source-linked evidence, and can load the reusable plan into the existing editable storyboard for human review. The completed job at `GET /api/jobs/:id` contains an allowlisted evidence report and storyboard plan; raw page text, form definitions, authenticated input/reports, and signed Blob URLs are not returned. Screenshots use scoped URLs at `GET /api/jobs/:id/explorer/:page`, and authenticated journey captures are not served by that route.

### Tester fixture — no live account or OTP

Every tester can run the complete journey against the isolated real-Chromium QuickCart fixture without configuring Vercel, credentials, an OTP file, or a local OTP provider:

```sh
npm run test:quickcart-fixture
```

The command uses an in-memory QuickCart-compatible transport and dummy data only; it never contacts the live QuickCart site or API. It writes `report.json` and public screenshots under `.cache/quickcart-fixture/<run-id>/`. The report is explicitly marked `mode: "fixture"` and `liveAccount: false`. Use `--output DIR` to choose another artifact directory. Add `--video` to run the existing CPU renderer and produce MP4/SRT artifacts; that optional path requires the repository's FFmpeg and Phonon runtime assets. The default fixture command is report/storyboard only and needs only Chromium.

```sh
npm run test:quickcart-fixture -- --output /tmp/quickcart-fixture
npm run test:quickcart-fixture -- --video
```

#### Legacy opt-in authenticated QuickCart seller journey

This separately keyed flow is not needed for universal read-only exploration and is not an app integration.

The `quickcart-seller` mode is an explicit, separately authorized increment for a dedicated test account. It is not enabled by read-only exploration. The request must include `mode: "quickcart-seller"`, the QuickCart `url`, its exact `apiOrigin`, and explicit `createStore`, `createProduct`, and `createVideo` choices. The public API requires the server-side `QUICKCART_JOURNEY_KEY` and an `x-url2video-journey-key` request header; the key is never accepted as job input or returned in job state.

The Daemon also requires a dedicated test email, password, and phone number through `QUICKCART_TEST_EMAIL`, `QUICKCART_TEST_PASSWORD`, and `QUICKCART_TEST_PHONE`. Secure OTP delivery must be configured before sign-up through `QUICKCART_OTP_FILE` (a mounted file containing either a six-digit code or JSON with `email` and `otp`) or a local executable provider. For the latter, set `QUICKCART_OTP_COMMAND` and optionally `QUICKCART_OTP_ARGS` as a JSON string array. The executable is invoked without a shell, its output is captured only in memory, and failures do not include stdout or stderr. Configure only one of the file and command providers. Embedded Daemons can instead receive an `otpProvider` function and in-memory `credentials` through `runDaemon`; they are never persisted in the job. Do not put credentials or OTP values in chat, job input, logs, or reports.

Both the QuickCart site and API origins must be in `EXPLORER_ALLOWED_ORIGINS`. The journey is limited to seller sign-up, OTP verification, password sign-in, and explicitly enabled test store/product creation; custom store/product names and store slugs must remain clearly labeled as test data. Orders, payments, checkout, deletion, settings, profile, discount, and other API mutations are blocked. Private auth/dashboard screens are not uploaded or used as video evidence; only public page evidence drives the storyboard. A failed seller mutation is failed closed rather than blindly retried, and a saved report resumes at rendering without repeating seller actions.

Live Vercel Queue/Blob/Daemon and authorized external-site behavior still require production end-to-end verification. No live account, OTP, purchase, or website video is created by the local tests.

### Local CPU renderer checks

The renderer has its own lockfile. `Dockerfile.cpu` uses the repository root as context so it can share the pinned Phonon assets without duplicating them. With FFmpeg and the bundled Phonon assets available:

```bash
npm ci --prefix renderer
FFMPEG_BIN="$PWD/.cache/ffmpeg-linux" \
FFMPEG_FONT_DIR=/usr/share/fonts/truetype/dejavu \
RUN_PHONON_TESTS=1 npm test --prefix renderer
```

The real tests produce and decode an H.264/AAC MP4, check SRT captions, and synthesize non-silent PCM for Reuben, Easton, Sterling, Zoey, and Maeve. Without `FFMPEG_BIN` or `RUN_PHONON_TESTS=1`, those two integration tests are explicitly skipped. For a container check, run `docker build -f Dockerfile.cpu -t url2video-cpu .` and start the container with the Queue/Blob environment; Docker is not available in this sandbox, so the container build remains a deployment-time check.

## Browser fallback

The browser mode uses deterministic Mediabunny/WebCodecs MP4 rendering with fixed canvas frames, optional generated music, editable script text and storyboard timings, burned-in captions, and SRT downloads. Choose Reuben, Easton, Sterling, Zoey, or Maeve for on-device Phonon narration. When an API is configured, the picker also offers eight Kokoro voices and the configured ElevenLabs account's voices; `/api/speech` synthesizes those remotely and returns WAV audio to the existing browser audio pipeline. ElevenLabs requires `ELEVENLABS_API_KEY` or the `ELEVEN_LABS_API_KEY` alias, while Kokoro's first load downloads its model. WebGL camera compositing is used when available; a clearly labeled Canvas 2D/MediaRecorder compatibility path is used when WebCodecs or WebGL is unavailable, and some Chromium builds need a smaller canvas for that path. A self-contained eSpeak-NG voice is used and labeled when the selected neural narration is unavailable.

### Production boundaries

- Vercel Blob job updates use ETag conditional writes with a bounded retry for ordinary updates; revisioned analysis receipts use compare-and-swap and reject stale cursors. Local file updates are serialized and replaced atomically. This protects cancellation/progress and pagination updates across processes, but live Blob behavior still requires production verification.
- Browser previews and the browser encoder load external image URLs directly. Route untrusted imagery through a bounded DNS-pinned media proxy before treating the browser path as SSRF-safe; the server-side page, image, and Chromium fetchers already use pinned transports.

The pinned model and voice files live in `public/phonon`. Vite serves that directory as `/phonon`, and the Daemon reads the same files from its container at `/app/assets/phonon`; the assets are not duplicated. If neural narration is unavailable in the browser, the compatibility voice is labeled. Cross-origin websites cannot always be captured by a browser.

## Open-source stack

- [Phonon 31m](https://huggingface.co/gradium/phonon-31m-en) — Apache-2.0 English narration, loaded through `phonon-tts` (MIT OR Apache-2.0).
- [Kokoro-82M](https://github.com/hexgrad/kokoro) — Apache-2.0 open-weight narration with selectable voices, loaded through `kokoro-js` on the API/renderer CPU.
- [Sharp](https://github.com/lovell/sharp) — server-side image decoding and SVG/raster visual assets.
- [FFmpeg](https://ffmpeg.org/) — H.264/AAC encoding, CPU camera movement, captions, and audio mixing.
- [Playwright](https://playwright.dev/) and [Chromium](https://www.chromium.org/) — optional real public-page screenshots with pinned request routing.
- [eSpeak-NG](https://github.com/espeak-ng/espeak-ng) — offline browser compatibility narration (GPL-3.0-or-later).
- [Modal](https://modal.com/docs), [ComfyUI](https://github.com/Comfy-Org/ComfyUI), [Diffusers](https://github.com/huggingface/diffusers), and [Wan2.2](https://github.com/Wan-Video/Wan2.2) — legacy optional GPU image/video pipeline. Wan2.2 requires the Modal A100-80GB configuration; it is not run on Vercel CPU Daemons.
- [HyperFrames](https://github.com/heygen-com/hyperframes) and [Piper](https://github.com/OHF-Voice/piper1-gpl) — legacy browser/worker motion-graphics and narration options.

ElevenLabs is a separate cloud voice provider, not an open-source model. Its voices are fetched from the account's API and synthesis requires the server-side `ELEVENLABS_API_KEY` or `ELEVEN_LABS_API_KEY` alias; usage may incur provider charges. Piper remains available in the legacy worker as described in [`worker/README.md`](worker/README.md).

Modal model weights and neural voice files are intentionally not committed to the legacy GPU recipe. The pinned Phonon assets are tracked once in `public/phonon` with their license. Kokoro model files are downloaded at runtime and are not committed.

## Local development

Requirements: Node.js 22.17+ (the Daemon image uses Node 24), Python 3.11+ for the legacy worker, and FFmpeg for remote/local encoding. Chromium capture additionally needs the Linux libraries installed by `Dockerfile.cpu`, or an existing `CHROMIUM_EXECUTABLE_PATH`. The browser renderer requires a current browser with WebAssembly SIMD and module workers for neural narration, Canvas, Web Audio, and either WebCodecs or MediaRecorder for video; WebGL is optional and has a labeled Canvas fallback.

```bash
npm install
npm install --prefix server
python3 -m venv .venv
.venv/bin/pip install -r worker/requirements.txt
npm run dev
```

With no `VITE_API_URL`, the frontend uses the narrated browser renderer. For the queued analysis + hybrid flow, set `VITE_API_URL=same-origin`, configure Redis, and start the legacy worker as described in [`worker/README.md`](worker/README.md). For Vercel Functions locally, use the Vercel CLI or an equivalent Node HTTP adapter; the Daemon itself must be run as its container because `vercel dev` does not support it.

## Legacy Docker Compose / Modal GPU

The older GPU path remains in `worker/`, `server/`, `docker-compose.yml`, and `worker/modal_app.py`. It uses Redis, a shared artifact volume, ComfyUI/Diffusers/Wan2.2, Piper, HyperFrames, and FFmpeg. It is not the selected Vercel CPU deployment and should not be confused with the Daemon path.

```bash
cp .env.example .env
# Edit the legacy worker settings, then:
docker compose up --build redis api worker
```

The Modal recipe requests an A100-80GB and mounts a persistent Modal Volume. It requires separate Modal credentials and paid GPU usage; no Modal deployment is performed by the Vercel CPU setup. See [`worker/README.md`](worker/README.md) for that legacy configuration.

## API

| Method | Endpoint | Purpose |
| --- | --- | --- |
| `GET` | `/api/meta?url=…` | Return basic link metadata for the studio |
| `POST` | `/api/analyze` | Read a bounded public page/profile; pass `cursor` to resume |
| `POST` | `/api/jobs` | Create a validated Vercel CPU render job |
| `POST` | `/api/explore` | Create a universal read-only explorer job, or a separately keyed legacy seller journey |
| `GET` | `/api/jobs/:id/explorer/:page` | Download a private explorer screenshot |
| `GET` | `/api/voices` | List local voices and, when configured, ElevenLabs account voices |
| `POST` | `/api/speech` | Synthesize Kokoro/ElevenLabs narration as mono WAV |
| `GET` | `/api/jobs/:id` | Poll durable status, stage, progress, and download URLs |
| `POST` | `/api/jobs/:id/cancel` | Cancel a queued/active job |
| `GET` | `/api/jobs/:id/download` | Download the completed MP4 (signed redirect on Vercel) |
| `GET` | `/api/jobs/:id/captions` | Download the SRT captions (signed redirect on Vercel) |
| `GET` | `/api/health` | API, storage, queue, environment, and CPU-Daemon capability health |

The legacy `/api/worker/claim`, `/api/worker/jobs/:id`, and `/api/worker/jobs/:id/retry` routes belong only to the authenticated Redis/worker deployment. Claims use ownership tokens and stale-claim recovery; public job responses omit those tokens. The Vercel Daemon instead polls `url2video-render` directly.

## Tests

```bash
npm run build
npm test
# Full renderer integration with local FFmpeg and Phonon:
FFMPEG_BIN="$PWD/.cache/ffmpeg-linux" \
FFMPEG_FONT_DIR=/usr/share/fonts/truetype/dejavu \
RUN_PHONON_TESTS=1 npm test --prefix renderer
.venv/bin/python -m unittest discover -s worker -p 'test_*.py' -v
.venv/bin/python -m py_compile worker/*.py
```

The tests cover validation, edited storyboard timing, atomic claim recovery and retry limits, worker authentication/fencing, DNS pinning, command construction, captions, placeholder assets, cursor safety, real Chromium screenshots, WebGL pixel readback, real MP4/audio decoding with camera movement, narration voices when their assets are enabled, and mocked ElevenLabs/Kokoro provider requests. Mocked provider tests and local renders are not evidence of a live ElevenLabs account, a live Vercel Queue/Blob/Daemon deployment, live Redis integration, GPU inference, or access to a real social profile; those require the production services and a publicly reachable target.

For a local FFmpeg binary, set `FFMPEG_BIN` to an executable (the test suite does not download one). Chromium tests use the npm-packaged runtime and skip explicitly if the host lacks its Linux libraries; the CPU Docker image installs them. No deployment is performed by the test suite.
