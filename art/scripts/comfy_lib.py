"""comfy_lib.py - the small ComfyUI helpers the art scripts share (standard library only): the HTTP runner, jsonl logs, prompt identity.

Was part of ground_gen.py (the ground tile pipeline, removed with the ground materials, see .claude/design/no-materials/DECISIONS.md D11); the decor
scripts (decor_lib.py and friends) use these helpers. The server URL comes from COMFY_URL (default http://127.0.0.1:8188).

  prompt_version(tpl)   "v3" from the title of node 4 of a workflow template ("prompt v3 ...")
  run(workflow, out)    submit a workflow, poll, download the first output image -> (seconds, prompt_id, comfy_filename)
  append_jsonl / read_jsonl   the roll logs
  prompt_sha(text)      sha1[:10] of a final prompt text: identifies the wording of a roll
"""
import hashlib
import json
import os
import re
import time
import urllib.error
import urllib.parse
import urllib.request

COMFY = os.environ.get("COMFY_URL", "http://127.0.0.1:8188")


def prompt_version(tpl):
    m = re.search(r"prompt (v\d+)", tpl["4"].get("_meta", {}).get("title", ""))
    return m.group(1) if m else "v0"


def upload_image(path, name):
    """Upload a PNG into ComfyUI's input folder (overwriting [param name]); returns the name a LoadImage node takes."""
    boundary = "----comfylib" + hashlib.sha1(name.encode()).hexdigest()[:16]
    with open(path, "rb") as f:
        data = f.read()
    body = (f'--{boundary}\r\nContent-Disposition: form-data; name="image"; filename="{name}"\r\nContent-Type: image/png\r\n\r\n').encode() + data + \
           (f'\r\n--{boundary}\r\nContent-Disposition: form-data; name="overwrite"\r\n\r\ntrue\r\n--{boundary}--\r\n').encode()
    req = urllib.request.Request(COMFY + "/upload/image", data=body, headers={"Content-Type": "multipart/form-data; boundary=" + boundary})
    return json.load(urllib.request.urlopen(req, timeout=60))["name"]


def run(workflow, out_path, timeout=900):
    """Submit, poll, download the first output image. Returns (seconds, prompt_id, comfy_filename)."""
    t0 = time.time()
    req = urllib.request.Request(COMFY + "/prompt", data=json.dumps({"prompt": workflow}).encode(), headers={"Content-Type": "application/json"})
    try:
        res = json.load(urllib.request.urlopen(req, timeout=30))
    except urllib.error.HTTPError as e:
        raise SystemExit("submit failed: " + e.read().decode()[:2000])
    if res.get("node_errors"):
        raise SystemExit("node_errors: " + json.dumps(res["node_errors"])[:2000])
    pid = res["prompt_id"]
    while time.time() - t0 < timeout:
        h = json.load(urllib.request.urlopen(f"{COMFY}/history/{pid}", timeout=30))
        if pid in h:
            e = h[pid]
            st = e.get("status", {})
            if st.get("status_str") == "error":
                raise SystemExit("execution error: " + json.dumps(st)[:3000])
            if st.get("completed"):
                for o in e["outputs"].values():
                    if o.get("images"):
                        i = o["images"][0]
                        q = urllib.parse.urlencode({"filename": i["filename"], "subfolder": i.get("subfolder", ""), "type": i.get("type", "output")})
                        os.makedirs(os.path.dirname(os.path.abspath(out_path)), exist_ok=True)
                        urllib.request.urlretrieve(f"{COMFY}/view?{q}", out_path)
                        return round(time.time() - t0, 1), pid, i["filename"]
        time.sleep(0.5)
    raise SystemExit("timeout")


def append_jsonl(path, entry):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, "a", encoding="utf-8") as f:
        f.write(json.dumps(entry, ensure_ascii=True) + "\n")


def read_jsonl(path):
    if not os.path.exists(path):
        return []
    with open(path, encoding="utf-8") as f:
        return [json.loads(line) for line in f if line.strip()]


def prompt_sha(text):
    """sha1[:10] of a final prompt text: identifies the wording of a roll (the decor logs use it)."""
    return hashlib.sha1(text.encode()).hexdigest()[:10]
