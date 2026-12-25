"""Deterministic storyboard construction from extracted public-page analysis."""


def clamp(value, max_length):
    return ' '.join(str(value or '').split())[:max_length]


def scene_durations(total, weights):
    if isinstance(weights, int):
        if weights <= 0:
            return []
        weights = [1 / weights] * weights
    if not weights:
        return []
    values = [int(total * weight) for weight in weights]
    remainder = total - sum(values)
    index = 0
    while remainder > 0:
        values[index % len(values)] += 1
        remainder -= 1
        index += 1
    return values


def _aspect(options):
    return {
        '16:9': (1280, 720),
        '9:16': (720, 1280),
        '1:1': (960, 960),
        '4:5': (1080, 1350),
    }.get(options.get('aspect'), (1280, 720))


def _style(options):
    return {
        'cinematic': 'cinematic lighting, subtle camera movement, dramatic but tasteful',
        'minimal': 'clean modern editorial style, soft motion, generous negative space',
        'bold': 'high-energy graphic style, bold color, dynamic camera movement',
        'news': 'professional broadcast style, calm camera movement, clear information hierarchy',
    }.get(options.get('template'), 'cinematic lighting, subtle camera movement')


def build_plan(meta, options, analysis=None):
    """Build a content-aware plan while retaining the original fallback shape."""
    title = clamp(meta.get('title') or meta.get('hostname') or 'Untitled link', 140)
    description = clamp(
        meta.get('description') or (analysis or {}).get('description')
        or f"A closer look at {meta.get('hostname') or title}.", 700,
    )
    hostname = meta.get('hostname') or (analysis or {}).get('sourceUrl') or title
    url = meta.get('url') or (analysis or {}).get('sourceUrl') or ''
    image = (
        meta.get('image')
        or next((item for item in (analysis or {}).get('images') or [] if item), None)
        or meta.get('screenshot')
    )
    width, height = _aspect(options)
    style = _style(options)
    total = int(options.get('durationSec', 18))
    points = []
    seen = set()
    for point in (analysis or {}).get('keyPoints') or []:
        point = clamp(point, 240)
        if not point or point.casefold() in seen:
            continue
        seen.add(point.casefold())
        points.append(point)
    points = points[:4]
    analysis_images = (analysis or {}).get('images') or []

    if points:
        # Hook, one scene per extracted point, and a source call-to-action.
        specs = [{
            'id': 'hook', 'type': 'hook', 'title': title,
            'body': f'Discover {title}.',
            'narration': f'{title}. Here is what you need to know.',
            'image': image,
            'prompt': f'{style}. Opening shot of {title}. No text, no watermark.',
        }]
        for index, point in enumerate(points):
            point_image = analysis_images[index % len(analysis_images)] if analysis_images else image
            specs.append({
                'id': f'point-{index + 1}', 'type': 'image' if point_image else 'text',
                'title': point, 'body': point, 'narration': point, 'image': point_image,
                'prompt': f'{style}. A clear visual explanation of: {point}. No readable text, no watermark.',
            })
        specs.append({
            'id': 'outro', 'type': 'outro', 'title': hostname, 'body': url,
            'narration': f'Explore the full story at {hostname}.', 'image': None,
            'prompt': f'{style}. Closing shot with a calm camera push in. No text, no watermark.',
        })
        durations = scene_durations(total, len(specs))
        scenes = [
            {**spec, 'duration': duration, 'width': width, 'height': height}
            for spec, duration in zip(specs, durations)
        ]
        return {'scenes': scenes, 'language': 'en', 'version': 2}

    # Preserve the original four-scene fallback when no readable points exist.
    durations = scene_durations(total, [0.22, 0.28, 0.3, 0.2])
    specs = [
        {
            'id': 'hook', 'type': 'hook', 'title': title,
            'body': f'Discover {title}.', 'narration': f'{title}. Here is what you need to know.',
            'image': image, 'prompt': f'{style}. Opening shot of {title}. No text, no watermark.',
        },
        {
            'id': 'context', 'type': 'image', 'title': hostname, 'body': description,
            'narration': description, 'image': image,
            'prompt': f'{style}. A cinematic visualization of {title}, inspired by the source page. No readable text, no logos, no watermark.',
        },
        {
            'id': 'insight', 'type': 'text', 'title': 'The big picture', 'body': description,
            'narration': description, 'image': None,
            'prompt': f'{style}. Abstract visual metaphor for {title}. Slow movement, no text, no watermark.',
        },
        {
            'id': 'outro', 'type': 'outro', 'title': hostname, 'body': url,
            'narration': f'Explore the full story at {hostname}.', 'image': None,
            'prompt': f'{style}. Closing shot with a calm camera push in. No text, no watermark.',
        },
    ]
    scenes = [
        {**spec, 'duration': duration, 'width': width, 'height': height}
        for spec, duration in zip(specs, durations)
    ]
    return {'scenes': scenes, 'language': 'en', 'version': 1}
