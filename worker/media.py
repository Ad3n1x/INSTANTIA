import html
import ipaddress
import os
from pathlib import Path
import shlex
import socket
import struct
import subprocess
import zlib
from urllib.parse import urljoin, urlparse

import requests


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
    parsed = urlparse(url)
    if parsed.scheme not in {'http', 'https'} or not parsed.hostname:
        raise ValueError('Only public HTTP(S) asset URLs are allowed')
    try:
        addresses = socket.getaddrinfo(parsed.hostname, parsed.port or 443, type=socket.SOCK_STREAM)
    except socket.gaierror as error:
        raise ValueError('Asset host could not be resolved') from error
    for address in addresses:
        ip = ipaddress.ip_address(address[4][0].split('%')[0])
        if ip.is_private or ip.is_loopback or ip.is_link_local or ip.is_reserved or ip.is_multicast or ip.is_unspecified:
            raise ValueError('Private network asset URLs are not allowed')


def download_file(url, destination, max_bytes=20 * 1024 * 1024):
    destination = Path(destination)
    destination.parent.mkdir(parents=True, exist_ok=True)
    current = url
    for _ in range(4):
        _validate_remote_url(current)
        response = requests.get(current, stream=True, allow_redirects=False, timeout=(10, 60))
        if response.is_redirect:
            current = urljoin(current, response.headers['location'])
            response.close()
            continue
        response.raise_for_status()
        content_type = response.headers.get('content-type', '')
        if content_type and not (content_type.startswith('image/') or content_type == 'application/octet-stream'):
            response.close()
            raise ValueError(f'Unexpected asset content type: {content_type}')
        total = 0
        with destination.open('wb') as handle:
            for chunk in response.iter_content(1024 * 256):
                total += len(chunk)
                if total > max_bytes:
                    response.close()
                    raise ValueError('Asset is too large')
                handle.write(chunk)
        response.close()
        return destination
    raise ValueError('Too many asset redirects')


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
