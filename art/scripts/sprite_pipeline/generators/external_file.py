"""A PNG made by any other tool (Figma, ComfyUI, a human) enters the pipeline through this generator: no network, no cost."""
import io
from pathlib import Path

from PIL import Image

from ..util import sha256_bytes
from .base import GenerationError, Generator, GenResult


class ExternalFileGenerator(Generator):
    name = 'external_file'
    network = False

    def __init__(self, path):
        self.path = Path(path)

    def generate(self, request):
        if not self.path.is_file():
            raise GenerationError('external file %s does not exist' % self.path)
        data = self.path.read_bytes()
        try:
            with Image.open(io.BytesIO(data)) as im:
                im.verify()
                size = im.size
        except Exception as e:                          # noqa: any decode failure means "not a usable PNG"
            raise GenerationError('external file %s is not a readable image: %s' % (self.path.name, e))
        if not data.startswith(b'\x89PNG'):
            raise GenerationError('external file %s is not a PNG' % self.path.name)
        return GenResult(png=data, response={'external_file': self.path.name, 'sha256': sha256_bytes(data), 'size': list(size)}, usage=None, seconds=0.0)
