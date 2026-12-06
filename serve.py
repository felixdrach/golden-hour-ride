"""Serves the ride locally, like `python3 -m http.server`, plus a small pass-through for the few open-data
services a web page can't read directly (hessenschau.de's news feed, BBC News, a busy Overpass server).

    python3 serve.py            then open http://localhost:8791/
    python3 serve.py 9000       on another port

Only the hosts listed in ALLOWED can be reached through /proxy?url=..., and only over https.
"""
import json, os, subprocess, sys, urllib.parse
from http.server import ThreadingHTTPServer, SimpleHTTPRequestHandler

ROOT = os.path.dirname(os.path.abspath(__file__))
PORT = int(sys.argv[1]) if len(sys.argv) > 1 else 8791
ALLOWED = {'www.hessenschau.de', 'www.tagesschau.de', 'feeds.bbci.co.uk', 'overpass-api.de', 'overpass.private.coffee', 'overpass.kumi.systems', 'maps.mail.ru',
           'api.hoehendaten.de', 'data.geo.admin.ch', 'nominatim.openstreetmap.org', 'routing.openstreetmap.de', 'brouter.de',
           'data.geopf.fr', 'geoservices9.civis.bz.it', 'data.bev.gv.at'}


# Strava: "Connect with Strava" and uploading rides. The app's id and secret come from the environment (on Render:
# Environment, STRAVA_CLIENT_ID and STRAVA_CLIENT_SECRET), never from the code. The rider's tokens stay in his browser;
# the server only swaps them with Strava and passes his uploads on, and keeps nothing.
STRAVA_ID, STRAVA_SECRET = os.environ.get('STRAVA_CLIENT_ID', ''), os.environ.get('STRAVA_CLIENT_SECRET', '')


def curl(args, data=None):
    r = subprocess.run(['curl', '-sS', '-m', '60', '-w', '\n%{http_code}'] + args, input=data, capture_output=True)
    body, _, code = r.stdout.rpartition(b'\n')
    return int(code or 502), body


class Handler(SimpleHTTPRequestHandler):
    def __init__(self, *a, **kw): super().__init__(*a, directory=ROOT, **kw)

    def end_headers(self):
        self.send_header('Cache-Control', 'no-cache')        # always the latest files while working on the ride
        super().end_headers()

    def _proxy(self, body=None):
        q = urllib.parse.parse_qs(urllib.parse.urlsplit(self.path).query)
        if 'ping' in q: return self._send(200, b'ok', 'text/plain')
        url = (q.get('url') or [''])[0]; u = urllib.parse.urlsplit(url)
        if u.scheme != 'https' or u.hostname not in ALLOWED: return self._send(403, b'not allowed', 'text/plain')
        # curl rather than urllib: the Python that ships with macOS can't talk TLS to some of these servers
        cmd = ['curl', '-sS', '-L', '--compressed', '-m', '180', '-A', 'golden-hour-ride (local)', '-w', '\n%{http_code} %{content_type}']
        if body is not None: cmd += ['--data-binary', '@-', '-H', 'Content-Type: ' + self.headers.get('Content-Type', 'application/octet-stream')]
        r = subprocess.run(cmd + [url], input=body, capture_output=True)
        if r.returncode: return self._send(502, r.stderr or b'fetch failed', 'text/plain')
        data, _, tail = r.stdout.rpartition(b'\n')
        code, _, ctype = tail.decode().partition(' ')
        self._send(int(code or 502), data, ctype or 'application/octet-stream')

    def _send(self, code, data, ctype):
        self.send_response(code); self.send_header('Content-Type', ctype); self.send_header('Content-Length', str(len(data)))
        self.end_headers(); self.wfile.write(data)

    def _base(self):
        proto = self.headers.get('X-Forwarded-Proto') or ('https' if os.environ.get('PORT') else 'http')
        return f"{proto}://{self.headers.get('Host')}"

    def _json(self, code, obj): self._send(code, json.dumps(obj).encode(), 'application/json')

    def _strava_token(self, fields):
        code, body = curl(['-X', 'POST', 'https://www.strava.com/oauth/token', '-d', 'client_id=' + STRAVA_ID, '-d', 'client_secret=' + STRAVA_SECRET]
                          + sum((['--data-urlencode', f'{k}={v}'] for k, v in fields.items()), []))
        try: j = json.loads(body)
        except ValueError: j = {}
        if code != 200 or 'access_token' not in j: return None
        a = j.get('athlete') or {}
        return {'access': j['access_token'], 'refresh': j['refresh_token'], 'expires': j['expires_at'],
                'name': ' '.join(x for x in (a.get('firstname'), a.get('lastname')) if x)}

    def _strava_get(self, path, q):
        if path == '/strava/status': return self._json(200, {'configured': bool(STRAVA_ID and STRAVA_SECRET)})
        if not (STRAVA_ID and STRAVA_SECRET): return self._json(503, {'error': 'Strava is not set up on this server'})
        if path == '/strava/login':
            back = (q.get('back') or ['/'])[0]
            if not back.startswith('/'): back = '/'
            url = 'https://www.strava.com/oauth/authorize?' + urllib.parse.urlencode({'client_id': STRAVA_ID, 'response_type': 'code', 'approval_prompt': 'auto',
                  'scope': 'activity:write', 'redirect_uri': self._base() + '/strava/callback', 'state': back})
            self.send_response(302); self.send_header('Location', url); self.end_headers(); return
        if path == '/strava/callback':
            back = (q.get('state') or ['/'])[0]
            if not back.startswith('/'): back = '/'
            tok = self._strava_token({'code': (q.get('code') or [''])[0], 'grant_type': 'authorization_code'}) if 'code' in q and 'activity:write' in (q.get('scope') or [''])[0] else None
            page = ('<!doctype html><meta charset="utf-8"><title>Strava</title><script>'
                    + (f"localStorage.setItem('golden-hour-ride-strava', JSON.stringify({json.dumps(tok).replace('<', '\\u003c')}));" if tok else "sessionStorage.setItem('golden-hour-ride-strava-failed', '1');")
                    + f"location.replace({json.dumps(back)});</script>")
            return self._send(200, page.encode(), 'text/html; charset=utf-8')
        if path.startswith('/strava/upload/'):
            up = path.rsplit('/', 1)[1]
            if not up.isdigit(): return self._json(400, {'error': 'bad id'})
            code, body = curl(['-H', 'Authorization: ' + (self.headers.get('Authorization') or ''), 'https://www.strava.com/api/v3/uploads/' + up])
            return self._send(code, body, 'application/json')
        return self._json(404, {'error': 'not found'})

    def _strava_post(self, path, q, body):
        if not (STRAVA_ID and STRAVA_SECRET): return self._json(503, {'error': 'Strava is not set up on this server'})
        if path == '/strava/refresh':
            try: rt = json.loads(body).get('refresh', '')
            except ValueError: rt = ''
            tok = self._strava_token({'refresh_token': rt, 'grant_type': 'refresh_token'})
            return self._json(200, tok) if tok else self._json(401, {'error': 'refresh failed'})
        if path == '/strava/upload':                         # the ride as a .fit file in the body
            if len(body) > 20_000_000: return self._json(413, {'error': 'too big'})
            import tempfile
            with tempfile.NamedTemporaryFile(suffix='.fit') as f:
                f.write(body); f.flush()
                args = ['-X', 'POST', 'https://www.strava.com/api/v3/uploads', '-H', 'Authorization: ' + (self.headers.get('Authorization') or ''),
                        '-F', 'file=@' + f.name, '-F', 'data_type=fit', '-F', 'trainer=1']
                for k in ('name', 'description', 'external_id'):
                    if q.get(k): args += ['--form-string', f'{k}={q[k][0][:200]}']
                code, out = curl(args)
            return self._send(code, out, 'application/json')
        return self._json(404, {'error': 'not found'})

    def do_GET(self):
        if self.path.startswith('/proxy'): return self._proxy()
        if self.path.startswith('/strava/'):
            u = urllib.parse.urlsplit(self.path); return self._strava_get(u.path, urllib.parse.parse_qs(u.query))
        super().do_GET()

    def do_POST(self):
        body = self.rfile.read(int(self.headers.get('Content-Length') or 0))
        if self.path.startswith('/strava/'):
            u = urllib.parse.urlsplit(self.path); return self._strava_post(u.path, urllib.parse.parse_qs(u.query), body)
        if not self.path.startswith('/proxy'): return self._send(405, b'', 'text/plain')
        self._proxy(body)


if __name__ == '__main__':
    print(f'Golden Hour Ride on http://localhost:{PORT}/  (Ctrl+C to stop)')
    # on a host such as Render the platform sets PORT and needs the server reachable from outside; locally it stays on localhost
    HOST = '0.0.0.0' if os.environ.get('PORT') else 'localhost'
    ThreadingHTTPServer((HOST, PORT), Handler).serve_forever()
