"""Serves the ride locally, like `python3 -m http.server`, plus a small pass-through for the few open-data
services a web page can't read directly (hessenschau.de's news feed, BBC News, a busy Overpass server).

    python3 serve.py            then open http://localhost:8791/
    python3 serve.py 9000       on another port

Only the hosts listed in ALLOWED can be reached through /proxy?url=..., and only over https.
"""
import base64, hashlib, hmac, json, os, re, subprocess, sys, threading, time, urllib.parse, urllib.request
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


# Across devices: who you are comes from Strava (the server asks Strava with your token, then sets a signed cookie);
# your settings, the list of your rides and your planned routes are kept in a Postgres database at Neon, reached over its
# HTTP SQL endpoint. Its address comes from the environment (on Render: DATABASE_URL), never from the code.
DB = os.environ.get('DATABASE_URL', '')
SIGN = hashlib.sha256(((os.environ.get('SESSION_SECRET') or STRAVA_SECRET or 'local') + ':golden-hour-ride').encode()).digest()
_schema = False


def sql(query, params=()):
    global _schema
    if not DB: raise RuntimeError('no database')
    host = urllib.parse.urlsplit(DB).hostname
    if not _schema:
        _schema = True
        for q in ('create table if not exists users (id bigint primary key, name text, created timestamptz default now(), seen timestamptz default now())',
                  'create table if not exists settings (uid bigint primary key, data jsonb not null, at bigint not null)',
                  'create table if not exists rides (uid bigint not null, id text not null, data jsonb not null, at bigint not null, primary key (uid, id))',
                  'create table if not exists traces (uid bigint not null, id text not null, data jsonb not null, primary key (uid, id))',      # every second of a ride, read one at a time
                  'alter table users add column if not exists strava jsonb',
                  'create table if not exists routes (uid bigint not null, id text not null, meta jsonb not null, track jsonb, at bigint not null, gone boolean default false, primary key (uid, id))',
                  # friends: one row a pair (a < b); status 'ask' (asker asked, the other has not said yes yet) or 'ok'
                  'create table if not exists friends (a bigint not null, b bigint not null, status text not null, asker bigint, at bigint not null, primary key (a, b))',
                  'create table if not exists met (a bigint not null, b bigint not null, at bigint not null, primary key (a, b))',     # rode in a group together
                  'create table if not exists brain2 (uid bigint not null, what text not null, sig text not null, at bigint not null, primary key (uid, what))'):     # what brain2 has taken last
            sql(q)
    body = json.dumps({'query': query, 'params': [p if p is None or isinstance(p, (int, float, str, bool)) else json.dumps(p) for p in params]}).encode()
    err = None
    for url in ([os.environ['NEON_SQL_URL']] if os.environ.get('NEON_SQL_URL') else (f'https://{host}/sql', 'https://' + host.replace(host.split('.')[0], 'api', 1) + '/sql')):   # (NEON_SQL_URL: a local stand-in for tests)
        req = urllib.request.Request(url, body, {'Content-Type': 'application/json', 'Neon-Connection-String': DB})
        try:
            with urllib.request.urlopen(req, timeout=20) as r: return json.loads(r.read()).get('rows', [])
        except urllib.error.HTTPError as e:
            err = RuntimeError(f'database {e.code}: {e.read()[:300].decode("utf-8", "replace")}')
            if e.code not in (404, 405): break
    raise err


def J(v):                      # the HTTP endpoint gives json columns back as text
    if isinstance(v, str):
        try: return json.loads(v)
        except ValueError: return v
    return v


def _sign(uid, msg): return f'{uid}.' + base64.urlsafe_b64encode(hmac.new(SIGN, msg.encode(), 'sha256').digest()[:18]).decode()
def signed(uid): return _sign(uid, f'session2:{uid}')        # the sign-in cookie: never shown anywhere else
def friend_token(uid): return _sign(uid, str(uid))           # what a friend link carries: says whose link it is, opens nothing


# Felix' brain2 gets his FTP values with the day each holds from (js/ftplog.js), the whole list, whenever it has changed and once
# at the start, and how each ride felt; it gives back a line on his form for the start screen (all his sport is in there). Address, key and whose values these are (his Strava athlete number, /api/me shows it; everybody else's stay
# here) come from the environment, never from the code: without all three nothing is sent. What brain2 has taken last is kept in the
# database, so what it could not take yet (asleep, not reachable) goes again when the app is opened later.
B2_URL, B2_KEY, B2_UID = os.environ.get('BRAIN2_URL', '').strip().rstrip('/'), os.environ.get('BRAIN2_KEY', '').strip(), os.environ.get('BRAIN2_UID', '').strip()
B2_WAIT = float(os.environ.get('BRAIN2_WAIT') or 20)        # s: after a change, so tapping through values goes as one
B2_REST = float(os.environ.get('BRAIN2_REST') or 600)       # s: at most one try in that time while brain2 does not answer
_b2 = {'timer': None, 'failed': 0.0, 'form': None}
_b2lock, _b2send, _b2form = threading.Lock(), threading.Lock(), threading.Lock()


class _Stay(urllib.request.HTTPRedirectHandler):            # the key goes to the address given, nowhere else
    def redirect_request(self, *a): return None


def ftp_values(data):
    # the list out of the saved settings, as brain2 wants it; a value without a day (it was there before the list) holds from the start
    try: l = json.loads((data or {}).get('golden-hour-ride-ftplog') or '[]')
    except (ValueError, TypeError, AttributeError): return []
    out = {}
    for e in l if isinstance(l, list) else []:
        if not isinstance(e, dict): continue
        w, d = e.get('ftp'), e.get('from')
        if d == '': d = '2000-01-01'
        if isinstance(w, (int, float)) and 80 <= w <= 500 and isinstance(d, str) and re.fullmatch(r'\d{4}-\d\d-\d\d', d): out[d] = round(w)
    return [{'ftp': out[d], 'valid_from': d} for d in sorted(out)]


def b2_call(path, obj=None):
    req = urllib.request.Request(B2_URL + path, json.dumps(obj).encode() if obj is not None else None,
                                 {'Content-Type': 'application/json', 'Authorization': 'Bearer ' + B2_KEY, 'User-Agent': 'golden-hour-ride'})
    with urllib.request.build_opener(_Stay).open(req, timeout=70) as r: return r.read(20000)      # (asleep on Render: up to a minute to wake)


def b2_taken(uid, what, sig):
    sql('insert into brain2 (uid, what, sig, at) values ($1, $2, $3, $4) on conflict (uid, what) do update set sig = excluded.sig, at = excluded.at', (uid, what, sig, int(time.time() * 1000)))


def b2_iso(ms): return time.strftime('%Y-%m-%dT%H:%M:%SZ', time.gmtime(int(ms) / 1000))


def brain2_ftp(uid):
    st = sql('select data, at from settings where uid = $1', (uid,)); vals = ftp_values(J(st[0]['data'])) if st else []
    if not vals: return
    sig = hashlib.sha256(json.dumps([B2_URL, vals]).encode()).hexdigest()[:32]
    had = sql('select sig from brain2 where uid = $1 and what = $2', (uid, 'ftp'))
    if had and had[0]['sig'] == sig: return
    b2_call('/api/ftp', {'updated_at': b2_iso(st[0]['at']), 'values': vals})
    b2_taken(uid, 'ftp', sig); _b2['form'] = None
    print('brain2: took the FTP list,', len(vals), 'values', flush=True)


def brain2_feel(uid):
    # how each ride felt (js/feel.js), also an answer changed or taken back; the ride's id is when it began
    n = 0
    for x in sql("select r.id, r.data->'feel' as feel, r.data->>'feelAt' as at, r.data->>'sva' as sva, b.sig from rides r left join brain2 b on b.uid = r.uid and b.what = 'feel:' || r.id "
                 "where r.uid = $1 and r.data->>'feelAt' is not null order by r.id desc limit 300", (uid,)):
        try: feel, at = J(x['feel']), int(float(x['at']))
        except (ValueError, TypeError): continue
        sig = hashlib.sha256(json.dumps([B2_URL, feel, at]).encode()).hexdigest()[:32]
        if x['sig'] == sig or at <= 0 or feel not in (None, 1, 2, 3, 4, 5) or not re.match(r'\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d', x['id']): continue
        o = {'ride_id': x['id'], 'start': x['id'][:19] + 'Z', 'feel': feel, 'feel_at': b2_iso(at)}
        if str(x['sva'] or '').isdigit() and int(x['sva']): o['strava_activity_id'] = int(x['sva'])
        try: b2_call('/api/feel', o)
        except urllib.error.HTTPError as e:
            if e.code not in (400, 409, 422): raise
            print('brain2: did not want one answer,', e.code, flush=True); continue        # (this one only; the others still go)
        b2_taken(uid, 'feel:' + x['id'], sig); n += 1
        if n >= 30: break
    if n: _b2['form'] = None; print('brain2: took', n, 'answers', flush=True)


def brain2_send():
    with _b2send:
        if time.time() - _b2['failed'] < B2_REST: return
        for what, f in (('FTP list', brain2_ftp), ('answers', brain2_feel)):
            try: f(int(B2_UID))
            except Exception as e: _b2['failed'] = time.time(); print('brain2:', what, 'not taken yet,', getattr(e, 'code', None) or type(e).__name__, flush=True)


def brain2_on(uid): return bool(B2_KEY and B2_UID == str(uid) and re.match(r'https://|http://localhost[:/]', B2_URL))


def brain2_soon(uid):
    if not brain2_on(uid): return
    with _b2lock:
        if _b2['timer']: _b2['timer'].cancel()
        _b2['timer'] = t = threading.Timer(B2_WAIT, brain2_send); t.daemon = True; t.start()


def brain2_form():
    # the day's word on training from brain2, for the start screen: only these fields, kept for ten minutes (a failure for one)
    with _b2form:
        f = _b2['form']
        if f and time.time() < f[0]: return f[1]
        out = None
        try:
            j = json.loads(b2_call('/api/form'))
            if isinstance(j, dict) and isinstance(j.get('text_en'), str) and j['text_en'].strip() and re.fullmatch(r'\d{4}-\d\d-\d\d', str(j.get('date'))):
                num = lambda k: round(j[k]) if isinstance(j.get(k), (int, float)) and not isinstance(j[k], bool) and abs(j[k]) < 1e4 else None
                out = {'date': j['date'], 'text': j['text_en'].strip()[:80], 'advice': j.get('advice') if j.get('advice') in ('hard', 'easy', 'rest') else 'unknown',
                       'low': j.get('confidence') == 'low', 'fitness': num('fitness'), 'fatigue': num('fatigue'), 'freshness': num('freshness')}
            else: print('brain2: form without text or date', flush=True)
        except Exception as e: print('brain2: no form,', getattr(e, 'code', None) or type(e).__name__, flush=True)
        _b2['form'] = (time.time() + (600 if out else 60), out)
        return out


def safe_back(back):
    # where to go after the Strava sign-in: a page of this site only ('//host' would leave it, and the address ends up
    # inside a script on the callback page)
    return back if back.startswith('/') and not back.startswith('//') and '\\' not in back and all(31 < ord(c) < 127 for c in back) else '/'


def curl(args, data=None):
    r = subprocess.run(['curl', '-sS', '-m', '60', '-w', '\n%{http_code}'] + args, input=data, capture_output=True)
    body, _, code = r.stdout.rpartition(b'\n')
    return int(code or 502), body


# Riding together: a group is a short code, the route of whoever opened it, and where each rider is. Nobody needs an
# account. Kept in memory only: after a restart (a deploy, Render waking up) the riders' browsers bring their group back
# by themselves with their next beat (they know the route, the start and the code). Each browser beats about once a second.
GROUPS, GLOCK = {}, threading.Lock()
TAGS, PROXIES = {}, threading.BoundedSemaphore(16)          # what is in each file served / pass-through requests at a time
GCHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ'
GSTALE, GDROP, GHOST = 6, 90, 45                     # s: shown as gone quiet / taken off the list / the host's role passes on


def gstr(v, n): return str(v if v is not None else '')[:n]


def gnum(v, lo, hi):
    try: v = float(v)
    except (TypeError, ValueError): return None
    return None if v != v else max(lo, min(hi, v))


def groute(r):               # the route as given by the host: what is shown, and the track to build it from
    if not isinstance(r, dict) or not r.get('id'): return None
    out = {'id': gstr(r['id'], 80), 'name': gstr(r.get('name'), 80), 'km': gnum(r.get('km'), 0, 5000), 'climb': gnum(r.get('climb'), 0, 100000),
           'builtin': bool(r.get('builtin')), 'meta': r.get('meta') if isinstance(r.get('meta'), dict) else None}
    if isinstance(r.get('track'), list): out['track'] = r['track'][:20000]
    return out


def gview(g, now):
    r = g['route'] or {}
    return {'code': g['code'], 'host': g['host'], 'mode': g['mode'], 'startU': g['startU'], 'started': g['started'], 'go': g['go'], 'now': int(now * 1000),
            'route': {k: v for k, v in r.items() if k != 'track'}, 'hasTrack': bool(r.get('track')),
            'members': [{'id': i, 'name': m['name'], 'phase': m['phase'], 'pct': m['pct'], 'ready': m['ready'], 'st': m['st'], 'age': round(now - m['seen'], 1)}
                        for i, m in sorted(g['members'].items(), key=lambda kv: kv[1]['joined'])]}


def group_beat(code, j, uid=None):
    now = time.time(); rid = gstr(j.get('id'), 40)
    if not rid: return 400, {'error': 'no rider id'}
    with GLOCK:
        g = GROUPS.get(code)
        if g is None:
            rs = j.get('restore')
            if not isinstance(rs, dict) or not groute(rs.get('route')): return 404, {'gone': True}
            g = GROUPS[code] = {'code': code, 'host': gstr(rs.get('host') or rid, 40), 'route': groute(rs['route']), 'startU': gnum(rs.get('startU'), 0, 1) or 0,
                                'mode': 'free' if rs.get('mode') == 'free' else 'together', 'started': rs.get('started') and int(gnum(rs['started'], 0, 1e14)),
                                'go': rs.get('go') and int(gnum(rs['go'], 0, 1e14)), 'members': {}, 'at': now, 'born': now}
        elif j.get('restore') and isinstance(j['restore'], dict) and not (g['route'] or {}).get('track') and isinstance(j['restore'].get('route', {}).get('track'), list):
            g['route']['track'] = j['restore']['route']['track'][:20000]          # (a rider who has the track hands it back after a restart)
        ms = g['members']
        if j.get('leave'):
            ms.pop(rid, None)
            if g['host'] == rid and ms: g['host'] = min(ms.items(), key=lambda kv: kv[1]['joined'])[0]
            if not ms: GROUPS.pop(code, None)
            return 200, {'left': True}
        if rid not in ms and len([m for m in ms.values() if now - m['seen'] < GDROP]) >= 8: return 409, {'error': 'This group is full (8 riders).'}
        new = rid not in ms
        m = ms.setdefault(rid, {'joined': now, 'name': '', 'phase': 'lobby', 'pct': 0, 'ready': False, 'st': None, 'uid': None})
        if uid and m.get('uid') != uid:                  # signed in: who it is (friends see the group; those who rode together are suggested)
            m['uid'] = uid
            for x in ms.values():
                if x is not m and x.get('uid') and x['uid'] != uid: MET.append((min(uid, x['uid']), max(uid, x['uid'])))
        st = j.get('st') if isinstance(j.get('st'), dict) else None
        m.update(seen=now, name=gstr(j.get('name'), 24) or 'Rider', phase='ride' if j.get('phase') == 'ride' else 'lobby', pct=int(gnum(j.get('pct'), 0, 100) or 0), ready=bool(j.get('ready')),
                 st={'p': gnum(st.get('p'), -1e5, 1e5), 'v': gnum(st.get('v'), 0, 40), 'w': gnum(st.get('w'), 0, 3000), 'hr': gnum(st.get('hr'), 0, 250), 'cad': gnum(st.get('cad'), 0, 250), 'lo': 1 if st.get('lo') else 0, 't': gnum(st.get('t'), 0, 1e14)} if st else m['st'])     # t: when p was so (the group's clock, ms)
        for i in [i for i, x in ms.items() if now - x['seen'] > GDROP]: del ms[i]
        h = ms.get(g['host'])            # the host gone quiet for long (or never back after a restart): the longest here takes over
        if (h is None and now - g['born'] > 15) or (h is not None and now - h['seen'] > GHOST):
            fresh = sorted((x['joined'], i) for i, x in ms.items() if now - x['seen'] < GSTALE)
            if fresh: g['host'] = fresh[0][1]
        if rid == g['host']:
            if j.get('mode') in ('free', 'together'): g['mode'] = j['mode']
            if groute(j.get('route')) and not g['started']: g['route'] = groute(j['route']); g['startU'] = gnum(j.get('startU'), 0, 1) or 0
            if j.get('start') and not g['started']: g['started'] = int(now * 1000)
        # everyone set off at once: when all who are here have the ride on screen, or a minute after Start at the latest
        if g['started'] and not g['go']:
            here = [x for x in ms.values() if now - x['seen'] < 30]          # (quiet for a while is normal: the ride is loading)
            if (here and all(x['phase'] == 'ride' for x in here)) or now * 1000 - g['started'] > 60000: g['go'] = int(now * 1000) + 5000
        g['at'] = now
        return 200, gview(g, now)


def group_new(j, uid=None):
    r = groute(j.get('route'))
    if not r: return 400, {'error': 'no route'}
    now = time.time()
    with GLOCK:
        for c in [c for c, g in GROUPS.items() if now - g['at'] > 6 * 3600]: del GROUPS[c]          # groups nobody has beaten for 6 h
        if len(GROUPS) > 500: return 503, {'error': 'too many groups on this server just now'}
        while True:
            code = ''.join(GCHARS[b % len(GCHARS)] for b in os.urandom(5))
            if code not in GROUPS: break
        GROUPS[code] = {'code': code, 'host': gstr(j.get('id'), 40), 'route': r, 'startU': gnum(j.get('startU'), 0, 1) or 0,
                        'mode': 'free' if j.get('mode') == 'free' else 'together', 'started': None, 'go': None, 'members': {}, 'at': now, 'born': now}
        if j.get('live'): GROUPS[code]['started'] = GROUPS[code]['go'] = int(now * 1000)       # opened in the middle of a ride: already riding
    return group_beat(code, j, uid)


# Friends (signed in with Strava): kept in the database. Who is about just now, invitations to a group and who rode
# together are kept in memory (an invitation is for now; after a restart it is simply gone).
MET, SEEN, INVITES = [], {}, {}            # MET: pairs to write; SEEN: uid -> last time the app asked; INVITES: uid -> [invite]


def met_flush():
    with GLOCK: pairs, MET[:] = list(set(MET)), []
    for a, b in pairs:
        try: sql('insert into met (a, b, at) values ($1, $2, $3) on conflict (a, b) do update set at = excluded.at', (a, b, int(time.time() * 1000)))
        except Exception as e: print('database:', e)


def token_uid(t):              # a friend link's token: the athlete id, signed by this server
    t = str(t or '')
    if t.count('.') != 1 or not t.split('.')[0].isdigit(): return None
    u = int(t.split('.')[0])
    return u if hmac.compare_digest(t.encode(), friend_token(u).encode()) else None


def friends_view(uid):
    now = time.time(); SEEN[uid] = now
    rows = sql('select f.status, f.asker, u.id, u.name from friends f join users u on u.id = (case when f.a = $1 then f.b else f.a end) where f.a = $1 or f.b = $1', (uid,))
    sug = sql('select u.id, u.name from met m join users u on u.id = (case when m.a = $1 then m.b else m.a end) where (m.a = $1 or m.b = $1) '
              'and not exists (select 1 from friends f where f.a = m.a and f.b = m.b) order by m.at desc limit 6', (uid,))
    me = sql('select name from users where id = $1', (uid,))
    ok = {int(r['id']): r['name'] or 'Rider' for r in rows if r['status'] == 'ok'}
    groups, riding = [], {}
    with GLOCK:
        for g in GROUPS.values():
            here = [m for m in g['members'].values() if now - m['seen'] < 20]
            who = [m['name'] for m in here if m.get('uid') in ok]
            for m in here:
                if m.get('uid') in ok: riding[m['uid']] = g['code']
            if who: groups.append({'code': g['code'], 'route': (g['route'] or {}).get('name'), 'routeId': (g['route'] or {}).get('id'), 'started': bool(g['started']),
                                   'riders': len(here), 'friends': who, 'mine': any(m.get('uid') == uid for m in here)})
        inv = [i for i in INVITES.get(uid, []) if now - i['at'] < 15 * 60 and i['code'] in GROUPS]
        INVITES[uid] = inv
    return {'me': {'id': uid, 'name': me[0]['name'] if me else ''}, 'link': friend_token(uid),
            'friends': sorted([{'id': i, 'name': n, 'online': now - SEEN.get(i, 0) < 45 or i in riding, 'group': riding.get(i)} for i, n in ok.items()], key=lambda f: (not f['online'], f['name'].lower())),
            'asks': [{'id': int(r['id']), 'name': r['name'] or 'Rider'} for r in rows if r['status'] == 'ask' and int(r['asker'] or 0) != uid],
            'sent': [int(r['id']) for r in rows if r['status'] == 'ask' and int(r['asker'] or 0) == uid],
            'suggest': [{'id': int(r['id']), 'name': r['name'] or 'Rider'} for r in sug],
            'groups': groups, 'invites': [{k: i[k] for k in ('from', 'name', 'code', 'route', 'routeId')} for i in inv]}


def friends_op(uid, j):
    op, other = j.get('op'), j.get('id')
    if op == 'link':
        other = token_uid(j.get('token'))
        if not other: return 400, {'error': 'That friend link is not right (copied in full?).'}
    if op == 'dismiss': other = -1
    try: other = int(other)
    except (TypeError, ValueError): return 400, {'error': 'who?'}
    if other == uid: return 400, {'error': 'That is your own link.'}
    a, b, now = min(uid, other), max(uid, other), int(time.time() * 1000)
    have = sql('select status, asker from friends where a = $1 and b = $2', (a, b))
    if op == 'link':                  # a friend link opened: friends at once (whoever sent the link wanted it)
        if not sql('select 1 as x from users where id = $1', (other,)): return 404, {'error': 'Nobody with that link here.'}
        sql("insert into friends (a, b, status, asker, at) values ($1, $2, 'ok', $3, $4) on conflict (a, b) do update set status = 'ok', at = excluded.at", (a, b, uid, now))
    elif op == 'add':                 # asked (someone you rode with); if they had asked you already, friends at once
        if have and (have[0]['status'] == 'ok' or int(have[0]['asker'] or 0) == other):
            sql("update friends set status = 'ok', at = $3 where a = $1 and b = $2", (a, b, now))
        elif not have:
            if not sql('select 1 as x from met where a = $1 and b = $2', (a, b)): return 403, {'error': 'Only someone you rode with, or with their friend link.'}
            sql("insert into friends (a, b, status, asker, at) values ($1, $2, 'ask', $3, $4)", (a, b, uid, now))
    elif op == 'accept':
        sql("update friends set status = 'ok', at = $3 where a = $1 and b = $2 and asker = $4", (a, b, now, other))
    elif op in ('remove', 'decline'):
        sql('delete from friends where a = $1 and b = $2', (a, b))
        if op == 'decline': sql('delete from met where a = $1 and b = $2', (a, b))       # (and not suggested again)
    elif op == 'dismiss':
        code = str(j.get('code') or '').upper()
        with GLOCK: INVITES[uid] = [i for i in INVITES.get(uid, []) if i['code'] != code]
    elif op == 'invite':
        if not (have and have[0]['status'] == 'ok'): return 403, {'error': 'Only friends can be invited.'}
        code = str(j.get('code') or '').upper()
        me = sql('select name from users where id = $1', (uid,))
        with GLOCK:
            g = GROUPS.get(code)
            if not g or not any(m.get('uid') == uid for m in g['members'].values()): return 404, {'error': 'You are not in that group.'}
            lst = [i for i in INVITES.get(other, []) if not (i['from'] == uid and i['code'] == code)]
            lst.append({'from': uid, 'name': (me[0]['name'] if me else '') or 'A friend', 'code': code, 'route': (g['route'] or {}).get('name'), 'routeId': (g['route'] or {}).get('id'), 'at': time.time()})
            INVITES[other] = lst[-10:]
    else: return 400, {'error': 'what?'}
    return 200, {'ok': True}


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
        if self.headers.get('Sec-Fetch-Site', 'same-origin') not in ('same-origin', 'none'): return self._send(403, b'not for other sites', 'text/plain')
        if not PROXIES.acquire(timeout=30): return self._send(503, b'busy', 'text/plain')         # (small server: so many at a time, the rest wait)
        try: self._fetch(url, body)
        finally: PROXIES.release()

    def _fetch(self, url, body):
        # curl rather than urllib: the Python that ships with macOS can't talk TLS to some of these servers
        cmd = ['curl', '-sS', '-L', '--max-redirs', '3', '--proto', '=https', '--compressed', '-m', '180', '--max-filesize', '60000000', '-A', 'golden-hour-ride (local)', '-w', '\n%{http_code} %{content_type}']
        if body is not None: cmd += ['--data-binary', '@-', '-H', 'Content-Type: ' + self.headers.get('Content-Type', 'application/octet-stream')]
        r = subprocess.run(cmd + [url], input=body, capture_output=True)
        if r.returncode: return self._send(502, r.stderr or b'fetch failed', 'text/plain')
        data, _, tail = r.stdout.rpartition(b'\n')
        code, _, ctype = tail.decode().partition(' ')
        self._send(int(code or 502), data, ctype or 'application/octet-stream')

    def log_message(self, fmt, *a):                         # the beats of a group ride (one a second per rider) are not logged
        if not self.path.startswith('/api/group/'): super().log_message(fmt, *a)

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
                'name': ' '.join(x for x in (a.get('firstname'), a.get('lastname')) if x), 'athlete': a.get('id')}

    # ---- signed in: the cookie carries the Strava athlete id, signed by the server ----
    def _uid(self):
        for part in (self.headers.get('Cookie') or '').split(';'):
            k, _, v = part.strip().partition('=')
            if k == 'ghr' and v.count('.') == 1 and v.split('.')[0].isdigit() and hmac.compare_digest(v.encode(), signed(int(v.split('.')[0])).encode()): return int(v.split('.')[0])
        return None

    def _cookie(self, uid):
        secure = '; Secure' if self._base().startswith('https') else ''
        return f'ghr={signed(uid) if uid else ""}; Path=/; Max-Age={31536000 if uid else 0}; HttpOnly; SameSite=Lax{secure}'

    def _keep_strava(self, uid, tok):
        # the Strava sign-in kept with you (only the refresh token and name), so it comes back on any of your devices
        if DB and uid and tok and tok.get('refresh'):
            try: sql('update users set strava = $2::jsonb where id = $1', (uid, {'refresh': tok['refresh'], 'name': tok.get('name', '')}))
            except Exception as e: print('database:', e)

    def _met(self, uid, name):
        if DB:
            try: sql('insert into users (id, name) values ($1, $2) on conflict (id) do update set name = coalesce(nullif($2, \'\'), users.name), seen = now()', (uid, name or ''))
            except Exception as e: print('database:', e)

    def _api(self, method, path, body):
        if path.startswith('/api/group/'):                   # riding together (no account needed): see group_beat
            code = path[11:].split('/')[0].upper()
            if len(body) > 1_500_000: return self._json(413, {'error': 'too big'})
            try: j = json.loads(body or b'{}')
            except ValueError: return self._json(400, {'error': 'not json'})
            if not isinstance(j, dict): return self._json(400, {'error': 'not json'})
            uid = self._uid()
            if code == 'NEW' and method == 'POST': out = group_new(j, uid)
            elif method == 'POST' and len(code) == 5 and all(c in GCHARS for c in code) and not path.endswith('/route'): out = group_beat(code, j, uid)
            else: out = None
            if MET and DB: threading.Thread(target=met_flush, daemon=True).start()
            if out: return self._json(*out)
            if not (len(code) == 5 and all(c in GCHARS for c in code)): return self._json(404, {'gone': True})
            if path.endswith('/route'):
                with GLOCK: g = GROUPS.get(code); r = g and g['route']
                return self._json(200, r) if r and r.get('track') or r and r.get('builtin') else self._json(404, {'error': 'route not here'})
            return self._json(405, {'error': 'POST'})
        if path == '/api/login' and method == 'POST':           # an access token from this browser's Strava sign-in: ask Strava whose it is
            try: tok = json.loads(body).get('access', '')
            except ValueError: tok = ''
            code, out = curl(['-H', 'Authorization: Bearer ' + tok, 'https://www.strava.com/api/v3/athlete'])
            try: a = json.loads(out)
            except ValueError: a = {}
            if code != 200 or not a.get('id'): return self._json(401, {'error': 'Strava did not know that token'})
            name = ' '.join(x for x in (a.get('firstname'), a.get('lastname')) if x)
            self._met(a['id'], name)
            try: rt = json.loads(body).get('refresh')
            except ValueError: rt = None
            if rt: self._keep_strava(a['id'], {'refresh': rt, 'name': name})
            data = json.dumps({'id': a['id'], 'name': name, 'db': bool(DB)}).encode()
            self.send_response(200); self.send_header('Set-Cookie', self._cookie(a['id'])); self.send_header('Content-Type', 'application/json')
            self.send_header('Content-Length', str(len(data))); self.end_headers(); self.wfile.write(data); return
        if path == '/api/logout':
            self.send_response(204); self.send_header('Set-Cookie', self._cookie(None)); self.end_headers(); return
        if path == '/api/health':                               # is the database reachable (and its tables there)? says nothing else
            if not DB: return self._json(200, {'db': False})
            try: sql('select 1 as one'); return self._json(200, {'db': True})
            except Exception as e: return self._json(200, {'db': False, 'error': str(e)[:160].replace(DB, '…')})
        if path == '/api/friendname':                        # whose friend link this is (shown before you are signed in)
            t = urllib.parse.parse_qs(urllib.parse.urlsplit(self.path).query).get('t', [''])[0]; u = token_uid(t)
            if not u or not DB: return self._json(404, {'error': 'not known'})
            try: r = sql('select name from users where id = $1', (u,))
            except Exception: r = []
            return self._json(200, {'name': r[0]['name'] or 'A rider'}) if r else self._json(404, {'error': 'not known'})
        uid = self._uid()
        if not uid: return self._json(401, {'error': 'not signed in'})
        if path == '/api/me': return self._json(200, {'id': uid, 'db': bool(DB)})
        if not DB: return self._json(503, {'error': 'no database on this server'})
        try:
            if path == '/api/friends':
                if method == 'GET': return self._json(200, friends_view(uid))
                try: j = json.loads(body or b'{}')
                except ValueError: j = {}
                return self._json(*friends_op(uid, j if isinstance(j, dict) else {}))
            if path == '/api/form': return self._json(200, {'form': brain2_form()}) if brain2_on(uid) else self._json(404, {'error': 'not set up'})
            if path == '/api/sync':                              # everything a device needs to know at the start
                st = sql('select data, at from settings where uid = $1', (uid,))
                rides = sql('select data from rides where uid = $1 order by id desc limit 300', (uid,))
                routes = sql('select id, meta, at, gone from routes where uid = $1', (uid,))
                name = sql('select name, strava from users where id = $1', (uid,))
                sv = J(name[0]['strava']) if name else None
                brain2_soon(uid)
                return self._json(200, {'id': uid, 'form': brain2_on(uid), 'name': name[0]['name'] if name else '', 'strava': sv if isinstance(sv, dict) else None, 'settings': {'data': J(st[0]['data']), 'at': int(st[0]['at'])} if st else None,
                                        'rides': [J(r['data']) for r in rides], 'routes': [{'id': r['id'], 'meta': J(r['meta']), 'at': int(r['at']), 'gone': r['gone'] in (True, 't', 'true')} for r in routes]})
            if len(body) > 1_500_000: return self._json(413, {'error': 'too big'})
            j = json.loads(body or b'{}')
            if path == '/api/settings' and method == 'POST':
                at = int(j.get('at') or time.time() * 1000)
                sql('insert into settings (uid, data, at) values ($1, $2::jsonb, $3) on conflict (uid) do update set data = excluded.data, at = excluded.at where settings.at <= excluded.at', (uid, j.get('data') or {}, at))
                brain2_soon(uid)
                return self._json(200, {'ok': True})
            if path == '/api/ride' and method == 'POST':
                if not j.get('id'): return self._json(400, {'error': 'no id'})
                if j.get('gone'):
                    sql('delete from rides where uid = $1 and id = $2', (uid, str(j['id'])[:40])); sql('delete from traces where uid = $1 and id = $2', (uid, str(j['id'])[:40]))
                    return self._json(200, {'ok': True})
                # (how it felt, said on another device meanwhile, stays: the newer answer wins)
                sql("insert into rides (uid, id, data, at) values ($1, $2, $3::jsonb, $4) on conflict (uid, id) do update set at = excluded.at, data = case "
                    "when coalesce((rides.data->>'feelAt')::numeric, 0) > coalesce((excluded.data->>'feelAt')::numeric, 0) "
                    "then excluded.data || jsonb_build_object('feel', rides.data->'feel', 'feelAt', rides.data->'feelAt') else excluded.data end", (uid, str(j['id'])[:40], j, int(time.time() * 1000)))
                if j.get('feelAt'): brain2_soon(uid)
                return self._json(200, {'ok': True})
            if path == '/api/trace' and method == 'POST':
                if not j.get('id') or not isinstance(j.get('samples'), dict): return self._json(400, {'error': 'no ride'})
                sql('insert into traces (uid, id, data) values ($1, $2, $3::jsonb) on conflict (uid, id) do update set data = excluded.data', (uid, str(j['id'])[:40], j))
                return self._json(200, {'ok': True})
            if path.startswith('/api/trace/'):
                r = sql('select data from traces where uid = $1 and id = $2', (uid, urllib.parse.unquote(path[11:])[:40]))
                return self._json(200, J(r[0]['data'])) if r else self._json(404, {'error': 'not found'})
            if path == '/api/route' and method == 'POST':
                if not j.get('id'): return self._json(400, {'error': 'no id'})
                sql('insert into routes (uid, id, meta, track, at, gone) values ($1, $2, $3::jsonb, $4::jsonb, $5, $6) on conflict (uid, id) do update set meta = excluded.meta, track = coalesce(excluded.track, routes.track), at = excluded.at, gone = excluded.gone',
                    (uid, str(j['id'])[:60], j.get('meta') or {}, j.get('track'), int(time.time() * 1000), bool(j.get('gone'))))
                return self._json(200, {'ok': True})
            if path.startswith('/api/route/'):
                r = sql('select meta, track from routes where uid = $1 and id = $2', (uid, urllib.parse.unquote(path[11:])))
                return self._json(200, {'meta': J(r[0]['meta']), 'track': J(r[0]['track'])}) if r else self._json(404, {'error': 'not found'})
        except Exception as e:
            print('database:', e); return self._json(502, {'error': 'database: ' + str(e)[:200]})
        return self._json(404, {'error': 'not found'})

    def _strava_get(self, path, q):
        if path == '/strava/status': return self._json(200, {'configured': bool(STRAVA_ID and STRAVA_SECRET)})
        if not (STRAVA_ID and STRAVA_SECRET): return self._json(503, {'error': 'Strava is not set up on this server'})
        if path == '/strava/login':
            back = safe_back((q.get('back') or ['/'])[0])
            url = 'https://www.strava.com/oauth/authorize?' + urllib.parse.urlencode({'client_id': STRAVA_ID, 'response_type': 'code', 'approval_prompt': 'auto',
                  'scope': 'activity:write,activity:read_all,read_all', 'redirect_uri': self._base() + '/strava/callback', 'state': back})
            self.send_response(302); self.send_header('Location', url); self.end_headers(); return
        if path == '/strava/callback':
            back = safe_back((q.get('state') or ['/'])[0])
            tok = self._strava_token({'code': (q.get('code') or [''])[0], 'grant_type': 'authorization_code'}) if 'code' in q and 'activity:write' in (q.get('scope') or [''])[0] else None
            if tok and tok.get('athlete'): self._met(tok['athlete'], tok['name']); self._keep_strava(tok['athlete'], tok)
            page = ('<!doctype html><meta charset="utf-8"><title>Strava</title><script>'
                    + (f"localStorage.setItem('golden-hour-ride-strava', JSON.stringify({json.dumps(tok).replace('<', '\\u003c')}));" if tok else "sessionStorage.setItem('golden-hour-ride-strava-failed', '1');")
                    + f"location.replace({json.dumps(back).replace('<', '\\u003c')});</script>")
            data = page.encode()
            self.send_response(200); self.send_header('Content-Type', 'text/html; charset=utf-8'); self.send_header('Content-Length', str(len(data)))
            if tok and tok.get('athlete'): self.send_header('Set-Cookie', self._cookie(tok['athlete']))
            self.end_headers(); self.wfile.write(data); return
        # reading your own rides and routes, to build one of them here (js/planner.js, "From Strava"): passed on as they
        # are, with your own token; needs the reading scopes (an older sign-in that only allowed uploads gets a 401)
        auth = ['-H', 'Authorization: ' + (self.headers.get('Authorization') or '')]
        page = (q.get('page') or ['1'])[0]
        page = page if page.isdigit() and 0 < int(page) < 100 else '1'
        if path == '/strava/activities':
            code, body = curl(auth + [f'https://www.strava.com/api/v3/athlete/activities?per_page=50&page={page}'])
            return self._send(code, body, 'application/json')
        if path.startswith('/strava/activity/'):
            aid = path.rsplit('/', 1)[1]
            if not aid.isdigit(): return self._json(400, {'error': 'bad id'})
            code, body = curl(auth + [f'https://www.strava.com/api/v3/activities/{aid}/streams?keys=latlng,distance,time&key_by_type=true'])
            return self._send(code, body, 'application/json')
        if path == '/strava/routes':
            code, body = curl(auth + ['https://www.strava.com/api/v3/athlete'])
            try: who = json.loads(body).get('id') if code == 200 else None
            except ValueError: who = None
            if not who: return self._send(code if code != 200 else 502, body, 'application/json')
            code, body = curl(auth + [f'https://www.strava.com/api/v3/athletes/{int(who)}/routes?per_page=50&page={page}'])
            return self._send(code, body, 'application/json')
        if path.startswith('/strava/route/'):
            rid = path.rsplit('/', 1)[1]
            if not rid.isdigit(): return self._json(400, {'error': 'bad id'})
            code, body = curl(auth + ['-L', f'https://www.strava.com/api/v3/routes/{rid}/export_gpx'])
            return self._send(code, body, 'application/gpx+xml' if code == 200 else 'application/json')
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
            if tok and self._uid(): self._keep_strava(self._uid(), {**tok, 'name': tok.get('name') or (json.loads(body or b'{}').get('name') if body else '')})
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
        if self.path.startswith('/api/'): return self._api('GET', urllib.parse.urlsplit(self.path).path, b'')
        if self.path.startswith('/strava/'):
            u = urllib.parse.urlsplit(self.path); return self._strava_get(u.path, urllib.parse.parse_qs(u.query))
        self._shell()
        if not self._same(): super().do_GET()

    def _same(self):
        # files are told apart by what is in them, not by their date: every deploy gives all of them a new date, and the browser
        # would load 16 MB of textures again although nothing in them changed
        self._tag = None
        p = self.translate_path(self.path)
        try: st = os.stat(p)
        except OSError: return False
        if not os.path.isfile(p): return False
        key = (p, st.st_mtime_ns, st.st_size); tag = TAGS.get(key)
        if not tag:
            h = hashlib.sha256()
            with open(p, 'rb') as f:
                for b in iter(lambda: f.read(1 << 20), b''): h.update(b)
            tag = TAGS[key] = h.hexdigest()[:24]
        self._tag = f'"{tag}"'
        if tag not in re.findall(r'"([0-9a-f]+)', self.headers.get('If-None-Match') or ''): return False
        self.send_response(304); self.send_header('ETag', self._tag); self.end_headers()
        return True

    def send_header(self, k, v):
        if k == 'Last-Modified' and getattr(self, '_tag', None): k, v = 'ETag', self._tag      # (one or the other: the date would win in some caches)
        super().send_header(k, v)

    def do_HEAD(self):
        self._shell()
        super().do_HEAD()

    def _shell(self):
        # / is the outer page that holds the Bluetooth devices; the ride itself (index.html) runs inside it
        u = urllib.parse.urlsplit(self.path)
        if u.path == '/': self.path = '/shell.html' + ('?' + u.query if u.query else '')

    def do_POST(self):
        self._tag = None
        try: n = int(self.headers.get('Content-Length') or 0)
        except ValueError: n = -1
        if n < 0 or n > (20_000_000 if self.path.startswith('/strava/') else 1_500_000):        # (not read into memory first)
            self.close_connection = True; return self._send(413 if n > 0 else 400, b'too big', 'text/plain')
        body = self.rfile.read(n)
        if self.path.startswith('/strava/'):
            u = urllib.parse.urlsplit(self.path); return self._strava_post(u.path, urllib.parse.parse_qs(u.query), body)
        if self.path.startswith('/api/'): return self._api('POST', urllib.parse.urlsplit(self.path).path, body)
        if not self.path.startswith('/proxy'): return self._send(405, b'', 'text/plain')
        self._proxy(body)


if __name__ == '__main__':
    print(f'Golden Hour Ride on http://localhost:{PORT}/  (Ctrl+C to stop)')
    # on a host such as Render the platform sets PORT and needs the server reachable from outside; locally it stays on localhost
    HOST = '0.0.0.0' if os.environ.get('PORT') else 'localhost'
    ThreadingHTTPServer((HOST, PORT), Handler).serve_forever()
