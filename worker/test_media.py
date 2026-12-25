import tempfile
import unittest
from pathlib import Path

from media import format_srt_time, render_command, write_placeholder_png, write_srt


class MediaTests(unittest.TestCase):
    def test_command_rendering_does_not_use_a_shell(self):
        command = render_command('tool --input {input} --output {output}', {'input': 'a b', 'output': 'out.mp4'})
        self.assertEqual(command, ['tool', '--input', 'a b', '--output', 'out.mp4'])

    def test_srt_timestamps_and_captions(self):
        self.assertEqual(format_srt_time(65.5), '00:01:05,500')
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / 'captions.srt'
            write_srt([{'duration': 2, 'narration': 'Hello world'}], path)
            self.assertIn('Hello world', path.read_text())
            self.assertIn('00:00:00,000 --> 00:00:02,000', path.read_text())

    def test_placeholder_returns_a_readable_image(self):
        with tempfile.TemporaryDirectory() as directory:
            path = write_placeholder_png(Path(directory) / 'placeholder.png', 8, 6)
            self.assertTrue(path.exists())
            self.assertTrue(path.read_bytes().startswith(b'\x89PNG\r\n\x1a\n'))


if __name__ == '__main__':
    unittest.main()
