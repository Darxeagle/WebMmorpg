"""Generate/edit an image via OpenAI's Images API (gpt-image-1 / gpt-image-1-mini).

Text-to-image (no --image) uses /v1/images/generations.
Image-editing (with --image, optionally repeated for multiple references) uses
/v1/images/edits, the same "reference image + instruction" shape as the local
OmniGen2 workflow.

Reads the API key from the OPENAI_API_KEY environment variable -- never pass
it on the command line.

Usage:
  python gen_gptimage.py "prompt text" --out result.png
  python gen_gptimage.py "prompt text" --image ref.png --out result.png
  python gen_gptimage.py "prompt text" --image ref.png --model gpt-image-1-mini --size 1024x1024 --out result.png
"""
import argparse
import base64
import os
import sys

import requests

API_BASE = "https://api.openai.com/v1"


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("prompt")
    ap.add_argument("--image", action="append", default=[], help="reference image path, repeatable")
    ap.add_argument("--model", default="gpt-image-1-mini")
    ap.add_argument("--size", default="1024x1024")
    ap.add_argument("--background", default="auto", choices=["auto", "transparent", "opaque"])
    ap.add_argument("--out", default="gptimage_out.png")
    args = ap.parse_args()

    api_key = os.environ.get("OPENAI_API_KEY")
    if not api_key:
        print("ERROR: OPENAI_API_KEY not set in this process's environment.", file=sys.stderr)
        sys.exit(1)

    headers = {"Authorization": f"Bearer {api_key}"}

    if args.image:
        url = f"{API_BASE}/images/edits"
        files = [
            ("image[]", (os.path.basename(p), open(p, "rb"), "image/png"))
            for p in args.image
        ]
        data = {"model": args.model, "prompt": args.prompt, "size": args.size, "background": args.background, "output_format": "png"}
        resp = requests.post(url, headers=headers, data=data, files=files, timeout=180)
    else:
        url = f"{API_BASE}/images/generations"
        data = {"model": args.model, "prompt": args.prompt, "size": args.size, "background": args.background, "output_format": "png"}
        resp = requests.post(url, headers=headers, json=data, timeout=180)

    if resp.status_code != 200:
        print(f"ERROR {resp.status_code}: {resp.text}", file=sys.stderr)
        sys.exit(1)

    payload = resp.json()
    b64 = payload["data"][0]["b64_json"]
    with open(args.out, "wb") as f:
        f.write(base64.b64decode(b64))
    print(f"saved {args.out}")


if __name__ == "__main__":
    main()
