import re
from pathlib import Path

from api import WorkerClient
from comfy import ComfyUIClient
from media import (
    assemble_ffmpeg,
    build_narration_track,
    download_file,
    mix_music,
    render_hyperframes,
    synthesize_narration,
    write_hyperframes_composition,
    write_placeholder_png,
    write_srt,
)
from page_reader import analyze_public_page
from plan import build_plan


class JobCancelled(RuntimeError):
    pass


class Pipeline:
    def __init__(self, settings, client=None):
        self.settings = settings
        self.client = client or WorkerClient(settings.api_url, settings.worker_token)
        self.video_client = None
        self.image_client = None
        if not settings.mock_mode and settings.video_backend == 'diffusers':
            from wan import WanDiffusersClient
            self.video_client = WanDiffusersClient(settings)
        elif not settings.mock_mode and settings.video_workflow:
            self.video_client = ComfyUIClient(settings.comfyui_url, settings.video_workflow)
        if not settings.mock_mode and settings.image_workflow:
            self.image_client = ComfyUIClient(settings.comfyui_url, settings.image_workflow)

    def update(self, job_id, **patch):
        return self.client.update(job_id, **patch)

    def retry(self, job_id, error):
        retry = getattr(self.client, 'retry', None)
        if retry:
            return retry(job_id, error=error)
        # Lightweight test/client doubles may not implement the retry endpoint.
        return self.update(job_id, status='failed', stage='failed', error=str(error)[:1000])

    def ensure_active(self, job_id):
        get_job = getattr(self.client, 'get', None)
        if not get_job:
            return
        current = get_job(job_id)
        if current.get('status') == 'canceled':
            raise JobCancelled('Job was canceled')

    def _merged_meta(self, job, analysis):
        meta = dict(job.get('meta') or {})
        meta['url'] = job.get('url') or meta.get('url') or analysis.get('sourceUrl')
        for key in ('title', 'description'):
            if analysis.get(key):
                meta[key] = analysis[key]
        if not meta.get('image') and analysis.get('images'):
            meta['image'] = analysis['images'][0]
        if not meta.get('hostname'):
            meta['hostname'] = meta.get('url') or analysis.get('sourceUrl') or ''
        return meta

    def _analyze(self, job, job_id):
        options = job.get('options') or {}
        self.update(job_id, stage='reading_page', progress=5)
        analysis = analyze_public_page(
            job['url'],
            cancel_check=lambda: self.ensure_active(job_id),
            include_profile=options.get('includeProfile', True),
        )
        self.update(job_id, stage='analyzing_page', progress=65)
        meta = self._merged_meta(job, analysis)
        plan = build_plan(meta, options, analysis)
        self.update(job_id, analysis=analysis, meta=meta, plan=plan)
        return {**job, 'analysis': analysis, 'meta': meta, 'plan': plan}

    def process_analysis(self, job):
        job_id = job['id']
        self.ensure_active(job_id)
        self.update(job_id, status='processing', stage='reading_page', progress=5)
        analyzed = self._analyze(job, job_id)
        self.update(
            job_id, status='completed', stage='analysis_complete', progress=100,
            analysis=analyzed['analysis'], meta=analyzed['meta'], plan=analyzed['plan'],
        )
        return analyzed['analysis']

    def process(self, job):
        job_id = job['id']
        if not re.fullmatch(r'[A-Za-z0-9-]+', job_id):
            raise ValueError('Invalid job ID')
        workdir = self.settings.artifact_dir / job_id
        workdir.mkdir(parents=True, exist_ok=True)
        self.ensure_active(job_id)
        if job.get('kind') == 'analysis' or job.get('analysisOnly'):
            return self.process_analysis(job)
        self.update(job_id, status='processing', stage='preparing', progress=2)
        if job.get('url') and not job.get('analysis'):
            try:
                job = self._analyze(job, job_id)
            except JobCancelled:
                raise
            except Exception as error:
                # A blocked page should not prevent the metadata-based render.
                print(f'Page analysis unavailable; using the existing storyboard: {error}', flush=True)
                self.update(job_id, stage='preparing', progress=5)
        scenes = job['plan']['scenes']
        if not scenes:
            raise ValueError('Job has no storyboard scenes')
        options = job['options']
        assets = []
        narration_items = []
        start = 0.0
        for index, scene in enumerate(scenes):
            self.ensure_active(job_id)
            self.update(
                job_id, stage='generating_visuals', progress=5 + (index / max(1, len(scenes))) * 55,
            )
            image_path = None
            if scene.get('image'):
                image_path = download_file(scene['image'], workdir / 'assets' / f'{index}-source.img')
            if image_path is None and options.get('aiClips') and self.image_client:
                generated = self.image_client.generate(
                    workdir / 'generated' / str(index), prompt=scene['prompt'], seed=index * 97 + 11,
                    width=scene['width'], height=scene['height'],
                )
                if generated:
                    image_path = generated[0]
            condition_image_path = image_path
            if image_path is None:
                image_path = write_placeholder_png(
                    workdir / 'assets' / f'{index}-placeholder.png',
                    scene['width'], scene['height'], options['template'],
                )
            clip_path = image_path
            kind = 'image'
            if options.get('aiClips') and self.video_client:
                self.update(job_id, stage='generating_ai_clip', progress=20 + (index / max(1, len(scenes))) * 45)
                video_image_path = image_path
                if self.settings.video_backend == 'diffusers' and condition_image_path is None:
                    video_image_path = None
                generated = self.video_client.generate(
                    workdir / 'clips' / str(index), prompt=scene['prompt'], image_path=video_image_path,
                    seed=index * 97 + 11, width=scene['width'], height=scene['height'],
                    frames=max(17, (round(scene['duration'] * 16) // 4) * 4 + 1),
                )
                videos = [path for path in generated if path.suffix.lower() in {'.mp4', '.webm', '.mov', '.mkv'}]
                if videos:
                    clip_path = videos[0]
                    kind = 'video'
            narration_path = None
            if options.get('narration'):
                narration_path = synthesize_narration(
                    scene.get('narration') or scene.get('body') or scene.get('title') or '',
                    workdir / 'audio' / f'{index}.wav', self.settings,
                )
            if narration_path:
                narration_items.append((narration_path, start))
            assets.append({
                'path': clip_path, 'kind': kind, 'duration': float(scene['duration']),
                'width': scene['width'], 'height': scene['height'],
            })
            start += float(scene['duration'])
        self.update(job_id, stage='writing_captions', progress=72)
        write_srt(scenes, workdir / 'captions.srt')
        narration_track = None
        if narration_items:
            self.update(job_id, stage='synthesizing_narration', progress=78)
            narration_track = build_narration_track(
                narration_items, workdir / 'narration.wav', self.settings, start,
            )
        if options.get('music') and self.settings.music_path:
            narration_track = mix_music(
                narration_track, self.settings.music_path, workdir / 'soundtrack.wav',
                self.settings, start,
            )
        output = workdir / 'output.mp4'
        rendered_with_hyperframes = False
        if self.settings.hyperframes_command and not self.settings.mock_mode:
            self.update(job_id, stage='rendering_motion_graphics', progress=84)
            composition = write_hyperframes_composition(job, workdir, assets, narration_track)
            try:
                output = render_hyperframes(self.settings, composition, workdir / 'hyperframes.mp4')
                rendered_with_hyperframes = True
            except Exception as error:
                if not self.settings.allow_fallback:
                    raise
                print(f'HyperFrames failed; using FFmpeg fallback: {error}')
                output = workdir / 'output.mp4'
        if not rendered_with_hyperframes:
            self.update(job_id, stage='encoding_mp4', progress=90)
            assemble_ffmpeg(assets, output, self.settings, narration_track)
        self.ensure_active(job_id)
        self.update(
            job_id, status='completed', stage='completed', progress=100,
            outputPath=str(output), captionsPath=str(workdir / 'captions.srt'),
            size=output.stat().st_size, mimeType='video/mp4',
        )
        return output
