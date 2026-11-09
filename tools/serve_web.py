#!/usr/bin/env python3
"""Serves the Godot web build and the static game data from ONE origin, for a phone on the LAN (stdlib only).

    python tools/serve_web.py [--port 8082] [--tls-port 8443] [--bind 0.0.0.0] [--build clientGodot/build/web]

Plain http on --port (desktop / localhost) and https on --tls-port with the self-signed certificate of
clientGodot/build/certs/ (tools/make_dev_cert.sh): a phone browser refuses to run a Godot web build on a non-secure origin
(plain http on a LAN address). Either port 0 switches that listener off; https is skipped when the certificate is missing.

Layout (the nginx static layout of static.nginx.conf / docker-compose.yml, plus the page itself):

    /maps/...        shared/maps/...         compiled client maps, decor_registry.json
    /art-cache/...   shared/art-cache/...    NPC / player art tokens
    /sprites/...     shared/sprites/...      animated sprite sets
    anything else    <build>/...             index.html, the .wasm, .pck, .js of the export (/ -> index.html)
    /__tg_stub/telegram-web-app.js           tools/telegram_web_app_stub.js, ONLY with ?tgstub=1 (a test stand-in for Telegram's script)

Every response carries CORS headers (Access-Control-Allow-Origin: *) and Cache-Control: no-cache (the browser may keep a copy but
must revalidate it: the files carry Last-Modified / ETag, so an unchanged 39 MB .wasm costs a 304), like the nginx host: maps are rewritten
live and the build is re-exported often. The web build is exported WITHOUT thread support, so no COOP/COEP headers are needed.

Compression: the .wasm, .pck, .js and .html of the build are gzipped ONCE (level 9) into a cache folder next to the build (--gz-dir, default
clientGodot/build/web_gz/, git-ignored; rebuilt when the source file is newer) and served with `Content-Encoding: gzip`, `Vary: Accept-Encoding`
and the compressed Content-Length to a client that sends `Accept-Encoding: gzip` (about a third of the .wasm and half of the .pck on the wire).
No brotli: it is not in the standard library and nothing is installed for it. See clientGodot/docs/web-build.md.
"""
import argparse
import email.utils
import gzip
import hashlib
import mimetypes
import os
import re
import shutil
import ssl
import sys
import threading
from http import HTTPStatus
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, unquote, urlsplit

REPO = os.path.abspath(os.path.join(os.path.dirname(os.path.abspath(__file__)), ".."))

# URL prefix -> folder under shared/ (the same three locations static.nginx.conf serves).
SHARED_PREFIXES = {"/maps/": "maps", "/art-cache/": "art-cache", "/sprites/": "sprites"}

MIME = {
    ".wasm": "application/wasm",
    ".pck": "application/octet-stream",
    ".js": "text/javascript",
    ".mjs": "text/javascript",
    ".json": "application/json",
    ".html": "text/html; charset=utf-8",
    ".png": "image/png",
    ".svg": "image/svg+xml",
    ".webp": "image/webp",
}


# Test stand-in for Telegram's telegram-web-app.js (see clientGodot/docs/telegram-mini-app.md): served at STUB_URL_PATH ONLY when the request has
# ?tgstub=1 (the Telegram shell asks for it only for a page opened with ?tgstub=1); every other request for it is a 404.
STUB_URL_PATH = "/__tg_stub/telegram-web-app.js"
STUB_FILE = os.path.join(REPO, "tools", "telegram_web_app_stub.js")


# Build files worth compressing (already-compressed images and the small maps are not).
GZIP_EXTENSIONS = {".wasm", ".pck", ".js", ".html"}
GZIP_LEVEL = 9
_gz_lock = threading.Lock()


def accepts_gzip(header):
    """True when an Accept-Encoding header allows gzip (a `gzip;q=0` refuses it)."""
    for part in (header or "").split(","):
        name, _, params = part.strip().partition(";")
        if name.strip().lower() in ("gzip", "x-gzip", "*"):
            q = re.search(r"q\s*=\s*([0-9.]+)", params)
            return float(q.group(1)) > 0 if q else True
    return False


def gzip_cache_path(gz_dir, source):
    """Where the compressed copy of `source` lives: the folder's name for it is a hash of the full path + its base name."""
    digest = hashlib.sha1(source.encode("utf-8")).hexdigest()[:12]
    return os.path.join(gz_dir, "%s-%s.gz" % (os.path.basename(source), digest))


def ensure_gzip(gz_dir, source):
    """The compressed copy of `source` (created or refreshed when the source is newer), or None when it cannot be made."""
    target = gzip_cache_path(gz_dir, source)
    try:
        src_stat = os.stat(source)
        if os.path.isfile(target) and os.stat(target).st_mtime_ns >= src_stat.st_mtime_ns:
            return target
        with _gz_lock:   # one compressor at a time (a 40 MB file takes seconds); the second caller finds it done
            if os.path.isfile(target) and os.stat(target).st_mtime_ns >= os.stat(source).st_mtime_ns:
                return target
            os.makedirs(gz_dir, exist_ok=True)
            tmp = target + ".tmp"
            with open(source, "rb") as src, open(tmp, "wb") as raw:
                with gzip.GzipFile(filename="", mode="wb", fileobj=raw, compresslevel=GZIP_LEVEL, mtime=0) as out:
                    shutil.copyfileobj(src, out, 1 << 20)
            os.utime(tmp, ns=(src_stat.st_atime_ns, os.stat(source).st_mtime_ns))   # same stamp as the source: "not older" means fresh
            os.replace(tmp, target)
            return target
    except OSError:
        return None


def warm_gzip(gz_dir, build_dir):
    """Compresses every candidate file of the build once, so the first phone does not wait for it."""
    for name in sorted(os.listdir(build_dir)):
        full = os.path.join(build_dir, name)
        if os.path.isfile(full) and os.path.splitext(name)[1].lower() in GZIP_EXTENSIONS:
            ensure_gzip(gz_dir, full)


class Handler(SimpleHTTPRequestHandler):
    protocol_version = "HTTP/1.1"
    build_dir = ""
    shared_dir = ""
    gz_dir = ""
    vary_encoding = False

    def send_head(self):
        """The file, or its gzipped copy for a client that takes gzip (only the build's own files, see GZIP_EXTENSIONS)."""
        source = self.translate_path(self.path)
        compressible = (self.gz_dir and os.path.isfile(source) and os.path.splitext(source)[1].lower() in GZIP_EXTENSIONS
                        and source.startswith(self.build_dir + os.sep) and accepts_gzip(self.headers.get("Accept-Encoding")))
        gz = ensure_gzip(self.gz_dir, source) if compressible else None
        if gz is None:
            self.vary_encoding = bool(self.gz_dir) and os.path.splitext(source)[1].lower() in GZIP_EXTENSIONS   # the plain copy varies by the header too
            return super().send_head()
        src_stat = os.stat(source)
        gz_size = os.stat(gz).st_size
        etag = '"%x-%x-gz"' % (src_stat.st_mtime_ns, src_stat.st_size)
        last_modified = email.utils.formatdate(src_stat.st_mtime, usegmt=True)
        if self.headers.get("If-None-Match") == etag or (
                "If-None-Match" not in self.headers and self.headers.get("If-Modified-Since") == last_modified):
            self.send_response(HTTPStatus.NOT_MODIFIED)
            self.send_header("ETag", etag)
            self.send_header("Vary", "Accept-Encoding")
            self.end_headers()
            return None
        f = open(gz, "rb")
        self.send_response(HTTPStatus.OK)
        self.send_header("Content-Type", self.guess_type(source))
        self.send_header("Content-Encoding", "gzip")
        self.send_header("Vary", "Accept-Encoding")
        self.send_header("Content-Length", str(gz_size))
        self.send_header("Last-Modified", last_modified)
        self.send_header("ETag", etag)
        self.end_headers()
        return f

    def translate_path(self, path):
        url_path = unquote(urlsplit(path).path)
        if url_path == STUB_URL_PATH:
            wanted = parse_qs(urlsplit(path).query).get("tgstub") == ["1"]
            return STUB_FILE if wanted else os.path.join(self.build_dir, "__forbidden__")
        root, rel = self.build_dir, url_path.lstrip("/")
        for prefix, folder in SHARED_PREFIXES.items():
            if url_path.startswith(prefix):
                root, rel = os.path.join(self.shared_dir, folder), url_path[len(prefix):]
                break
        full = os.path.abspath(os.path.join(root, rel))
        # Never leave the folder that was picked ("..", absolute segments, drive letters).
        if full != root and not full.startswith(root + os.sep):
            return os.path.join(root, "__forbidden__")
        return full

    def guess_type(self, path):
        ext = os.path.splitext(path)[1].lower()
        return MIME.get(ext) or mimetypes.guess_type(path)[0] or "application/octet-stream"

    def end_headers(self):
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Access-Control-Allow-Methods", "GET, HEAD, OPTIONS")
        self.send_header("Access-Control-Allow-Headers", "*")
        self.send_header("Cache-Control", "no-cache")
        if self.vary_encoding:
            self.send_header("Vary", "Accept-Encoding")
            self.vary_encoding = False
        super().end_headers()

    def do_OPTIONS(self):
        self.send_response(HTTPStatus.NO_CONTENT)
        self.send_header("Content-Length", "0")
        self.end_headers()

    def list_directory(self, path):  # no directory listings: like nginx without autoindex
        self.send_error(HTTPStatus.NOT_FOUND, "File not found")
        return None

    def log_message(self, fmt, *args):
        sys.stderr.write("%s %s\n" % (self.address_string(), fmt % args))


class TlsServer(ThreadingHTTPServer):
    """https: the handshake runs in the per-connection thread (not in accept), so a browser's idle speculative
    connections or a rejected certificate never stall the other requests."""
    tls_context = None

    def finish_request(self, request, client_address):
        request.settimeout(30)
        try:
            request = self.tls_context.wrap_socket(request, server_side=True)
        except (ssl.SSLError, OSError):
            return  # the client dropped or refused the certificate
        super().finish_request(request, client_address)


def make_server(bind, port, tls_files):
    if not tls_files:
        return ThreadingHTTPServer((bind, port), Handler)
    ctx = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
    ctx.load_cert_chain(*tls_files)
    srv = TlsServer((bind, port), Handler)
    srv.tls_context = ctx
    return srv


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--port", type=int, default=8082, help="plain http port, 0 = off")
    ap.add_argument("--tls-port", type=int, default=8443, help="https port, 0 = off")
    ap.add_argument("--cert", default=os.path.join(REPO, "clientGodot", "build", "certs", "dev.crt"))
    ap.add_argument("--key", default=os.path.join(REPO, "clientGodot", "build", "certs", "dev.key"))
    ap.add_argument("--bind", default="0.0.0.0")
    ap.add_argument("--build", default=os.path.join(REPO, "clientGodot", "build", "web"))
    ap.add_argument("--shared", default=os.path.join(REPO, "shared"))
    ap.add_argument("--gz-dir", default=None, help="folder of the precompressed copies (default: web_gz next to the build folder), '' = no compression")
    opts = ap.parse_args()

    Handler.build_dir = os.path.abspath(opts.build)
    Handler.shared_dir = os.path.abspath(opts.shared)
    if opts.gz_dir is None:
        Handler.gz_dir = os.path.join(os.path.dirname(Handler.build_dir), "web_gz")
    else:
        Handler.gz_dir = os.path.abspath(opts.gz_dir) if opts.gz_dir else ""
    if Handler.gz_dir and os.path.isdir(Handler.build_dir):
        threading.Thread(target=warm_gzip, args=(Handler.gz_dir, Handler.build_dir), daemon=True).start()
    if not os.path.isfile(os.path.join(Handler.build_dir, "index.html")):
        print("warning: %s has no index.html yet (export the web build first, see clientGodot/docs/web-build.md)" % Handler.build_dir)
    servers = []
    if opts.port:
        servers.append(("http", opts.port, make_server(opts.bind, opts.port, None)))
    if opts.tls_port:
        if os.path.isfile(opts.cert) and os.path.isfile(opts.key):
            servers.append(("https", opts.tls_port, make_server(opts.bind, opts.tls_port, (opts.cert, opts.key))))
        else:
            print("warning: no certificate (%s), https is off; run tools/make_dev_cert.sh" % opts.cert)
    if not servers:
        sys.exit("nothing to serve (both ports are 0 or the certificate is missing)")
    for scheme, port, srv in servers:
        print("serving %s (+ %s for /maps /art-cache /sprites) on %s://%s:%d/" % (Handler.build_dir, Handler.shared_dir, scheme, opts.bind, port), flush=True)
    for _, _, srv in servers[1:]:
        threading.Thread(target=srv.serve_forever, daemon=True).start()
    try:
        servers[0][2].serve_forever()
    except KeyboardInterrupt:
        pass


if __name__ == "__main__":
    main()
