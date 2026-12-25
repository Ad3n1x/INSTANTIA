import unittest
from pathlib import Path

try:
    import modal  # noqa: F401
except ImportError:
    modal = None


@unittest.skipIf(modal is None, 'Optional Modal SDK is not installed')
class ModalRecipeTests(unittest.TestCase):
    def test_modal_recipe_imports_without_cloud_credentials(self):
        import modal_app

        self.assertTrue(hasattr(modal_app, 'Studio'))
        self.assertTrue(hasattr(modal_app, 'app'))
        self.assertTrue(modal_app._ignore_build_artifacts(Path('/app/worker/.env')))
        self.assertTrue(modal_app._ignore_build_artifacts(Path('/app/worker/model.safetensors')))
        self.assertFalse(modal_app._ignore_build_artifacts(Path('/app/worker/.env.example')))


if __name__ == '__main__':
    unittest.main()
