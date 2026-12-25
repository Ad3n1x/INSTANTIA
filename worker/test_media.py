import socket
import tempfile
import threading
import unittest
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path
from unittest.mock import patch

from media import (
    _validate_remote_url,
    fetch_public_bytes,
    format_srt_time,
    render_command,
    write_placeholder_png,
    write_srt,
)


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

    def test_private_dns_answers_are_rejected(self):
        private = [(socket.AF_INET, socket.SOCK_STREAM, 6, '', ('127.0.0.1', 80))]
        with patch('media.socket.getaddrinfo', return_value=private):
            with self.assertRaises(ValueError):
                _validate_remote_url('http://example.com/')
        public = [(socket.AF_INET, socket.SOCK_STREAM, 6, '', ('93.184.216.34', 80))]
        with patch('media.socket.getaddrinfo', return_value=public):
            addresses = _validate_remote_url('http://example.com/')
        self.assertEqual(addresses[0][0], '93.184.216.34')

    def test_http_transport_connects_to_the_validated_address(self):
        class Handler(BaseHTTPRequestHandler):
            def do_GET(self):
                body = b'<html><body>pinned</body></html>'
                self.send_response(200)
                self.send_header('content-type', 'text/html; charset=utf-8')
                self.send_header('content-length', str(len(body)))
                self.end_headers()
                self.wfile.write(body)

            def log_message(self, *args):
                pass

        server = HTTPServer(('127.0.0.1', 0), Handler)
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        try:
            # Stub only DNS validation so the test can use a loopback server;
            # the connection itself still exercises the pinned-socket path.
            with patch('media._validate_remote_url', return_value=[('127.0.0.1', socket.AF_INET)]):
                _, body, content_type = fetch_public_bytes(
                    f'http://example.com:{server.server_port}/article',
                    1024, allowed_content_types=('text/html',),
                )
            self.assertIn(b'pinned', body)
            self.assertIn('text/html', content_type)
        finally:
            server.shutdown()
            server.server_close()
            thread.join(timeout=2)


if __name__ == '__main__':
    unittest.main()
