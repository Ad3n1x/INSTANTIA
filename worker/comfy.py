import json
from pathlib import Path
import time

import requests


class ComfyUIError(RuntimeError):
    pass


def _replace(value, replacements):
    if isinstance(value, dict):
        return {key: _replace(item, replacements) for key, item in value.items()}
    if isinstance(value, list):
        return [_replace(item, replacements) for item in value]
    if isinstance(value, str):
        for key, replacement in replacements.items():
            value = value.replace('{{' + key + '}}', str(replacement))
        return value
    return value


def _output_files(outputs):
    for node in outputs.values():
        if not isinstance(node, dict):
            continue
        for value in node.values():
            if isinstance(value, list):
                for item in value:
                    if isinstance(item, dict) and item.get('filename'):
                        yield item


class ComfyUIClient:
    """Small ComfyUI API client for user-supplied, model-specific workflows.

    Workflow JSON is deliberately not hard-coded: HunyuanVideo, Wan, and Flux
    use different nodes. Replace {{PROMPT}}, {{IMAGE}}, {{SEED}}, {{WIDTH}},
    {{HEIGHT}}, and {{FRAMES}} in the workflow before deployment.
    """

    def __init__(self, base_url, workflow_path, timeout=1800):
        self.base_url = base_url.rstrip('/')
        self.workflow = json.loads(Path(workflow_path).read_text())
        self.timeout = timeout
        self.session = requests.Session()

    def upload_image(self, image_path):
        with Path(image_path).open('rb') as handle:
            response = self.session.post(
                f'{self.base_url}/upload/image',
                files={'image': (Path(image_path).name, handle)},
                data={'overwrite': 'true'},
                timeout=60,
            )
        response.raise_for_status()
        return response.json()['name']

    def _download_outputs(self, outputs, destination):
        paths = []
        for item in _output_files(outputs):
            filename = Path(item['filename']).name
            target = destination / filename
            response = self.session.get(
                f'{self.base_url}/view',
                params={
                    'filename': item['filename'],
                    'subfolder': item.get('subfolder', ''),
                    'type': item.get('type', 'output'),
                },
                stream=True,
                timeout=120,
            )
            response.raise_for_status()
            with target.open('wb') as handle:
                for chunk in response.iter_content(1024 * 1024):
                    handle.write(chunk)
            paths.append(target)
        return paths

    def generate(self, destination, prompt='', image_path=None, seed=0, width=832, height=480, frames=129):
        destination = Path(destination)
        destination.mkdir(parents=True, exist_ok=True)
        replacements = {
            'PROMPT': prompt,
            'SEED': seed,
            'WIDTH': width,
            'HEIGHT': height,
            'FRAMES': frames,
            'IMAGE': self.upload_image(image_path) if image_path else '',
        }
        workflow = _replace(self.workflow, replacements)
        response = self.session.post(
            f'{self.base_url}/prompt', json={'prompt': workflow}, timeout=60,
        )
        response.raise_for_status()
        prompt_id = response.json()['prompt_id']
        deadline = time.monotonic() + self.timeout
        while time.monotonic() < deadline:
            history_response = self.session.get(f'{self.base_url}/history/{prompt_id}', timeout=60)
            history_response.raise_for_status()
            history = history_response.json()
            entry = history.get(prompt_id)
            if entry:
                outputs = entry.get('outputs', {})
                paths = self._download_outputs(outputs, destination)
                if paths:
                    return paths
                status = entry.get('status', {})
                if status.get('status_str') == 'error':
                    raise ComfyUIError(str(status))
            time.sleep(2)
        raise ComfyUIError(f'ComfyUI prompt {prompt_id} timed out')
