# URL2VIDEO — URL to narrated video

URL2VIDEO turns a public URL or public profile into a narrated MP4 with SRT captions. The selected production path is **Vercel Functions + a Vercel CPU Daemon + FFmpeg**. Browser rendering and the older Modal/GPU worker remain available as local/legacy fallbacks; they are not required for the Vercel CPU path.

## Selected Vercel CPU architecture

```text
React / Vite frontend
        |
        +-- POST /api/analyze
        |       bounded public-page/profile reader
        |       cursor-based resumable pagination
        |
        +-- POST /api/jobs
        |       validated render request -> Vercel Queue url2video-render
        |
        +-- GET /api/jobs/:id       durable status and progress
        |     POST /api/jobs/:id/cancel
        |
        v
Vercel Daemon (renderer/)
        |
        +-- source images or designed placeholders (no GPU AI clips)
        +-- server-side Phonon 31m CPU narration (five voices)
        +-- music mixing, burned-in captions, FFmpeg H.264/AAC
        |
        v
Private Vercel Blob -> scoped signed MP4/SRT downloads
```

The frontend uses this path when `VITE_VERCEL=1`. It sends relative `/api` URLs, so the same deployment can serve the UI and Functions. `VITE_API_URL=same-origin` is also useful for the local Vite proxy. The browser renderer is used only when neither Vercel nor the hybrid API is configured, or when the user explicitly chooses the browser fallback in a hybrid deployment.

### Public pages and profiles

The reader accepts ordinary public HTTP(S) pages and supported public Instagram, TikTok, and YouTube profiles. It extracts headings, paragraphs, metadata, images, source links, and a bounded set of public posts. It does not execute page JavaScript, log in, or access private/login-only content. Profile pagination uses a validated cursor and explicit coverage states such as `public-profile-complete` and `public-profile-incomplete`; incomplete profiles cannot be rendered as though the whole profile had been read. Raw page text is not returned to the browser. Redirects, credentials, private IP addresses, oversized HTML, and URLs outside the requested profile are rejected.

The API supports resuming an analysis by passing the previous response's `nextCursor` as `cursor` with the same URL. The browser client follows cursors automatically during a normal analysis and retains the last cursor in the same browser session; a failed or interrupted analysis can be resumed by clicking Analyze again. Coverage warnings are shown in the studio and must be addressed before profile rendering is enabled.

## Vercel setup

1. Deploy the root Vite app to Vercel with `VITE_VERCEL=1` and same-origin API URLs.
2. Create a **private** Vercel Blob store and connect it to the project. On Vercel the SDK can use OIDC automatically; outside Vercel set `BLOB_READ_WRITE_TOKEN` (and, when using OIDC explicitly, `BLOB_STORE_ID`). Do not commit either value.
3. Create the Queue topic `url2video-render` in region `iad1` (or set `QUEUE_REGION` consistently for both producer and Daemon). Set `RENDER_QUEUE_TOPIC` and `RENDER_QUEUE_GROUP` if different names are needed. Both clients explicitly use an unpinned deployment scope so jobs remain consumable across production rollouts.
4. Deploy a **production** or custom environment. The included `vercel.json` declares one `cpu_renderer` Daemon in `iad1`, using the repository-root Docker context and `Dockerfile.cpu`, 2 GiB memory, and a port-8080 `/health` probe. The image copies the pinned `public/phonon` assets to `/app/assets/phonon`. Hobby currently permits 1 GiB or 2 GiB Daemon instances; a continuously running 2 GiB instance also consumes the documented monthly Provisioned Memory quota.
5. Verify `/api/health`, then submit a render and poll its status. The Daemon stores progress in Blob and acknowledges queue deliveries only after processing. Long renders are not expected to fit in one standard Function invocation.

Daemons do not support Preview deployments, inbound HTTP/TCP traffic, persistent local storage, autoscaling, or `vercel dev` in the current beta. Use production/custom environments for live Daemon testing and run the image locally for development. Large MP4 and SRT files are stored in Blob, not returned as JSON Function responses. Downloads use short-lived, pathname-scoped signed URLs; the app routes do not expose store credentials.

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

The browser mode uses deterministic Mediabunny/WebCodecs MP4 rendering with fixed canvas frames, on-device English narration (Phonon 31m), optional generated music, editable script text, burned-in captions, and SRT downloads. Choose Reuben, Easton, Sterling, Zoey, or Maeve in the studio for natural neural narration. A clearly labeled Canvas/MediaRecorder compatibility path is used when WebCodecs is unavailable; some Chromium builds need a smaller canvas for that path. A self-contained eSpeak-NG voice is used and labeled when neural narration is unavailable.

The pinned model and voice files live in `public/phonon`. Vite serves that directory as `/phonon`, and the Daemon reads the same files from its container at `/app/assets/phonon`; the assets are not duplicated. If neural narration is unavailable in the browser, the compatibility voice is labeled. Cross-origin websites cannot always be captured by a browser.

## Open-source stack

- [Phonon 31m](https://huggingface.co/gradium/phonon-31m-en) — Apache-2.0 English narration, loaded through `phonon-tts` (MIT OR Apache-2.0).
- [Sharp](https://github.com/lovell/sharp) — server-side image decoding and SVG/raster visual assets.
- [FFmpeg](https://ffmpeg.org/) — H.264/AAC encoding, transitions, captions, and audio mixing.
- [eSpeak-NG](https://github.com/espeak-ng/espeak-ng) — offline browser compatibility narration (GPL-3.0-or-later).
- [Modal](https://modal.com/docs), [ComfyUI](https://github.com/Comfy-Org/ComfyUI), [Diffusers](https://github.com/huggingface/diffusers), and [Wan2.2](https://github.com/Wan-Video/Wan2.2) — legacy optional GPU image/video pipeline. Wan2.2 requires the Modal A100-80GB configuration; it is not run on Vercel CPU Daemons.
- [HyperFrames](https://github.com/heygen-com/hyperframes) and [Piper](https://github.com/OHF-Voice/piper1-gpl) — legacy browser/worker motion-graphics and narration options.

Modal model weights and neural voice files are intentionally not committed to the legacy GPU recipe. The pinned Phonon assets are tracked once in `public/phonon` with their license.

## Local development

Requirements: Node.js 20+ (the Daemon image uses Node 24), Python 3.11+ for the legacy worker, and FFmpeg for remote/local encoding. The browser renderer requires a current browser with WebAssembly SIMD and module workers for neural narration, Canvas, Web Audio, and either WebCodecs or MediaRecorder for video.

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
| `GET` | `/api/jobs/:id` | Poll durable status, stage, progress, and download URLs |
| `POST` | `/api/jobs/:id/cancel` | Cancel a queued/active job |
| `GET` | `/api/jobs/:id/download` | Download the completed MP4 (signed redirect on Vercel) |
| `GET` | `/api/jobs/:id/captions` | Download the SRT captions (signed redirect on Vercel) |
| `GET` | `/api/health` | API, storage, renderer, and queue health |

The legacy `/api/worker/claim` and `/api/worker/jobs/:id` routes belong only to the Redis/worker deployment. The Vercel Daemon instead polls `url2video-render` directly.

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

The tests cover validation, storyboard timing, job lifecycle, cancellation, command construction, captions, placeholder assets, cursor safety, real MP4/audio decoding, and all five narration voices. Mocked crawler tests and local renders are not evidence of a live Vercel Queue/Blob/Daemon deployment or of access to a real social profile; those require the production services and a publicly reachable target.
