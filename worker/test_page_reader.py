import unittest
from unittest.mock import patch

from page_reader import analyze_public_page, extract_page
from plan import build_plan


PROFILE_HTML = '''
<html><head><title>Example creator</title><meta name="description" content="A public creator profile."></head>
<body><h1>Example creator</h1><p>Building useful things every week.</p>
<a href="/p/abc123">First public post</a><script>ignore this text</script></body></html>
'''
POST_HTML = '''
<html><head><title>First public post</title><meta name="description" content="A concrete product update."></head>
<body><h2>Product update</h2><p>The new version is now available.</p></body></html>
'''


class PageReaderTests(unittest.TestCase):
    def test_extracts_visible_content_and_absolute_assets(self):
        page = extract_page(
            '''<html><head><title>Example</title><meta name="description" content="Description.">
            <meta property="og:image" content="/hero.jpg"></head><body><h1>Heading</h1>
            <p>First point. Second point!</p><img src="/photo.jpg"><script>hidden</script></body></html>''',
            'https://example.com/article',
        )
        self.assertEqual(page['title'], 'Example')
        self.assertEqual(page['headings'], ['Heading'])
        self.assertIn('First point.', page['paragraphs'][0])
        self.assertNotIn('hidden', page['text'])
        self.assertEqual(page['images'], ['https://example.com/hero.jpg', 'https://example.com/photo.jpg'])

    def test_public_profile_reads_only_available_posts_and_reports_coverage(self):
        def fake_fetch(url, cancel_check=None):
            if url == 'https://www.instagram.com/example':
                return url, PROFILE_HTML
            if url == 'https://www.instagram.com/p/abc123':
                return url, POST_HTML
            raise AssertionError(url)

        with patch('page_reader.fetch_html', side_effect=fake_fetch):
            result = analyze_public_page('https://www.instagram.com/example')
        self.assertEqual(result['pagesRead'], 2)
        self.assertEqual(result['coverage'], 'public-profile-sample')
        self.assertEqual(result['profile']['posts'][0]['title'], 'First public post')
        self.assertTrue(any('product update' in point.lower() for point in result['keyPoints']))
        self.assertEqual(result['warnings'], [])

    def test_blocked_profile_post_is_a_warning_not_fabricated_content(self):
        def fake_fetch(url, cancel_check=None):
            if url == 'https://www.instagram.com/example':
                return url, PROFILE_HTML
            raise ValueError('blocked')

        with patch('page_reader.fetch_html', side_effect=fake_fetch):
            result = analyze_public_page('https://www.instagram.com/example')
        self.assertEqual(result['pagesRead'], 1)
        self.assertEqual(result['profile']['posts'], [])
        self.assertTrue(any('Could not read' in warning for warning in result['warnings']))

    def test_profile_reader_does_not_follow_external_post_links(self):
        html = PROFILE_HTML.replace('href="/p/abc123"', 'href="https://outside.example/p/abc123"')
        with patch('page_reader.fetch_html', return_value=('https://www.instagram.com/example', html)) as fetch:
            result = analyze_public_page('https://www.instagram.com/example')
        self.assertEqual(fetch.call_count, 1)
        self.assertEqual(result['pagesRead'], 1)
        self.assertEqual(result['profile']['posts'], [])

    def test_profile_coverage_is_retained_when_post_reading_is_disabled(self):
        with patch('page_reader.fetch_html', return_value=('https://www.instagram.com/example', PROFILE_HTML)):
            result = analyze_public_page('https://www.instagram.com/example', include_profile=False)
        self.assertEqual(result['coverage'], 'public-profile-page')
        self.assertEqual(result['profile']['postLimit'], 0)
        self.assertEqual(result['pagesRead'], 1)

    def test_analysis_key_points_drive_an_exact_duration_plan(self):
        analysis = {
            'sourceUrl': 'https://example.com/article',
            'keyPoints': ['First useful point.', 'Second useful point.'],
            'images': [],
        }
        plan = build_plan(
            {'title': 'Example', 'hostname': 'example.com', 'url': 'https://example.com/article'},
            {'template': 'cinematic', 'aspect': '16:9', 'durationSec': 18}, analysis,
        )
        self.assertEqual(plan['version'], 2)
        self.assertEqual(sum(scene['duration'] for scene in plan['scenes']), 18)
        self.assertIn('First useful point.', [scene['narration'] for scene in plan['scenes']])
        self.assertTrue(all(scene['duration'] > 0 for scene in plan['scenes']))

    def test_portrait_plan_uses_the_4_by_5_canvas(self):
        plan = build_plan(
            {'title': 'Example', 'hostname': 'example.com', 'url': 'https://example.com'},
            {'template': 'cinematic', 'aspect': '4:5', 'durationSec': 6},
        )
        self.assertTrue(all(scene['width'] == 1080 and scene['height'] == 1350 for scene in plan['scenes']))


if __name__ == '__main__':
    unittest.main()
