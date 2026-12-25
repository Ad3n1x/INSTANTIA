"""Lazy Diffusers backend for Wan2.2 A14B video generation.

The heavy ML dependencies are imported only when a real generation is requested.
This keeps unit tests and the browser-only development path lightweight.
"""

import gc
from pathlib import Path

from media import run_command


DEFAULT_NEGATIVE_PROMPT = (
    'Bright tones, overexposed, static, blurred details, subtitles, low quality, '
    'JPEG compression residue, ugly, incomplete anatomy, deformed hands, '
    'fused fingers, messy background, walking backwards'
)


def normalize_frame_count(value):
    """Wan's causal VAE expects 4n+1 frames; 17 is the shortest useful clip."""
    value = max(17, int(value))
    return ((value - 1) // 4) * 4 + 1


def chunk_frame_counts(total, maximum=81):
    """Split a requested clip into Wan's roughly five-second A14B segments."""
    total = normalize_frame_count(total)
    maximum = normalize_frame_count(maximum)
    counts = []
    remaining = total
    while remaining > maximum:
        counts.append(maximum)
        # Each segment has a leading frame; the final assembly trims to scene duration.
        remaining -= maximum - 1
    counts.append(normalize_frame_count(remaining))
    return counts


def compatible_dimensions(pipe, width, height):
    """Round dimensions to the VAE/patch grid required by the selected Wan model."""
    modifier = int(pipe.vae_scale_factor_spatial * pipe.transformer.config.patch_size[1])
    modifier = max(1, modifier)
    width = max(modifier, (int(width) // modifier) * modifier)
    height = max(modifier, (int(height) // modifier) * modifier)
    return width, height


class WanDiffusersClient:
    """Small generate() compatible client used by the existing pipeline."""

    def __init__(self, settings):
        self.settings = settings
        self.model_id = settings.wan_model_id
        self.t2v_model_id = settings.wan_t2v_model_id
        self._pipeline = None
        self._pipeline_kind = None
        self._torch = None

    def _unload_pipeline(self):
        self._pipeline = None
        self._pipeline_kind = None
        gc.collect()
        if self._torch is not None and self._torch.cuda.is_available():
            self._torch.cuda.empty_cache()

    def _get_pipeline(self, image_required):
        kind = 'i2v' if image_required else 't2v'
        if self._pipeline is not None and self._pipeline_kind == kind:
            return self._pipeline

        import torch
        from diffusers import AutoencoderKLWan, WanImageToVideoPipeline, WanPipeline
        from transformers import CLIPVisionModel

        self._torch = torch
        self._unload_pipeline()
        model_id = self.model_id if image_required else self.t2v_model_id
        dtype = torch.bfloat16
        vae = AutoencoderKLWan.from_pretrained(
            model_id, subfolder='vae', dtype=torch.float32,
        )
        if image_required:
            image_encoder = CLIPVisionModel.from_pretrained(
                model_id, subfolder='image_encoder', dtype=torch.float32,
            )
            pipe = WanImageToVideoPipeline.from_pretrained(
                model_id, vae=vae, image_encoder=image_encoder, dtype=dtype,
            )
        else:
            pipe = WanPipeline.from_pretrained(model_id, vae=vae, dtype=dtype)

        if self.settings.wan_offload:
            pipe.enable_model_cpu_offload()
        else:
            pipe.to(self.settings.wan_device)
        self._pipeline = pipe
        self._pipeline_kind = kind
        return pipe

    def _last_frame(self, video_path, output_path):
        output_path = Path(output_path)
        run_command([
            self.settings.ffmpeg_binary, '-y', '-sseof', '-0.2',
            '-i', str(video_path), '-frames:v', '1', str(output_path),
        ])
        if not output_path.exists():
            raise RuntimeError('Could not extract the last Wan frame')
        return output_path

    def _concatenate(self, paths, output_path):
        output_path = Path(output_path)
        command = [self.settings.ffmpeg_binary, '-y']
        filters = []
        labels = []
        for index, path in enumerate(paths):
            command.extend(['-i', str(path)])
            filters.append(
                f'[{index}:v]fps={self.settings.wan_fps},format=yuv420p,setsar=1[v{index}]'
            )
            labels.append(f'[v{index}]')
        filters.append(''.join(labels) + f'concat=n={len(paths)}:v=1:a=0[outv]')
        command.extend([
            '-filter_complex', ';'.join(filters), '-map', '[outv]', '-an',
            '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '18',
            '-pix_fmt', 'yuv420p', str(output_path),
        ])
        run_command(command)
        if not output_path.exists():
            raise RuntimeError('Wan segment concatenation did not create an MP4')
        return output_path

    def generate(self, destination, prompt='', image_path=None, seed=0, width=832, height=480, frames=81):
        destination = Path(destination)
        destination.mkdir(parents=True, exist_ok=True)
        counts = chunk_frame_counts(frames, self.settings.wan_max_frames)
        # Once a scene starts with an image, use its last frame for the next segment.
        # Text-only scenes stay on the T2V pipeline to avoid swapping multi-GB models.
        use_image_conditioning = image_path is not None
        condition_path = Path(image_path) if image_path else None
        chunk_paths = []

        for index, frame_count in enumerate(counts):
            pipe = self._get_pipeline(use_image_conditioning)
            width, height = compatible_dimensions(pipe, width, height)
            kwargs = {
                'prompt': prompt,
                'negative_prompt': self.settings.wan_negative_prompt or DEFAULT_NEGATIVE_PROMPT,
                'height': height,
                'width': width,
                'num_frames': frame_count,
                'num_inference_steps': self.settings.wan_steps,
                'guidance_scale': self.settings.wan_guidance_scale,
                'generator': self._torch.Generator(
                    device=self.settings.wan_device,
                ).manual_seed(seed + index),
            }
            if self.settings.wan_guidance_scale_2 is not None:
                kwargs['guidance_scale_2'] = self.settings.wan_guidance_scale_2
            if use_image_conditioning:
                from PIL import Image, ImageOps

                with Image.open(condition_path) as source:
                    kwargs['image'] = ImageOps.fit(
                        source.convert('RGB'), (width, height),
                        method=Image.Resampling.LANCZOS,
                    )
            output = pipe(**kwargs).frames[0]
            chunk_path = destination / f'chunk-{index:03d}.mp4'
            from diffusers.utils import export_to_video
            export_to_video(output, str(chunk_path), fps=self.settings.wan_fps)
            if not chunk_path.exists():
                raise RuntimeError('Wan completed without creating a video clip')
            chunk_paths.append(chunk_path)
            if use_image_conditioning and index + 1 < len(counts):
                condition_path = self._last_frame(
                    chunk_path, destination / f'last-frame-{index:03d}.png',
                )

        if len(chunk_paths) == 1:
            return chunk_paths
        return [self._concatenate(chunk_paths, destination / 'scene.mp4')]
