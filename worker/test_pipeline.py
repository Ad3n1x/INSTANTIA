import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from config import Settings
from pipeline import JobCancelled, Pipeline


class FakeClient:
    def __init__(self):
        self.updates = []

    def update(self, job_id, **patch):
        self.updates.append((job_id, patch))
        return patch


class PipelineTests(unittest.TestCase):
    def test_mock_pipeline_builds_assets_and_reports_completion(self):
        with tempfile.TemporaryDirectory() as directory:
            settings = Settings(artifact_dir=Path(directory), mock_mode=True)
            client = FakeClient()
            pipeline = Pipeline(settings, client=client)
            job = {
                'id': 'job-1',
                'options': {'template': 'cinematic', 'aiClips': True, 'narration': False, 'music': False},
                'plan': {'scenes': [{
                    'id': 'hook', 'type': 'hook', 'title': 'Test', 'body': 'Test body',
                    'narration': 'Test narration', 'prompt': 'A test scene', 'image': None,
                    'duration': 1, 'width': 8, 'height': 6,
                }]},
            }

            def fake_assemble(assets, output_path, settings, narration_path=None):
                self.assertEqual(assets[0]['kind'], 'image')
                self.assertTrue(assets[0]['path'].exists())
                Path(output_path).write_bytes(b'video')
                return Path(output_path)

            with patch('pipeline.assemble_ffmpeg', side_effect=fake_assemble):
                output = pipeline.process(job)
            self.assertTrue(output.exists())
            self.assertEqual(client.updates[-1][1]['status'], 'completed')
            self.assertEqual(client.updates[-1][1]['progress'], 100)

    def test_pipeline_stops_when_job_is_canceled(self):
        with tempfile.TemporaryDirectory() as directory:
            settings = Settings(artifact_dir=Path(directory), mock_mode=True)
            client = FakeClient()
            client.get = lambda job_id: {'status': 'canceled'}
            pipeline = Pipeline(settings, client=client)
            with self.assertRaises(JobCancelled):
                pipeline.process({'id': 'job-2'})
            self.assertEqual(client.updates, [])

    def test_diffusers_text_scene_uses_t2v_and_wan_frame_rate(self):
        class FakeVideoClient:
            def __init__(self):
                self.calls = []

            def generate(self, destination, **kwargs):
                self.calls.append(kwargs)
                destination.mkdir(parents=True, exist_ok=True)
                output = destination / 'clip.mp4'
                output.write_bytes(b'video')
                return [output]

        with tempfile.TemporaryDirectory() as directory:
            settings = Settings(
                artifact_dir=Path(directory), mock_mode=False, video_backend='diffusers',
            )
            client = FakeClient()
            video_client = FakeVideoClient()
            job = {
                'id': 'job-3',
                'options': {'template': 'cinematic', 'aiClips': True, 'narration': False, 'music': False},
                'plan': {'scenes': [{
                    'id': 'hook', 'type': 'hook', 'title': 'Test', 'body': 'Test body',
                    'narration': 'Test narration', 'prompt': 'A test scene', 'image': None,
                    'duration': 6, 'width': 8, 'height': 6,
                }]},
            }

            def fake_assemble(assets, output_path, settings, narration_path=None):
                Path(output_path).write_bytes(b'video')
                return Path(output_path)

            with patch('wan.WanDiffusersClient', return_value=video_client), patch(
                'pipeline.assemble_ffmpeg', side_effect=fake_assemble,
            ):
                pipeline = Pipeline(settings, client=client)
                pipeline.process(job)
            self.assertIsNone(video_client.calls[0]['image_path'])
            self.assertEqual(video_client.calls[0]['frames'], 97)


if __name__ == '__main__':
    unittest.main()
