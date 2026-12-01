#!/usr/bin/env python3
"""Run before every commit: writes the build number (commits so far + 1) and the date into index.html."""
import re, subprocess, datetime
n = int(subprocess.check_output(['git', 'rev-list', '--count', 'HEAD']).decode()) + 1
t = datetime.datetime.now(datetime.timezone(datetime.timedelta(hours=1))).strftime('%d.%m. %H:%M')
s = open('index.html').read()
s = re.sub(r"const BUILD = '[^']*';", f"const BUILD = 'build {n} · {t}';", s, 1)
open('index.html', 'w').write(s); print('build', n, t)
