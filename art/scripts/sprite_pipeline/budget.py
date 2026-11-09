"""Cost estimate and the hard budget guard for generation calls.

`log.jsonl` (one JSON line per call, in the work dir of the character: art/sprites/raw/<id>/log.jsonl) is the ledger: the running total is the sum of the
`est_cost_usd` of its lines. A call is refused BEFORE it is made when running total + reserved + its estimate would exceed the cap. Parallel candidates
reserve their estimate under a lock, so N threads cannot jointly overshoot. After a call the real cost (from the response `usage`) replaces the estimate.

Prices ($ per million tokens) are the user's: text in 5, image in 8, image out 30. Output tokens per call by quality: low = 255 (measured in Trial A at
1408 x 1408), high = 2294 (measured in RpgGodot's sessions, 1408 x 1408); medium is NOT measured (a guess between them) - it only matters for estimates.
"""
import json
import threading
from pathlib import Path

from .util import SpriteError, read_jsonl

PRICE = {'text_in': 5.0, 'image_in': 8.0, 'image_out': 30.0}
OUTPUT_TOKENS = {'low': 255, 'medium': 1000, 'high': 2294}          # medium: unmeasured guess
OUTPUT_TOKENS_MEASURED = {'low': True, 'medium': False, 'high': True}
IMAGE_TOKENS_PER_REF = 1024
CHARS_PER_TOKEN = 3.9                                                 # Trial A: 5.8k characters of prompt = 1494 text tokens


class BudgetExceeded(SpriteError):
    """The call would take the running total over the cap."""


def cost_from_usage(usage):
    """$ from a response `usage` object (input_tokens_details gives the text / image split); None when there is no usage."""
    if not usage:
        return None
    det = usage.get('input_tokens_details') or {}
    img_in, txt_in = det.get('image_tokens'), det.get('text_tokens')
    if img_in is None or txt_in is None:
        img_in, txt_in = 0, usage.get('input_tokens', 0)
    out = usage.get('output_tokens', 0)
    return round((txt_in * PRICE['text_in'] + img_in * PRICE['image_in'] + out * PRICE['image_out']) / 1e6, 5)


def estimate_cost(prompt, n_refs, quality='low'):
    """Estimated cost of one image-edit call before it is made: {text_tokens, image_tokens, output_tokens, usd, measured}."""
    text = int(len(prompt) / CHARS_PER_TOKEN) + 1
    img = n_refs * IMAGE_TOKENS_PER_REF
    out = OUTPUT_TOKENS.get(quality, OUTPUT_TOKENS['high'])
    usd = round((text * PRICE['text_in'] + img * PRICE['image_in'] + out * PRICE['image_out']) / 1e6, 5)
    return {'text_tokens': text, 'image_tokens': img, 'output_tokens': out, 'usd': usd, 'measured': OUTPUT_TOKENS_MEASURED.get(quality, False)}


class Budget:
    """The ledger of one work dir with a cap in USD."""

    def __init__(self, log_path, cap_usd):
        self.log_path = Path(log_path)
        self.cap = float(cap_usd)
        self._lock = threading.Lock()
        self._reserved = 0.0

    def entries(self):
        return read_jsonl(self.log_path)

    def spent(self):
        return round(sum(e.get('est_cost_usd') or 0.0 for e in self.entries()), 5)

    def reserve(self, estimate_usd):
        """Take [param estimate_usd] off the remaining budget or raise BudgetExceeded. Returns the amount to pass to settle()."""
        with self._lock:
            total = self.spent() + self._reserved + estimate_usd
            if total > self.cap + 1e-9:
                raise BudgetExceeded('refused: this call (~$%.4f) would take the total to ~$%.4f, over the cap of $%.2f (spent so far $%.4f, in flight $%.4f)' %
                                     (estimate_usd, total, self.cap, self.spent(), self._reserved))
            self._reserved += estimate_usd
            return estimate_usd

    def settle(self, reserved, entry=None):
        """Release a reservation and (optionally) append the ledger line of the finished call, in one step."""
        with self._lock:
            self._reserved = max(0.0, self._reserved - reserved)
            if entry is not None:
                self.log_path.parent.mkdir(parents=True, exist_ok=True)
                with open(self.log_path, 'a', encoding='utf-8') as f:
                    f.write(json.dumps(entry, ensure_ascii=True) + '\n')
