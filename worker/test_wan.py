import unittest
from types import SimpleNamespace

from wan import chunk_frame_counts, compatible_dimensions, normalize_frame_count


class WanTests(unittest.TestCase):
    def test_frame_counts_follow_the_causal_vae_grid(self):
        self.assertEqual(normalize_frame_count(9), 17)
        self.assertEqual(normalize_frame_count(81), 81)
        self.assertEqual(normalize_frame_count(82), 81)
        self.assertEqual(chunk_frame_counts(97, 81), [81, 17])
        self.assertEqual(chunk_frame_counts(145, 81), [81, 65])

    def test_dimensions_are_rounded_to_the_model_grid(self):
        pipe = SimpleNamespace(
            vae_scale_factor_spatial=1,
            transformer=SimpleNamespace(config=SimpleNamespace(patch_size=[1, 16])),
        )
        self.assertEqual(compatible_dimensions(pipe, 1281, 701), (1280, 688))
        self.assertEqual(compatible_dimensions(pipe, 8, 8), (16, 16))


if __name__ == '__main__':
    unittest.main()
