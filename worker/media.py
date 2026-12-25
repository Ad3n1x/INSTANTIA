import html
import http.client
import ipaddress
import os
from pathlib import Path
import shlex
import socket
import ssl
import struct
import subprocess
import zlib
from urllib.parse import urljoin, urlparse


def run_command(command, input_text=None, cwd=None):
    result = subprocess.run(
        [str(part) for part in command], input=input_text, text=True,
        capture_output=True, cwd=cwd, timeout=3600,
    )
    if result.returncode:
        message = (result.stderr or result.stdout or '').strip()[-2500:]
        raise RuntimeError(f'Command failed: {message}')
    return result


def render_command(template, replacements):
    command = shlex.split(template)
    for key, value in replacements.items():
        command = [part.replace('{' + key + '}', str(value)) for part in command]
    return command


def _validate_remote_url(url):
    """Return validated socket addresses for the exact connection to use."""
    parsed = urlparse(url)
    if (
        parsed.scheme not in {'http', 'https'} or not parsed.hostname
        or parsed.username or parsed.password
    ):
        raise ValueError('Only public HTTP(S) asset URLs without credentials are allowed')
    try:
        addresses = socket.getaddrinfo(
            parsed.hostname, parsed.port or (443 if parsed.scheme == 'https' else 80),
            type=socket.SOCK_STREAM,
        )
    except socket.gaierror as error:
        raise ValueError('Asset host could not be resolved') from error
    validated = []
    for address in addresses:
        ip = ipaddress.ip_address(address[4][0].split('%')[0])
        mapped = getattr(ip, 'ipv4_mapped', None)
        if mapped:
            ip = mapped
        # is_global excludes private, loopback, link-local, reserved,
        # multicast, unspecified, documentation, and benchmark ranges.
        if not ip.is_global:
            raise ValueError('Private network asset URLs are not allowed')
        validated.append((address[4][0].split('%')[0], address[0]))
    if not validated:
        raise ValueError('Asset host could not be resolved')
    return validated


class _PinnedHTTPConnection(http.client.HTTPConnection):
    def __init__(self, host, port, addresses, timeout):
        super().__init__(host, port, timeout=timeout)
        self._pinned_addresses = addresses

    def _open_socket(self):
        last_error = None
        for address, family in self._pinned_addresses:
            try:
                connection = socket.socket(family, socket.SOCK_STREAM)
                connection.settimeout(self.timeout)
                connection.connect((address, self.port))
                return connection
            except OSError as error:
                last_error = error
                try:
                    connection.close()
                except (UnboundLocalError, OSError):
                    pass
        raise last_error or OSError('No validated addresses available')

    def connect(self):
        self.sock = self._open_socket()
        if getattr(self, '_tunnel_host', None):
            self._tunnel()


class _PinnedHTTPSConnection(_PinnedHTTPConnection, http.client.HTTPSConnection):
    def __init__(self, host, port, addresses, timeout):
        http.client.HTTPSConnection.__init__(
            self, host, port, timeout=timeout, context=ssl.create_default_context(),
        )
        self._pinned_addresses = addresses

    def connect(self):
        self.sock = self._open_socket()
        if getattr(self, '_tunnel_host', None):
            self._tunnel()
        self.sock = self._context.wrap_socket(self.sock, server_hostname=self.host)


def _request_public(parsed, addresses, headers, timeout):
    connection_class = _PinnedHTTPSConnection if parsed.scheme == 'https' else _PinnedHTTPConnection
    connection = connection_class(
        parsed.hostname, parsed.port or (443 if parsed.scheme == 'https' else 80),
        addresses, timeout,
    )
    path = parsed.path or '/'
    if parsed.params:
        path += ';' + parsed.params
    if parsed.query:
        path += '?' + parsed.query
    request_headers = {'accept-encoding': 'identity', **headers}
    connection.request('GET', path, headers=request_headers)
    return connection, connection.getresponse()


def fetch_public_bytes(
    url, max_bytes, headers=None, allowed_content_types=None,
    timeout=60, cancel_check=None,
):
    """Fetch bounded bytes without a second, unpinned DNS resolution."""
    current = url
    for _ in range(5):
        if cancel_check:
            cancel_check()
        addresses = _validate_remote_url(current)
        parsed = urlparse(current)
        connection = None
        try:
            connection, response = _request_public(
                parsed, addresses, headers or {}, timeout,
            )
            if response.status in {301, 302, 303, 307, 308}:
                location = response.getheader('location')
                response.close()
                if not location:
                    raise ValueError('Asset redirect did not include a location')
                current = urljoin(current, location)
                continue
            if response.status < 200 or response.status >= 300:
                raise ValueError(f'Asset returned {response.status}')
            content_type = response.getheader('content-type', '') or ''
            normalized_type = content_type.lower()
            if allowed_content_types and normalized_type and not any(
                normalized_type.startswith(allowed) for allowed in allowed_content_types
            ):
                raise ValueError(f'Unexpected asset content type: {content_type}')
            content = bytearray()
            while True:
                chunk = response.read(1024 * 256)
                if not chunk:
                    break
                content.extend(chunk)
                if len(content) > max_bytes:
                    raise ValueError('Asset is too large')
                if cancel_check:
                    cancel_check()
            return current, bytes(content), content_type
        finally:
            if connection is not None:
                connection.close()
    raise ValueError('Too many asset redirects')


def download_file(url, destination, max_bytes=20 * 1024 * 1024):
    destination = Path(destination)
    destination.parent.mkdir(parents=True, exist_ok=True)
    _, content, _ = fetch_public_bytes(
        url, max_bytes,
        headers={'user-agent': 'URL2VIDEO-worker/1.0', 'accept': 'image/*,application/octet-stream'},
        allowed_content_types=('image/', 'application/octet-stream'),
    )
    destination.write_bytes(content)
    return destination


def write_placeholder_png(path, width, height, template='cinematic'):
    colors = {
        'cinematic': ((11, 6, 20), (167, 139, 250)),
        'minimal': ((250, 250, 250), (79, 70, 229)),
        'bold': ((10, 10, 10), (250, 204, 21)),
        'news': ((15, 23, 42), (56, 189, 248)),
    }.get(template, ((11, 6, 20), (167, 139, 250)))
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    start, end = colors
    raw = bytearray()
    for y in range(height):
        raw.append(0)  # PNG filter: None
        for x in range(width):
            amount = (x / max(1, width - 1) + y / max(1, height - 1)) / 2
            raw.extend(round(a + (b - a) * amount) for a, b in zip(start, end))

    def chunk(kind, payload):
        return struct.pack('>I', len(payload)) + kind + payload + struct.pack('>I', zlib.crc32(kind + payload) & 0xffffffff)

    header = struct.pack('>IIBBBBB', width, height, 8, 2, 0, 0, 0)
    path.write_bytes(
        b'\x89PNG\r\n\x1a\n'
        + chunk(b'IHDR', header)
        + chunk(b'IDAT', zlib.compress(bytes(raw)))
        + chunk(b'IEND', b'')
    )
    return path


def format_srt_time(seconds):
    milliseconds = max(0, round(seconds * 1000))
    hours, milliseconds = divmod(milliseconds, 3_600_000)
    minutes, milliseconds = divmod(milliseconds, 60_000)
    secs, milliseconds = divmod(milliseconds, 1000)
    return f'{hours:02}:{minutes:02}:{secs:02},{milliseconds:03}'


def write_srt(scenes, path):
    path = Path(path)
    lines = []
    start = 0.0
    for index, scene in enumerate(scenes, 1):
        end = start + float(scene['duration'])
        text = scene.get('narration') or scene.get('body') or scene.get('title') or ''
        lines.extend([str(index), f'{format_srt_time(start)} --> {format_srt_time(end)}', text, ''])
        start = end
    path.write_text('\n'.join(lines), encoding='utf-8')
    return path


def synthesize_narration(text, output_path, settings):
    if not settings.piper_command or not settings.piper_model:
        return None
    output_path = Path(output_path)
    output_path.parent.mkdir(parents=True, exist_ok=True)
    command = render_command(settings.piper_command, {'model': settings.piper_model, 'output': output_path})
    run_command(command, input_text=text)
    if not output_path.exists():
        raise RuntimeError('Piper completed without creating an audio file')
    return output_path


def build_narration_track(items, output_path, settings, total_duration):
    """items are (audio_path, start_seconds); silence is padded between scenes."""
    items = [item for item in items if item[0]]
    if not items:
        return None
    output_path = Path(output_path)
    command = [settings.ffmpeg_binary, '-y']
    filters = []
    labels = []
    for index, (audio_path, start) in enumerate(items):
        command.extend(['-i', str(audio_path)])
        filters.append(f'[{index}:a]adelay={round(start * 1000)}:all=1[a{index}]')
        labels.append(f'[a{index}]')
    filters.append(
        ''.join(labels) + f'amix=inputs={len(items)}:duration=longest:normalize=0,'
        f'apad=whole_dur={total_duration},atrim=0:{total_duration}[outa]'
    )
    command.extend(['-filter_complex', ';'.join(filters), '-map', '[outa]', '-c:a', 'pcm_s16le', str(output_path)])
    run_command(command)
    return output_path


def mix_music(narration_path, music_path, output_path, settings, total_duration):
    if not music_path:
        return narration_path
    output_path = Path(output_path)
    command = [settings.ffmpeg_binary, '-y']
    if narration_path:
        command.extend(['-i', str(narration_path)])
    command.extend(['-stream_loop', '-1', '-i', str(music_path)])
    music_index = 1 if narration_path else 0
    filters = []
    labels = []
    if narration_path:
        filters.append('[0:a]volume=1.0[n]')
        labels.append('[n]')
    filters.append(f'[{music_index}:a]volume=0.18[m]')
    labels.append('[m]')
    filters.append(
        ''.join(labels) + f'amix=inputs={len(labels)}:duration=longest:normalize=0,'
        f'apad=whole_dur={total_duration},atrim=0:{total_duration}[outa]'
    )
    command.extend(['-filter_complex', ';'.join(filters), '-map', '[outa]', '-c:a', 'pcm_s16le', str(output_path)])
    run_command(command)
    return output_path


def write_hyperframes_composition(job, workdir, assets, narration_path=None):
    """Write a seekable HTML composition for HyperFrames' HTML/GSAP/CSS renderer."""
    workdir = Path(workdir)
    scenes = job['plan']['scenes']
    width, height = assets[0]['width'], assets[0]['height']
    total = sum(float(asset['duration']) for asset in assets)
    parts = ['<!doctype html><html><head><meta charset="utf-8"><style>',
             '*{box-sizing:border-box}html,body{margin:0;background:#07070c;color:white;font-family:Inter,Arial,sans-serif}',
             '#root{position:relative;overflow:hidden;width:100%;height:100%}.scene{position:absolute;inset:0;overflow:hidden;animation:scene-in .55s ease both}',
             '.scene img,.scene video{width:100%;height:100%;object-fit:cover;animation:drift 8s ease-in-out infinite alternate}',
             '.shade{position:absolute;inset:0;background:linear-gradient(180deg,transparent 25%,rgba(0,0,0,.82) 100%)}',
             '.copy{position:absolute;left:7%;right:7%;bottom:10%;z-index:2}.kicker{color:#a78bfa;font-size:2.2vmin;letter-spacing:.16em;text-transform:uppercase}',
             'h1{font-size:5.4vmin;line-height:1.08;margin:.6em 0}.body{font-size:2.8vmin;line-height:1.45;max-width:90%}',
             '@keyframes scene-in{from{opacity:0;transform:scale(1.03)}to{opacity:1;transform:scale(1)}}',
             '@keyframes drift{from{transform:scale(1)}to{transform:scale(1.07)}}',
             '</style></head><body>',
             f'<main id="root" data-composition-id="main" data-start="0" data-duration="{total}" data-width="{width}" data-height="{height}">']
    start = 0.0
    for index, (scene, asset) in enumerate(zip(scenes, assets)):
        duration = float(asset['duration'])
        source = os.path.relpath(asset['path'], workdir).replace(os.sep, '/')
        media = f'<video src="{html.escape(source)}" muted playsinline loop></video>' if asset['kind'] == 'video' else f'<img src="{html.escape(source)}" alt="">'
        parts.append(
            f'<section class="clip scene" data-start="{start}" data-duration="{duration}" data-track-index="0">'
            f'{media}<div class="shade"></div><div class="copy"><div class="kicker">{html.escape(scene.get("type", "scene"))}</div>'
            f'<h1>{html.escape(scene.get("title", ""))}</h1><div class="body">{html.escape(scene.get("body", ""))}</div></div></section>'
        )
        start += duration
    if narration_path:
        narration = os.path.relpath(narration_path, workdir).replace(os.sep, '/')
        parts.append(f'<audio class="clip" src="{html.escape(narration)}" data-start="0" data-duration="{total}" data-track-index="2"></audio>')
    parts.append('</main></body></html>')
    composition = workdir / 'index.html'
    composition.write_text(''.join(parts), encoding='utf-8')
    return composition


def render_hyperframes(settings, composition, output):
    if not settings.hyperframes_command:
        raise RuntimeError('HYPERFRAMES_COMMAND is not configured')
    command = render_command(settings.hyperframes_command, {'composition': composition, 'output': output})
    run_command(command, cwd=Path(composition).parent)
    if not Path(output).exists():
        raise RuntimeError('HyperFrames completed without creating an output video')
    return Path(output)


def assemble_ffmpeg(assets, output_path, settings, narration_path=None):
    """Encode a real MP4 with scene fades and an optional narration track."""
    if not assets:
        raise ValueError('No visual scenes to assemble')
    output_path = Path(output_path)
    output_path.parent.mkdir(parents=True, exist_ok=True)
    width, height = assets[0]['width'], assets[0]['height']
    total = sum(float(asset['duration']) for asset in assets)
    command = [settings.ffmpeg_binary, '-y']
    filters = []
    labels = []
    for index, asset in enumerate(assets):
        duration = float(asset['duration'])
        if asset['kind'] == 'video':
            command.extend(['-stream_loop', '-1', '-i', str(asset['path'])])
            base = f'[{index}:v]trim=duration={duration},setpts=PTS-STARTPTS'
        else:
            command.extend(['-loop', '1', '-framerate', '30', '-t', str(duration), '-i', str(asset['path'])])
            base = f'[{index}:v]'
        fade_out = max(0, duration - 0.35)
        filters.append(
            base + f',scale={width}:{height}:force_original_aspect_ratio=increase,crop={width}:{height},'
            f'setsar=1,fps=30,format=yuv420p,fade=t=in:st=0:d=0.35,fade=t=out:st={fade_out}:d=0.35[v{index}]'
        )
        labels.append(f'[v{index}]')
    filters.append(''.join(labels) + f'concat=n={len(assets)}:v=1:a=0[outv]')
    command.extend(['-filter_complex', ';'.join(filters), '-map', '[outv]'])
    if narration_path:
        audio_index = len(assets)
        command.extend(['-i', str(narration_path), '-map', f'{audio_index}:a', '-c:a', 'aac', '-b:a', '192k'])
    else:
        command.extend(['-an'])
    command.extend([
        '-c:v', 'libx264', '-preset', 'medium', '-crf', '18', '-pix_fmt', 'yuv420p',
        '-t', str(total), '-movflags', '+faststart', str(output_path),
    ])
    run_command(command)
    return output_path
