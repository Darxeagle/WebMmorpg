#!/usr/bin/env python3
"""World-map tool: a local web page that paints the seamless world picture square by square (see README.md).

    python tools/world-map/server.py [--port 8765] [--worlds DIR] [--fake]
    python tools/world-map/server.py import --world ID --cell X,Y --span CxR --image FILE     (store an existing picture as imported squares)

Needs Python 3 with Pillow, numpy and requests (the art pipeline's own requirements). The OpenAI key comes from the OPENAI_API_KEY environment
variable only; it is never read by the page, logged or written. --fake uses a procedural generator: no network, no cost.
The server listens on 127.0.0.1 only and a POST needs the X-WorldMap header (a web page in another tab cannot send it without a CORS preflight, which is refused).
"""
import argparse
import base64
import binascii
import json
import threading
import mimetypes
import sys
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, unquote, urlparse

import core
import mapdesign

STATIC = core.TOOL_DIR / 'static'
GET_APIS = ('/api/worlds', '/api/world', '/api/seams', '/api/art_tokens', '/api/design_status')      # read-only; everything else is a POST


class App:
    def __init__(self, worlds_dir, fake):
        self.worlds_dir = Path(worlds_dir)
        self.generator = core.FakeGenerator() if fake else core.OpenAIEditGenerator()
        self.fake = fake
        self.open_worlds = {}
        self.job = None                 # the one running design 'collect' job: {world, cell, state, log, error}
        self.map_agent_cmd = None       # tests point this at a fake map-agent

    def world(self, world_id):
        core.check_id(world_id)
        if world_id not in self.open_worlds:
            if not (self.worlds_dir / world_id / 'world.json').is_file():
                raise core.WorldError('no such world: ' + world_id)
            self.open_worlds[world_id] = core.World(self.worlds_dir / world_id)
        return self.open_worlds[world_id]

    # each api_* takes the parsed JSON body (or query) and returns a JSON-able value
    def api_worlds(self, _):
        return {'worlds': core.list_worlds(self.worlds_dir), 'fake': self.fake}

    def api_world(self, q):
        return self.world(q['id']).view()

    def api_create(self, b):
        core.check_id(b.get('id'))
        w = core.World.create(self.worlds_dir / b['id'], b.get('brief'), b.get('style'), b.get('settings'))
        self.open_worlds[b['id']] = w
        return w.view()

    def api_settings(self, b):
        w = self.world(b['id'])
        with w.lock:
            if 'brief' in b:
                w.data['brief'] = str(b['brief'])
            if 'style' in b:
                w.data['style'] = str(b['style'])
            if 'settings' in b:
                w.data['settings'] = core.check_settings({**w.settings, **b['settings']})
            w.save()
        return w.view()

    def api_prepare(self, b):
        w = self.world(b['id'])
        r = core.prepare(w, b['mode'], int(b.get('x', 0)), int(b.get('y', 0)), [tuple(c) for c in b.get('redo', [])], str(b.get('extra', '')))
        r['fake'] = self.fake
        return r

    def api_send(self, b):
        w = self.world(b['id'])
        return core.send(w, str(b['prompt']), self.generator)

    def api_clear(self, b):
        w = self.world(b['id'])
        with w.lock:
            w.clear([tuple(c) for c in b['cells']], b.get('layer', 'both'))
            w.save()
        return w.view()

    def api_activate(self, b):
        w = self.world(b['id'])
        with w.lock:
            w.set_active(int(b['x']), int(b['y']), b['layer'], b.get('run'))
            w.save()
        return w.view()

    def _edit(self, b, fn):
        """Run fn(world) under the world's lock, save, and return the page's view of the world."""
        w = self.world(b['id'])
        with w.lock:
            fn(w)
            w.save()
        return w.view()

    def api_overlay_add(self, b):
        try:
            png = base64.b64decode(b['data'], validate=True)
            return self._edit(b, lambda w: w.add_overlay(png, b['x'], b['y']))
        except (binascii.Error, OSError):         # not base64, or a picture PIL cannot read
            raise core.WorldError('that is not a picture the tool can read')

    def api_overlay_update(self, b):
        return self._edit(b, lambda w: w.update_overlay(b['oid'], b['fields']))

    def api_overlay_delete(self, b):
        return self._edit(b, lambda w: w.delete_overlay(b['oid']))

    def api_overlay_move(self, b):
        return self._edit(b, lambda w: w.move_overlay(b['oid'], 1 if int(b['step']) > 0 else -1))

    def api_token_add(self, b):
        return self._edit(b, lambda w: w.add_token(b['kind'], b.get('name'), b['x'], b['y']))

    def api_token_update(self, b):
        return self._edit(b, lambda w: w.update_token(b['tid'], b['x'], b['y']))

    def api_token_delete(self, b):
        return self._edit(b, lambda w: w.delete_token(b['tid']))

    def api_art_tokens(self, _):
        png, ax, ay = core.player_token()
        return {'names': core.art_tokens(), 'player': {'anchor': [ax, ay]}}

    def api_design_prepare(self, b):
        w = self.world(b['id'])
        return mapdesign.prepare(w, int(b['x']), int(b['y']), str(b.get('extra', '')), self.map_agent_cmd)

    def api_design_revise(self, b):
        return mapdesign.revise(self.world(b['id']), int(b['x']), int(b['y']))

    def api_design_finish(self, b):
        """Starts the collect job (validate, compile, bake, cut: minutes) in a thread; the page polls api_design_status."""
        w = self.world(b['id'])
        x, y = int(b['x']), int(b['y'])
        if self.job and self.job['state'] == 'running':
            raise core.WorldError('a design is being collected already (%s,%s of %s)' % (*self.job['cell'], self.job['world']))
        job = self.job = {'world': b['id'], 'cell': [x, y], 'state': 'running', 'log': [], 'error': None}

        def work():
            try:
                mapdesign.finish(w, x, y, lambda s: job['log'].append(s), self.map_agent_cmd)
                job['state'] = 'done'
            except Exception as e:             # noqa: the page shows the message; a traceback could carry paths of other tools
                job['state'], job['error'] = 'failed', str(e)[:600] if isinstance(e, core.WorldError) else 'internal error: %s' % type(e).__name__
        threading.Thread(target=work, daemon=True).start()
        return {'started': True}

    def api_design_status(self, q):
        return self.job if self.job and self.job['world'] == q.get('id') else {'state': 'idle'}

    def api_seams(self, q):
        return core.seams(self.world(q['id']))


def make_handler(app):
    class Handler(BaseHTTPRequestHandler):
        server_version = 'WorldMap'

        def log_message(self, fmt, *args):          # one short line per request; no bodies (a prompt is long, and nothing secret is in a path)
            sys.stderr.write('%s %s\n' % (self.command, self.path.split('?')[0]))

        def _host_ok(self):
            host = (self.headers.get('Host') or '').split(':')[0]
            return host in ('127.0.0.1', 'localhost')

        def _json(self, code, obj):
            data = json.dumps(obj).encode('utf-8')
            self.send_response(code)
            self.send_header('Content-Type', 'application/json')
            self.send_header('Content-Length', str(len(data)))
            self.send_header('Cache-Control', 'no-store')
            self.end_headers()
            self.wfile.write(data)

        def _file(self, path):
            if not path.is_file():
                return self._json(404, {'error': 'not found'})
            self._bytes(path.read_bytes(), mimetypes.guess_type(str(path))[0] or 'application/octet-stream')

        def _bytes(self, data, ctype):
            self.send_response(200)
            self.send_header('Content-Type', ctype)
            self.send_header('Content-Length', str(len(data)))
            # picture file names carry their run id and are never rewritten, except a draft and the world's own files
            self.send_header('Cache-Control', 'no-cache')
            self.end_headers()
            self.wfile.write(data)

        def _safe(self, base, rel):
            p = (base / unquote(rel)).resolve()
            return p if base.resolve() in p.parents or p == base.resolve() else None

        def do_GET(self):
            if not self._host_ok():
                return self._json(403, {'error': 'bad host'})
            u = urlparse(self.path)
            q = {k: v[0] for k, v in parse_qs(u.query).items()}
            try:
                if u.path == '/':
                    return self._file(STATIC / 'index.html')
                if u.path.startswith('/static/'):
                    p = self._safe(STATIC, u.path[len('/static/'):])
                    return self._file(p) if p else self._json(404, {'error': 'not found'})
                if u.path == '/token/player.png':
                    return self._bytes(core.player_token()[0], 'image/png')
                if u.path.startswith('/token/art/'):
                    name = unquote(u.path[len('/token/art/'):])
                    return self._file(core.ART_DIR / name) if core.ART_NAME_RE.fullmatch(name) else self._json(404, {'error': 'not found'})
                if u.path.startswith('/files/'):
                    parts = u.path[len('/files/'):].split('/', 1)
                    core.check_id(parts[0])
                    p = self._safe(app.worlds_dir / parts[0], parts[1]) if len(parts) == 2 else None
                    return self._file(p) if p else self._json(404, {'error': 'not found'})
                fn = getattr(app, 'api_' + u.path[len('/api/'):], None) if u.path in GET_APIS else None
                if fn is None:
                    return self._json(404, {'error': 'not found'})
                return self._json(200, fn(q))
            except core.WorldError as e:
                return self._json(400, {'error': str(e)})
            except (KeyError, ValueError) as e:
                return self._json(400, {'error': 'bad request: %s' % e})

        def do_POST(self):
            if not self._host_ok() or self.headers.get('X-WorldMap') != '1':
                return self._json(403, {'error': 'forbidden'})
            fn = getattr(app, 'api_' + self.path[len('/api/'):], None) if self.path.startswith('/api/') else None
            if fn is None:
                return self._json(404, {'error': 'not found'})
            try:
                body = json.loads(self.rfile.read(int(self.headers.get('Content-Length') or 0)) or b'{}')
                return self._json(200, fn(body))
            except core.WorldError as e:
                return self._json(400, {'error': str(e)})
            except (KeyError, ValueError, TypeError) as e:
                return self._json(400, {'error': 'bad request: %s' % e})
            except Exception as e:                  # noqa: never leak a traceback with a header or URL into the page; the type is enough
                sys.stderr.write('internal error: %s\n' % type(e).__name__)
                return self._json(500, {'error': 'internal error: %s' % type(e).__name__})

    return Handler


def main():
    ap = argparse.ArgumentParser(description=__doc__.split('\n')[0])
    ap.add_argument('command', nargs='?', default='serve', choices=['serve', 'import'])
    ap.add_argument('--port', type=int, default=8765)
    ap.add_argument('--worlds', default=str(core.WORLDS_DIR), help='folder that holds the worlds (default: tools/world-map/worlds)')
    ap.add_argument('--fake', action='store_true', help='procedural generator: no network, no cost')
    ap.add_argument('--world')
    ap.add_argument('--cell', help='X,Y of the top-left cell')
    ap.add_argument('--span', default='1x1', help='CxR cells the image is split into')
    ap.add_argument('--image')
    a = ap.parse_args()
    if a.command == 'import':
        w = core.World(Path(a.worlds) / core.check_id(a.world))
        x, y = (int(v) for v in a.cell.split(','))
        c, r = (int(v) for v in a.span.split('x'))
        print('imported', core.import_image(w, a.image, x, y, c, r))
        return
    app = App(a.worlds, a.fake)
    srv = ThreadingHTTPServer(('127.0.0.1', a.port), make_handler(app))
    print('world-map on http://127.0.0.1:%d/  (%s)' % (a.port, 'FAKE generator, no cost' if a.fake else 'OpenAI generator, spending is capped per world'))
    try:
        srv.serve_forever()
    except KeyboardInterrupt:
        pass


if __name__ == '__main__':
    main()
