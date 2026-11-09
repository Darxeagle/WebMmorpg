"""Remove background via BiRefNet directly over ComfyUI's HTTP API, bypassing the
MCP remove_background tool (useful when that tool is unavailable). Mirrors
gen_zimage.py's submit/poll/fetch pattern.

Usage: python cutout_bg.py <source_image_already_in_comfyui_input> <out.png>
"""
import argparse
import json
import os
import sys
import time
import urllib.error
import urllib.parse
import urllib.request

COMFY_URL = "http://127.0.0.1:8000"


def build_workflow(image_filename, model="BiRefNet_toonout"):
    return {
        "1": {"inputs": {"image": image_filename}, "class_type": "LoadImage"},
        "2": {"inputs": {"image": ["1", 0], "model": model, "background": "Alpha",
                         "mask_blur": 0, "mask_offset": 0, "invert_output": False,
                         "refine_foreground": False, "background_color": "#222222"},
              "class_type": "BiRefNetRMBG"},
        "3": {"inputs": {"images": ["2", 0], "filename_prefix": "cutout"}, "class_type": "SaveImage"},
    }


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("image_filename", help="filename already uploaded to ComfyUI's input dir")
    ap.add_argument("out")
    ap.add_argument("--timeout", type=float, default=300.0)
    args = ap.parse_args()

    wf = build_workflow(args.image_filename)
    data = json.dumps({"prompt": wf}).encode()
    req = urllib.request.Request(f"{COMFY_URL}/prompt", data=data, headers={"Content-Type": "application/json"})
    try:
        with urllib.request.urlopen(req, timeout=15) as resp:
            result = json.load(resp)
    except urllib.error.HTTPError as e:
        print(f"ERROR submitting prompt: {e.read().decode()}", file=sys.stderr)
        sys.exit(1)

    if result.get("node_errors"):
        print(f"ERROR node_errors: {json.dumps(result['node_errors'])}", file=sys.stderr)
        sys.exit(1)
    prompt_id = result["prompt_id"]

    deadline = time.time() + args.timeout
    entry = None
    while time.time() < deadline:
        with urllib.request.urlopen(f"{COMFY_URL}/history/{prompt_id}", timeout=15) as resp:
            hist = json.load(resp)
        if prompt_id in hist:
            entry = hist[prompt_id]
            status = entry.get("status", {})
            if status.get("status_str") == "error":
                print(f"ERROR execution failed: {json.dumps(status)}", file=sys.stderr)
                sys.exit(1)
            if status.get("completed"):
                break
        time.sleep(1)
    else:
        print("ERROR timed out waiting for cutout", file=sys.stderr)
        sys.exit(1)

    img_info = None
    for out in entry["outputs"].values():
        if "images" in out and out["images"]:
            img_info = out["images"][0]
            break
    if not img_info:
        print("ERROR no image output found", file=sys.stderr)
        sys.exit(1)

    filename = img_info["filename"]
    subfolder = img_info.get("subfolder", "")
    img_type = img_info.get("type", "output")
    q = urllib.parse.urlencode({"filename": filename, "subfolder": subfolder, "type": img_type})
    urllib.request.urlretrieve(f"{COMFY_URL}/view?{q}", args.out)
    print(os.path.abspath(args.out))


if __name__ == "__main__":
    main()
