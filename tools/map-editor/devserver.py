import http.server
import os
import sys
from urllib.parse import urlsplit, unquote

# shared/maps lives outside tools/map-editor/ (see client/devserver.py's identical GET aliasing, and
# server/src/Data/MapData.cs's doc comment for why the same map sources feed editor/server/client).
# This dev server also accepts PUT under /maps/... so the editor's Save/Compile buttons can write
# straight to the file (see MapIO.js) instead of the developer manually dropping in a download.
REPO_ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
MAPS_DIR = os.path.realpath(os.path.join(REPO_ROOT, 'shared', 'maps'))

# Locations tab's free-form world-layout sketch (see src/locations/WorldLayoutModel.js) isn't real game
# data, so it's a sidecar file next to this script rather than under shared/maps/ — WorldLayoutIO.js
# autosaves to this one exact path after every edit.
EDITOR_DIR = os.path.dirname(os.path.abspath(__file__))
WORLD_LAYOUT_FILE = os.path.join(EDITOR_DIR, 'world-layout.json')

class NoCacheHandler(http.server.SimpleHTTPRequestHandler):
    # Python's mimetypes module doesn't know ".cjs" (used for the vendored Clipper library, which
    # must stay CommonJS-format regardless of this package's "type": "module" — see its own comment)
    # and falls back to a generic type that some browsers refuse to execute as a <script>.
    extensions_map = {**http.server.SimpleHTTPRequestHandler.extensions_map, '.cjs': 'text/javascript'}

    def end_headers(self):
        self.send_header('Cache-Control', 'no-store')
        super().end_headers()

    def translate_path(self, path):
        candidate = self._maps_path(path)
        return candidate if candidate else super().translate_path(path)

    def _maps_path(self, path):
        """Resolves a /maps/... request path to a real path inside MAPS_DIR, or None if the request
        isn't under /maps/ or would escape MAPS_DIR (e.g. via "..")."""
        if not path.startswith('/maps/'):
            return None
        rel = unquote(urlsplit(path).path)[len('/maps/'):]
        candidate = os.path.realpath(os.path.join(MAPS_DIR, *rel.split('/')))
        if os.path.commonpath([candidate, MAPS_DIR]) == MAPS_DIR:
            return candidate
        return None

    def _world_layout_path(self, path):
        """Resolves an exact /world-layout.json request to the sidecar file next to this script, or
        None for anything else."""
        if unquote(urlsplit(path).path) != '/world-layout.json':
            return None
        return WORLD_LAYOUT_FILE

    def do_PUT(self):
        target = self._maps_path(self.path) or self._world_layout_path(self.path)
        if target is None:
            self.send_error(403, 'Writes are only allowed under /maps/<mapId>/... or /world-layout.json')
            return
        length = int(self.headers.get('Content-Length', 0))
        body = self.rfile.read(length)
        os.makedirs(os.path.dirname(target), exist_ok=True)
        with open(target, 'wb') as f:
            f.write(body)
        self.send_response(204)
        self.end_headers()

if __name__ == '__main__':
    os.chdir(os.path.dirname(os.path.abspath(__file__)))
    port = int(sys.argv[1]) if len(sys.argv) > 1 else 8081
    http.server.test(HandlerClass=NoCacheHandler, port=port)
