"""Modal deployment for the complete URL2VIDEO GPU studio.

Deploy with: modal deploy worker/modal_app.py
The class keeps one API/Redis/worker container warm and exposes the Express API.
"""

from pathlib import Path

import modal


ROOT = Path(__file__).resolve().parent.parent
DATA_VOLUME = modal.Volume.from_name('url2video-modal-data', create_if_missing=True)


def _ignore_build_artifacts(path):
    if path.name == '.env' or (path.name.startswith('.env.') and path.name != '.env.example'):
        return True
    if path.suffix in {'.pyc', '.onnx', '.safetensors', '.gguf', '.mp4', '.webm', '.wav', '.mp3'}:
        return True
    return any(
        part in {'node_modules', '__pycache__', '.venv', '.git', 'dist', 'var', 'artifacts'}
        for part in path.parts
    )


image = (
    modal.Image.from_registry('node:22-bookworm-slim', add_python='3.11')
    .apt_install('ffmpeg', 'redis-server', 'curl', 'git')
    .add_local_dir(ROOT / 'server', '/app/server', ignore=_ignore_build_artifacts)
    .add_local_dir(ROOT / 'worker', '/app/worker', ignore=_ignore_build_artifacts)
    .run_commands('cd /app/server && npm install --omit=dev && npm install -g hyperframes')
    .uv_pip_install([
        'requests>=2.32,<3',
        'torch>=2.5,<3',
        'torchvision>=0.20,<1',
        'diffusers>=0.36,<1',
        'transformers>=4.46,<5',
        'accelerate>=0.34,<2',
        'safetensors>=0.4,<1',
        'sentencepiece>=0.2,<1',
        'ftfy>=6,<7',
        'Pillow>=10,<13',
        'numpy>=1.26,<3',
        'imageio>=2.34,<3',
        'imageio-ffmpeg>=0.5,<1',
        'piper-tts==1.9.2',
    ])
    .env({
        'HF_HUB_CACHE': '/data/hf-cache',
        'TORCH_HOME': '/data/torch',
        'XDG_CACHE_HOME': '/data/cache',
        'PYTHONUNBUFFERED': '1',
    })
)

app = modal.App('url2video-studio')


@app.cls(
    image=image,
    gpu='A100-80GB',
    volumes={'/data': DATA_VOLUME},
    min_containers=1,
    max_containers=1,
    scaledown_window=60 * 60,
    cpu=8,
    memory=65536,
    ephemeral_disk=100 * 1024,
    timeout=24 * 60 * 60,
    startup_timeout=30 * 60,
)
class Studio:
    @modal.enter()
    def start(self):
        import os
        import secrets
        import socket
        import subprocess
        import sys
        import time
        from pathlib import Path
        from urllib.request import urlopen

        data = Path('/data')
        for directory in ('artifacts', 'redis', 'voices', 'hf-cache', 'torch', 'cache'):
            (data / directory).mkdir(parents=True, exist_ok=True)

        voice = data / 'voices' / 'en_US-lessac-medium.onnx'
        voice_config = data / 'voices' / 'en_US-lessac-medium.onnx.json'
        voice_base = 'https://huggingface.co/rhasspy/piper-voices/resolve/main/en/en_US/lessac/medium/'
        for target, filename in ((voice, 'en_US-lessac-medium.onnx'), (voice_config, 'en_US-lessac-medium.onnx.json')):
            if not target.exists():
                subprocess.run([
                    'curl', '-L', '--fail', '--retry', '3', voice_base + filename, '-o', str(target),
                ], check=True)

        worker_token = os.environ.get('WORKER_TOKEN') or secrets.token_urlsafe(32)
        env = os.environ.copy()
        env.update({
            'HOST': '0.0.0.0',
            'PORT': '8787',
            'NODE_ENV': 'production',
            'JOB_MAX_ATTEMPTS': '3',
            'JOB_PROCESSING_TIMEOUT_MS': '1800000',
            'WEB_ORIGIN': '*',
            'REDIS_URL': 'redis://127.0.0.1:6379',
            'ARTIFACT_DIR': str(data / 'artifacts'),
            'WORKER_TOKEN': worker_token,
            'API_URL': 'http://127.0.0.1:8787',
            'VIDEO_BACKEND': 'diffusers',
            'WAN_MODEL_ID': 'Wan-AI/Wan2.2-I2V-A14B-Diffusers',
            'WAN_T2V_MODEL_ID': 'Wan-AI/Wan2.2-T2V-A14B-Diffusers',
            'WAN_DEVICE': 'cuda',
            'WAN_OFFLOAD': '1',
            'WAN_STEPS': '40',
            'WAN_MAX_FRAMES': '81',
            'PIPER_MODEL': str(voice),
            'PIPER_COMMAND': 'piper --model {model} --output_file {output}',
            'HYPERFRAMES_COMMAND': 'npx hyperframes render {composition} --output {output}',
            'FFMPEG_BINARY': 'ffmpeg',
            'MOCK_MODE': '0',
            'ALLOW_FALLBACK': '1',
            'POLL_INTERVAL': '2',
        })

        self.processes = []
        self.processes.append(subprocess.Popen([
            'redis-server', '--bind', '127.0.0.1', '--protected-mode', 'yes',
            '--port', '6379', '--dir', str(data / 'redis'), '--appendonly', 'yes', '--save', '60', '1',
        ], env=env))
        for _ in range(60):
            with socket.socket() as connection:
                if connection.connect_ex(('127.0.0.1', 6379)) == 0:
                    break
            time.sleep(0.5)
        else:
            raise RuntimeError('Redis did not start')

        self.processes.append(subprocess.Popen(
            ['node', '/app/server/src/index.js'], cwd='/app', env=env,
        ))
        for _ in range(120):
            try:
                with urlopen('http://127.0.0.1:8787/api/health', timeout=2) as response:
                    if response.status == 200:
                        break
            except Exception:
                time.sleep(0.5)
        else:
            raise RuntimeError('Express API did not become healthy')

        self.processes.append(subprocess.Popen(
            [sys.executable, '/app/worker/worker.py'], cwd='/app/worker', env=env,
        ))
        print('URL2VIDEO API, Redis, and Wan2.2 worker are running', flush=True)

    @modal.web_server(port=8787, startup_timeout=120, label='api')
    def serve(self):
        pass

    @modal.exit()
    def stop(self):
        import subprocess

        for process in reversed(getattr(self, 'processes', [])):
            if process.poll() is None:
                process.terminate()
        for process in reversed(getattr(self, 'processes', [])):
            try:
                process.wait(timeout=10)
            except subprocess.TimeoutExpired:
                process.kill()


if __name__ == '__main__':
    # Modal uses this module as a deployment recipe; local execution is not a server.
    print('Run: modal deploy worker/modal_app.py')
