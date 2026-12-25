"""Bounded, public-page reading for the analysis worker.

The reader deliberately uses only the Python standard library plus requests. It
extracts visible text and metadata; it does not execute JavaScript or claim to
read private, login-protected, or JavaScript-only content.
"""

from html.parser import HTMLParser
import re
from urllib.parse import urljoin, urlparse

import requests

from media import _validate_remote_url


MAX_HTML_BYTES = 2 * 1024 * 1024
MAX_TEXT_CHARS = 12_000
MAX_PROFILE_POSTS = 5
_SKIP_TAGS = {'script', 'style', 'noscript', 'template', 'svg'}
_HEADING_TAGS = {'h1', 'h2', 'h3', 'h4', 'h5', 'h6'}
_BLOCK_TAGS = {'p', 'li'}


def clean_text(value):
    return re.sub(r'\s+', ' ', str(value or '')).strip()


def _unique(values, limit):
    if limit <= 0:
        return []
    result = []
    seen = set()
    for value in values:
        value = clean_text(value)
        if not value:
            continue
        key = value.casefold()
        if key in seen:
            continue
        seen.add(key)
        result.append(value)
        if len(result) >= limit:
            break
    return result


class _PageParser(HTMLParser):
    def __init__(self, base_url):
        super().__init__(convert_charrefs=True)
        self.base_url = base_url
        self.skip_depth = 0
        self.in_title = False
        self.title_parts = []
        self.description = ''
        self.og_title = ''
        self.og_image = ''
        self.profile_meta = False
        self.headings = []
        self.paragraphs = []
        self.images = []
        self.links = []
        self.text_parts = []
        self.heading = None
        self.block = None
        self.link = None

    def _finish_heading(self):
        if self.heading:
            value = clean_text(' '.join(self.heading['parts']))
            if value:
                self.headings.append(value)
        self.heading = None

    def _finish_block(self):
        if self.block:
            value = clean_text(' '.join(self.block['parts']))
            if value:
                self.paragraphs.append(value)
        self.block = None

    def _finish_link(self):
        if self.link:
            value = clean_text(' '.join(self.link['parts'])) or self.link['href']
            self.links.append({'url': self.link['href'], 'text': value})
        self.link = None

    def handle_starttag(self, tag, attrs):
        tag = tag.lower()
        if self.skip_depth:
            if tag in _SKIP_TAGS:
                self.skip_depth += 1
            return
        if tag in _SKIP_TAGS:
            self.skip_depth = 1
            return
        attributes = {key.lower(): value or '' for key, value in attrs}
        if tag == 'title':
            self.in_title = True
        elif tag == 'meta':
            key = (attributes.get('property') or attributes.get('name') or '').lower()
            content = clean_text(attributes.get('content'))
            if key in {'description', 'og:description', 'twitter:description'} and content:
                self.description = self.description or content
            elif key == 'og:title' and content:
                self.og_title = content
            elif key == 'og:image' and content:
                self.og_image = urljoin(self.base_url, content)
            elif key == 'og:type' and content.lower() == 'profile':
                self.profile_meta = True
        elif tag in _HEADING_TAGS:
            self._finish_block()
            self._finish_heading()
            self.heading = {'parts': []}
        elif tag in _BLOCK_TAGS:
            self._finish_heading()
            self._finish_block()
            self.block = {'parts': []}
        elif tag == 'a':
            href = attributes.get('href', '')
            if href:
                self._finish_link()
                absolute = urljoin(self.base_url, href)
                if urlparse(absolute).scheme in {'http', 'https'}:
                    self.link = {'href': absolute, 'parts': []}
        elif tag == 'img':
            source = attributes.get('src', '')
            if source:
                absolute = urljoin(self.base_url, source)
                if urlparse(absolute).scheme in {'http', 'https'}:
                    self.images.append(absolute)
        if self.og_image and not self.images:
            self.images.append(urljoin(self.base_url, self.og_image))

    def handle_endtag(self, tag):
        tag = tag.lower()
        if self.skip_depth:
            if tag in _SKIP_TAGS:
                self.skip_depth -= 1
            return
        if tag == 'title':
            self.in_title = False
        elif tag in _HEADING_TAGS:
            self._finish_heading()
        elif tag in _BLOCK_TAGS:
            self._finish_block()
        elif tag == 'a':
            self._finish_link()

    def handle_data(self, data):
        if self.skip_depth or not data:
            return
        self.text_parts.append(data)
        if self.in_title:
            self.title_parts.append(data)
        if self.heading is not None:
            self.heading['parts'].append(data)
        if self.block is not None:
            self.block['parts'].append(data)
        if self.link is not None:
            self.link['parts'].append(data)

    def finish(self):
        self._finish_heading()
        self._finish_block()
        self._finish_link()
        title = clean_text(' '.join(self.title_parts)) or self.og_title
        description = clean_text(self.description)
        paragraphs = _unique(self.paragraphs, 40)
        if not description and paragraphs:
            description = paragraphs[0][:500]
        images = _unique([self.og_image] + self.images, 8) if self.og_image else _unique(self.images, 8)
        links = _unique([item['url'] for item in self.links], 100)
        link_by_url = {item['url']: item['text'] for item in self.links}
        return {
            'title': title,
            'description': description,
            'headings': _unique(self.headings, 12),
            'paragraphs': paragraphs,
            'images': images,
            'links': [{'url': url, 'text': link_by_url.get(url, url)} for url in links],
            'text': clean_text(' '.join(self.text_parts))[:MAX_TEXT_CHARS],
            'profileMeta': self.profile_meta,
        }


def extract_page(html, base_url):
    """Extract a small, inspectable representation of an HTML document."""
    parser = _PageParser(base_url)
    parser.feed(html)
    parser.close()
    return parser.finish()


def _host_matches(host, domain):
    return host == domain or host.endswith('.' + domain)


def _profile_info(url, page):
    parsed = urlparse(url)
    host = (parsed.hostname or '').lower().replace('www.', '')
    parts = [part for part in parsed.path.split('/') if part]
    if _host_matches(host, 'instagram.com') and len(parts) == 1 and parts[0] not in {'p', 'reel', 'explore', 'accounts'}:
        return {'platform': 'instagram', 'handle': parts[0].lstrip('@'), 'domain': 'instagram.com'}
    if _host_matches(host, 'tiktok.com') and len(parts) == 1 and parts[0].startswith('@'):
        return {'platform': 'tiktok', 'handle': parts[0][1:], 'domain': 'tiktok.com'}
    if _host_matches(host, 'youtube.com') and (
        (len(parts) == 1 and parts[0].startswith('@'))
        or (len(parts) == 2 and parts[0] in {'channel', 'c', 'user'})
    ):
        return {'platform': 'youtube', 'handle': parts[-1].lstrip('@'), 'domain': 'youtube.com'}
    if page.get('profileMeta'):
        return {'platform': 'web', 'handle': host, 'domain': host}
    return None


def _is_profile_post(profile, url):
    parsed = urlparse(url)
    host = (parsed.hostname or '').lower().replace('www.', '')
    if not _host_matches(host, profile['domain']):
        return False
    path = parsed.path
    platform = profile['platform']
    if platform == 'instagram':
        return bool(re.match(r'^/(p|reel|tv)/', path))
    if platform == 'tiktok':
        return '/video/' in path
    if platform == 'youtube':
        return (path == '/watch' and 'v=' in parsed.query) or path.startswith('/shorts/')
    return False


def _sentences(value):
    return [part.strip() for part in re.split(r'(?<=[.!?])\s+', clean_text(value)) if part.strip()]


def _key_points(page, extra_pages=()):
    candidates = list(page.get('headings', [])) + list(page.get('paragraphs', []))
    candidates.append(page.get('description', ''))
    for extra in extra_pages:
        candidates.extend([extra.get('title', ''), extra.get('description', '')])
        candidates.extend(extra.get('headings', []))
    points = []
    seen = set()
    for candidate in candidates:
        for sentence in _sentences(candidate):
            sentence = clean_text(sentence)
            if len(sentence) < 12 or len(sentence) > 240:
                continue
            key = sentence.casefold()
            if key in seen:
                continue
            seen.add(key)
            points.append(sentence)
            if len(points) >= 8:
                return points
    if not points:
        fallback = clean_text(page.get('description') or page.get('title'))
        if fallback:
            points.append(fallback[:240])
    return points


def fetch_html(url, cancel_check=None, max_bytes=MAX_HTML_BYTES):
    """Fetch one public HTML document with bounded redirects and response size."""
    current = url
    for _ in range(5):
        if cancel_check:
            cancel_check()
        parsed = urlparse(current)
        if parsed.username or parsed.password:
            raise ValueError('Page URLs must not include credentials')
        _validate_remote_url(current)
        response = requests.get(
            current,
            headers={'user-agent': 'URL2VIDEO-public-reader/1.1', 'accept': 'text/html,application/xhtml+xml'},
            stream=True,
            allow_redirects=False,
            timeout=(10, 25),
        )
        try:
            if response.is_redirect:
                location = response.headers.get('location')
                if not location:
                    raise ValueError('Page redirect did not include a location')
                current = urljoin(current, location)
                continue
            response.raise_for_status()
            content_type = response.headers.get('content-type', '').lower()
            if content_type and not (content_type.startswith('text/html') or content_type.startswith('application/xhtml+xml')):
                raise ValueError(f'Unexpected page content type: {content_type}')
            content = bytearray()
            for chunk in response.iter_content(1024 * 128):
                content.extend(chunk)
                if len(content) > max_bytes:
                    raise ValueError('Page HTML is too large')
            if cancel_check:
                cancel_check()
            encoding = response.encoding or 'utf-8'
            return current, content.decode(encoding, errors='replace')
        finally:
            response.close()
    raise ValueError('Too many page redirects')


def analyze_public_page(url, cancel_check=None, include_profile=True, max_profile_posts=MAX_PROFILE_POSTS):
    """Read a public page and, for supported profiles, a bounded set of posts.

    The result is intentionally explicit about coverage. A JavaScript-only or
    blocked profile produces a page-level result and a warning rather than a
    fabricated “entire profile” analysis.
    """
    if cancel_check:
        cancel_check()
    max_profile_posts = max(0, int(max_profile_posts))
    final_url, html = fetch_html(url, cancel_check)
    page = extract_page(html, final_url)
    warnings = []
    if not page['text'] and not page['description']:
        warnings.append('No readable page text was available; only metadata could be analyzed.')
    profile = _profile_info(final_url, page)
    sources = [{'url': final_url, 'title': page['title']}]
    extra_pages = []
    profile_result = None
    if profile:
        profile_result = {
            'platform': profile['platform'],
            'handle': profile['handle'],
            'posts': [],
            'postLimit': max_profile_posts if include_profile else 0,
        }
        if include_profile and max_profile_posts > 0:
            post_urls = []
            seen = {final_url}
            for link in page['links']:
                candidate = link['url']
                if candidate in seen or not _is_profile_post(profile, candidate):
                    continue
                seen.add(candidate)
                post_urls.append(candidate)
                if len(post_urls) >= max_profile_posts:
                    break
            posts = []
            for post_url in post_urls:
                try:
                    if cancel_check:
                        cancel_check()
                    post_final_url, post_html = fetch_html(post_url, cancel_check)
                    post_page = extract_page(post_html, post_final_url)
                    post = {
                        'url': post_final_url,
                        'title': post_page['title'],
                        'description': post_page['description'],
                    }
                    posts.append(post)
                    extra_pages.append(post_page)
                    sources.append({'url': post_final_url, 'title': post['title']})
                except Exception:
                    # Preserve cancellation while allowing other public posts to be read.
                    if cancel_check:
                        cancel_check()
                    warnings.append('Could not read a public profile post; it may be blocked or unavailable.')
            profile_result['posts'] = posts
            if not post_urls:
                warnings.append('No public post links were available on this profile page.')
            elif not posts:
                warnings.append('The profile page was readable, but its posts could not be read.')
    images = list(page['images'])
    for extra in extra_pages:
        images.extend(extra['images'])
    text_parts = [page['text']] + [extra['text'] for extra in extra_pages]
    return {
        'sourceUrl': final_url,
        'title': page['title'],
        'description': page['description'],
        'headings': page['headings'],
        'keyPoints': _key_points(page, extra_pages),
        'images': _unique(images, 8),
        'text': clean_text(' '.join(text_parts))[:MAX_TEXT_CHARS],
        'pagesRead': len(sources),
        'coverage': (
            'public-profile-sample' if profile_result and profile_result['posts']
            else 'public-profile-page' if profile_result else 'public-page'
        ),
        'warnings': warnings,
        'profile': profile_result,
        'sources': sources,
    }
