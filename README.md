# URL2VIDEO — hybrid AI video studio

URL2VIDEO turns a URL into a narrated MP4 with an SRT caption file using a hybrid open-source pipeline. The current repository contains both the original browser fallback and a production-oriented API/GPU-worker architecture.

## Architecture

```text
Vercel / React frontend
        |
        +-- Analyze: POST /api/analyze
        |          |
        |          v
        |    Express API ---- job queue (Redis in production, memory for local tests)
        |          |
        |          v
        |    Python analysis worker: bounded public-page reader
        |          |
        |          +-- key points, images, sources, and coverage warnings
        |          |
        |          +-- optional analysisJobId reused by the render job
        |
        +-- Generate: POST /api/jobs
                   |
                   v
        Python GPU worker (provider agnostic)
                   |
                   +-- Wan2.2 A14B / Diffusers or ComfyUI     (AI image/video clips)
        +-- Piper                                 (local narration)
        +-- HyperFrames + GSAP/CSS                (motion graphics)
        +-- FFmpeg                                (MP4 encoding and audio mix)
        |
        v
Shared artifact volume or object storage -> download URL
```

When the API is configured, **Analyze** queues a worker analysis instead of asking the browser to bypass CORS. The reader extracts visible headings, paragraphs, images, and source URLs, then creates key points and a content-aware storyboard. For supported public Instagram, TikTok, and YouTube profile pages it can read up to five visible public post links; coverage and blocked-page warnings are shown in the studio. It does not execute JavaScript, access private/login-only content, or claim to have read an entire feed when only a sample is available. A render job can reuse the completed analysis through `analysisJobId`; if page reading fails, the render falls back to the existing metadata plan.

The frontend uses the hybrid API when `VITE_API_URL` is set and Hybrid GPU mode is selected. Set it to `same-origin` (or `/`) to use relative `/api` requests with the Vite dev/preview proxy, or set a publicly reachable API URL. The browser mode uses deterministic Mediabunny/WebCodecs MP4 rendering with fixed canvas frames, on-device English narration (Phonon 31m), optional generated music, editable script text, burned-in captions, and SRT downloads. Choose Reuben, Easton, Sterling, Zoey, or Maeve in the browser studio for natural neural narration. A clearly labeled Canvas/MediaRecorder compatibility path is used when WebCodecs is unavailable; some Chromium builds need a smaller canvas for that path. Narration and music are mixed into the audio track so they are present in preview and downloads. The pinned model and voice files are served from `public/phonon` on the app's own origin; if neural narration is unavailable, a self-contained eSpeak-NG compatibility voice is used and clearly labeled as a fallback. This browser flow does not pretend that a GPU pipeline is running, and cross-origin websites cannot always be captured by a browser.

## Open-source stack

- [ComfyUI](https://github.com/Comfy-Org/ComfyUI) — modular model orchestration and API.
- [Diffusers](https://github.com/huggingface/diffusers) — official Wan2.2 inference pipelines.
- [Wan2.2](https://github.com/Wan-Video/Wan2.2) — the default quality-first A14B model, Apache-2.0 licensed. HunyuanVideo-1.5 remains available through ComfyUI. Check the specific model/weight license before commercial use.
- [Modal](https://modal.com/docs) — the selected managed GPU runtime; the included recipe requests an A100-80GB.
- [HyperFrames](https://github.com/heygen-com/hyperframes) — Apache-2.0 HTML/CSS/JS-to-video rendering.
- [FFmpeg](https://ffmpeg.org/) — encoding, transitions, captions, and audio mixing.
- [Piper](https://github.com/OHF-Voice/piper1-gpl) — local neural text-to-speech; the current repository is GPL-3.0.
- [Phonon 31m](https://huggingface.co/gradium/phonon-31m-en) — Apache-2.0 English narration for the browser fallback, loaded through `phonon-tts` (MIT OR Apache-2.0).
- [eSpeak-NG](https://github.com/espeak-ng/espeak-ng) — self-contained offline compatibility narration when the neural model cannot be downloaded (GPL-3.0-or-later).

Modal model weights and neural voice files are intentionally not committed; the Modal recipe downloads them at runtime. The eSpeak-NG compatibility data ships as an npm dependency.

## Local development

Requirements: Node.js 20+, Python 3.11+, and FFmpeg for the remote actual rendering. The browser renderer requires a current browser with WebAssembly SIMD and module workers for neural narration, Canvas, Web Audio, and either WebCodecs or MediaRecorder for video. The eSpeak-NG compatibility voice is bundled with the app and does not require a model download.

```bash
npm install
npm install --prefix server
python3 -m venv .venv
.venv/bin/pip install -r worker/requirements.txt
npm run dev
```

`npm run dev` starts Vite and the API. With no `VITE_API_URL`, the frontend uses its narrated browser renderer. For the queued analysis + hybrid flow, set `VITE_API_URL=same-origin` and optionally `API_PROXY_TARGET` (default `http://127.0.0.1:8787`), configure Redis, and start the worker as described below. The browser then calls relative `/api` URLs and Vite proxies them server-side. Alternatively, set `VITE_API_URL` to a publicly reachable API URL. Choose Hybrid GPU mode in the studio. Browser fallback output is MP4 when WebCodecs is available and may be WebM rather than MP4 depending on the compatibility recorder; the download is labeled with its actual format.

## Docker Compose: API + queue + worker

```bash
cp .env.example .env
# Edit .env: set WORKER_TOKEN, ComfyUI URL/workflows, Piper voice, and API URL.
docker compose up --build redis api worker
```

The Compose file shares an `artifacts` volume between API and worker and does not expose Redis publicly. The worker can instead run on a separate GPU provider; in that case use object storage or another shared artifact mechanism and return `outputUrl` from the worker.

### GPU/model configuration

1. Run ComfyUI on a GPU machine and set `COMFYUI_URL`.
2. Add a HunyuanVideo or Wan image-to-video workflow and set `COMFYUI_VIDEO_WORKFLOW`.
3. Optionally add a text-to-image workflow and set `COMFYUI_IMAGE_WORKFLOW`.
4. Install Piper and a voice, then set `PIPER_MODEL` and `PIPER_COMMAND`.
5. Set `HYPERFRAMES_COMMAND` for HyperFrames rendering, or leave it empty for the FFmpeg assembly path.
6. Set `ALLOW_FALLBACK=0` if HyperFrames is mandatory for production.

The workflow client replaces `{{PROMPT}}`, `{{IMAGE}}`, `{{SEED}}`, `{{WIDTH}}`, `{{HEIGHT}}`, and `{{FRAMES}}`. See `worker/README.md` for details.

## Modal GPU deployment

The selected production path is **Wan2.2 A14B through Diffusers on Modal**, using an A100-80GB GPU. `worker/modal_app.py` starts the Express API, private Redis, and Python worker in one warm container and mounts a persistent Modal Volume. It includes Piper narration and HyperFrames/FFmpeg rendering.

Authenticate the Modal CLI in your own environment, then run:

```bash
.venv/bin/pip install -r worker/requirements-modal.txt
.venv/bin/modal token new
.venv/bin/modal deploy worker/modal_app.py
```

Use the public API URL printed by Modal as `VITE_API_URL` for the frontend. The first generation downloads multi-gigabyte weights and can take a long time. Modal GPU usage requires an account and payment method. No Modal deployment has been performed from this sandbox because its CLI is not authenticated.

### GitHub Actions deployment

The repository includes `.github/workflows/deploy-modal.yml` for a manual, validated Modal deployment. After merging this branch into `main` (so GitHub can register the workflow), add these repository secrets under **Settings → Secrets and variables → Actions**:

- `MODAL_TOKEN_ID`
- `MODAL_TOKEN_SECRET`

Then open **Actions → Deploy URL2VIDEO to Modal → Run workflow**. The workflow checks the credentials, runs the worker tests, deploys the app, and lists the deployed Modal apps. Do not commit or paste the token values. The workflow is manual so it does not start paid GPU deployments on every push.

See [`worker/README.md`](worker/README.md) for the ComfyUI/Docker alternative and runtime configuration.

## API

| Method | Endpoint | Purpose |
| --- | --- | --- |
| `GET` | `/api/meta?url=…` | Return basic link metadata for the studio |
| `POST` | `/api/analyze` | Queue bounded public-page/profile analysis |
| `POST` | `/api/jobs` | Create a validated hybrid render job; optionally pass `analysisJobId` |
| `GET` | `/api/jobs/:id` | Poll status, stage, progress, and download URL |
| `POST` | `/api/jobs/:id/cancel` | Cancel a queued/active job |
| `GET` | `/api/jobs/:id/download` | Download the completed MP4 |
| `GET` | `/api/jobs/:id/captions` | Download the SRT captions |
| `POST` | `/api/worker/claim` | Claim the next job (worker token required in production) |
| `POST` | `/api/worker/jobs/:id` | Report worker progress or artifacts |
| `GET` | `/api/health` | API and queue health |

Set `REDIS_URL` for a multi-replica production API. Set `WORKER_TOKEN` and use TLS between the API and worker. The worker blocks credentials, private-network page/asset URLs, excessive redirects, and HTML responses over 2 MB; profile reading is capped at five posts. The API confines downloads to its artifact directory and does not expose the reader’s raw document text to the browser.

## Frontend deployment

Build and deploy the root Vite app on Vercel with `VITE_API_URL` pointing to the publicly reachable API. Vercel's static frontend cannot run the GPU model, Piper, or FFmpeg rendering; use the Modal recipe (or another persistent GPU host) for those services.

## Tests

```bash
npm run build
npm test
.venv/bin/python -m unittest discover -s worker -p 'test_*.py' -v
.venv/bin/python -m py_compile worker/*.py
```

The tests cover validation, storyboard timing, job lifecycle, cancellation, command construction, captions, placeholder assets, and Wan frame/dimension rules. The Modal recipe can be import-checked with the optional Modal SDK. GPU inference, model download, HyperFrames rendering, and cloud deployment require the external services and credentials described above and were not executed in the development sandbox.
