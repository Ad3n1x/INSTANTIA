from dataclasses import dataclass
import os
from pathlib import Path


@dataclass
class Settings:
    api_url: str = os.getenv('API_URL', 'http://127.0.0.1:8787').rstrip('/')
    worker_token: str = os.getenv('WORKER_TOKEN', '')
    artifact_dir: Path = Path(os.getenv('ARTIFACT_DIR', 'var/artifacts')).resolve()
    video_backend: str = os.getenv('VIDEO_BACKEND', 'comfyui')
    comfyui_url: str = os.getenv('COMFYUI_URL', 'http://127.0.0.1:8188').rstrip('/')
    video_workflow: str = os.getenv('COMFYUI_VIDEO_WORKFLOW', '')
    image_workflow: str = os.getenv('COMFYUI_IMAGE_WORKFLOW', '')
    wan_model_id: str = os.getenv('WAN_MODEL_ID', 'Wan-AI/Wan2.2-I2V-A14B-Diffusers')
    wan_t2v_model_id: str = os.getenv('WAN_T2V_MODEL_ID', 'Wan-AI/Wan2.2-T2V-A14B-Diffusers')
    wan_device: str = os.getenv('WAN_DEVICE', 'cuda')
    wan_offload: bool = os.getenv('WAN_OFFLOAD', '1') == '1'
    wan_steps: int = int(os.getenv('WAN_STEPS', '40'))
    wan_guidance_scale: float = float(os.getenv('WAN_GUIDANCE_SCALE', '5.0'))
    wan_guidance_scale_2: float | None = (
        float(os.getenv('WAN_GUIDANCE_SCALE_2')) if os.getenv('WAN_GUIDANCE_SCALE_2') else None
    )
    wan_negative_prompt: str = os.getenv('WAN_NEGATIVE_PROMPT', '')
    wan_fps: int = int(os.getenv('WAN_FPS', '16'))
    wan_max_frames: int = int(os.getenv('WAN_MAX_FRAMES', '81'))
    piper_command: str = os.getenv('PIPER_COMMAND', '')
    piper_model: str = os.getenv('PIPER_MODEL', '')
    hyperframes_command: str = os.getenv('HYPERFRAMES_COMMAND', '')
    ffmpeg_binary: str = os.getenv('FFMPEG_BINARY', 'ffmpeg')
    music_path: str = os.getenv('MUSIC_PATH', '')
    poll_interval: float = float(os.getenv('POLL_INTERVAL', '2'))
    mock_mode: bool = os.getenv('MOCK_MODE', '0') == '1'
    allow_fallback: bool = os.getenv('ALLOW_FALLBACK', '1') == '1'

    @property
    def headers(self):
        return {'x-worker-token': self.worker_token} if self.worker_token else {}
