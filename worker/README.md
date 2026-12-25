# Legacy hybrid GPU worker

> This worker is a local/legacy fallback, not the selected Vercel CPU path. The
> production architecture is Vercel Functions + `renderer/daemon.js` + FFmpeg +
> Vercel Queue/Blob; see the root README. Wan2.2 requires the Modal GPU recipe
> below and is not run on a Vercel CPU Daemon.

The worker is provider-agnostic. It polls the Node API over HTTP and can run in Docker, on a local GPU, or in the included Modal deployment.

## Pipeline

1. Claim a job from the API. Analysis-only jobs read a bounded public page and finish with key points, images, sources, and coverage warnings.
2. For render jobs without a completed `analysisJobId`, read and analyze the page before building the storyboard; blocked pages fall back to the existing metadata plan.
3. Download the source thumbnail/screenshot, or generate an image through an optional ComfyUI workflow.
4. Generate AI clips with Wan2.2 A14B through Diffusers, or with a model-specific ComfyUI workflow.
5. Synthesize narration with Piper and write SRT captions.
6. Render an HTML/GSAP/CSS composition with HyperFrames when configured, then encode a final H.264/AAC MP4 with FFmpeg.

The public reader uses only HTTP(S), rejects credentials and non-public destinations, follows at most five redirects, and limits HTML to 2 MB. DNS answers are validated and the connection is pinned to those addresses, including after redirects. Supported social profile pages can include at most five visible public post links. JavaScript-only, private, paywalled, and blocked content is reported as unavailable rather than inferred. See `page_reader.py` and `plan.py` for the deterministic extraction and storyboard rules.

Worker claims are atomic and recoverable. `WORKER_TOKEN` authenticates the worker, and each claim returns a short-lived ownership token that the worker sends on updates and retries. Stale claims are requeued after `JOB_PROCESSING_TIMEOUT_MS` (default 30 minutes); failed deliveries are retried up to `JOB_MAX_ATTEMPTS` (default 3). Production containers require the token. Set `WEB_ORIGIN` explicitly for a cross-origin frontend rather than relying on allow-all CORS.

Long scenes are split into Wan's approximately five-second A14B segments. When an input image is available, the last generated frame conditions the next segment. Text-only scenes use the Wan2.2 T2V pipeline. The final assembler trims and loops segments to the storyboard duration.

## Modal: Wan2.2 A14B on a GPU

`modal_app.py` deploys one warm Modal container with:

- an A100-80GB GPU;
- Express API, private Redis, and the Python worker;
- a Modal Volume for artifacts, Redis data, voice files, and model caches;
- Wan2.2 I2V A14B and T2V A14B through Diffusers;
- Piper narration and HyperFrames/FFmpeg rendering.

The selected model is **Wan2.2 A14B**, the quality-first fully open-weights option in this pipeline. Wan2.2 is Apache-2.0 licensed. Model weights are downloaded at runtime and are not committed to this repository. Modal GPU usage requires an account and a valid payment method.

Authenticate the Modal CLI in your own environment, then deploy:

```bash
python3 -m venv .venv
.venv/bin/pip install -r worker/requirements-modal.txt
.venv/bin/modal token new       # browser authentication; do not paste tokens in chat
.venv/bin/modal deploy worker/modal_app.py
```

The deployment prints the public API URL. Set that URL as `VITE_API_URL` when deploying the React frontend. Do not use a localhost URL in the browser.

The recipe generates an internal worker token automatically. It does not require a Modal secret for the core pipeline. The first real generation downloads multi-gigabyte model files and can take a long time; subsequent containers reuse the volume cache. GPU inference, model download, Piper, HyperFrames, and the final MP4 have not been executed in the development sandbox.

To change the runtime, edit `worker/modal_app.py` and redeploy. Keep `max_containers=1` unless you also replace the in-container Redis/artifact setup with shared infrastructure.

## ComfyUI / Docker path

1. Start ComfyUI on a GPU machine and set `COMFYUI_URL`.
2. Supply model-specific workflow JSON files. The client replaces `{{PROMPT}}`, `{{IMAGE}}`, `{{SEED}}`, `{{WIDTH}}`, `{{HEIGHT}}`, and `{{FRAMES}}`.
3. Set `COMFYUI_VIDEO_WORKFLOW` for image-to-video and optionally `COMFYUI_IMAGE_WORKFLOW` for text-to-image scenes.
4. Install a Piper voice and set `PIPER_MODEL` plus `PIPER_COMMAND`.
5. Set `HYPERFRAMES_COMMAND` to use HyperFrames, for example `npx hyperframes render {composition} --output {output}`.
6. Share `ARTIFACT_DIR` between the API and worker, or upload artifacts to object storage and return an `outputUrl`.

`MOCK_MODE=1` skips model calls and uses generated placeholder images for local pipeline testing. It still requires FFmpeg for the final MP4. `ALLOW_FALLBACK=1` allows FFmpeg assembly if HyperFrames is unavailable; set it to `0` in production when HyperFrames is required.

## Diffusers locally

Install the optional GPU dependencies with `pip install -r worker/requirements-modal.txt`, then set:

```bash
VIDEO_BACKEND=diffusers
WAN_MODEL_ID=Wan-AI/Wan2.2-I2V-A14B-Diffusers
WAN_T2V_MODEL_ID=Wan-AI/Wan2.2-T2V-A14B-Diffusers
WAN_DEVICE=cuda
WAN_OFFLOAD=1
WAN_STEPS=40
WAN_MAX_FRAMES=81
```

The default ComfyUI path remains available for existing deployments. Review each model's license and the source content's usage rights before deployment.
