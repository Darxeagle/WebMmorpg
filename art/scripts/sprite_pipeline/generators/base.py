"""The Generator interface: (prompt + reference pictures) -> one raw PNG, with the numbers the budget guard and the log need."""
from dataclasses import dataclass, field

from ..util import SpriteError

DEFAULT_MODEL = 'gpt-image-2.5-flare'
DEFAULT_SIZE = '1408x1408'


class GenerationError(SpriteError):
    """A call failed (network, 5xx after retries, no key, ...). The message never contains the API key."""


class Refused(GenerationError):
    """A non-retryable answer (moderation, bad parameter ...)."""


@dataclass
class GenRequest:
    label: str                                              # file stem of this call's outputs (sheet_c1, walk_c2 ...)
    prompt: str
    refs: list = field(default_factory=list)                # [(name, png bytes)] in the order the prompt describes them
    mask: bytes = None                                      # optional PNG, size of the FIRST ref: transparent pixels = the area the model may repaint (the rest stays)
    size: str = DEFAULT_SIZE
    quality: str = 'low'
    model: str = DEFAULT_MODEL


@dataclass
class GenResult:
    png: bytes
    response: dict = field(default_factory=dict)            # the API answer without the image data
    usage: dict = None
    seconds: float = 0.0
    attempts: int = 1


class Generator:
    """Subclass and implement generate(). `name` goes into the log; `network` says whether a call can cost money."""
    name = 'base'
    network = False

    def generate(self, request):
        raise NotImplementedError
