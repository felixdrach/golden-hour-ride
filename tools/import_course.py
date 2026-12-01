#!/usr/bin/env python3
"""Turn a route exported from the app (Route > planner > export, a .json file) into a course that ships with the app:
assets/<id>.js + assets/<id>_osm.js, and an entry in assets/courses.js. Usage:
  tools/import_course.py export.json weissach "Weissach - Prevorst" [--default]"""
import json, sys, re
src, cid, name = sys.argv[1:4]; default = '--default' in sys.argv
rec = json.load(open(src))['record']
c, o, info = rec['course'], rec.get('osm') or {}, rec['info']
c['name'] = name
if rec.get('loop') is False: c['loop'] = False
open(f'assets/{cid}.js', 'w').write(f'window.RIDE_COURSES = window.RIDE_COURSES || {{}};\nwindow.RIDE_COURSES.{cid} = ' + json.dumps(c, separators=(',', ':')) + ';\n')
open(f'assets/{cid}_osm.js', 'w').write(f'window.RIDE_COURSES.{cid}.osm = ' + json.dumps(o, separators=(',', ':')) + ';\n')
txt = open('assets/courses.js').read()
m = re.match(r'window\.RIDE_COURSE_LIST = (\[.*?\n\]);', txt, re.S)
lst = [e for e in json.loads(m.group(1)) if e['id'] != cid]
e = {'id': cid, 'name': name, 'short': name.split(' - ')[0], 'km': info.get('km'), 'climb': info.get('climb'), 'start': 0, 'drive': 'right'}
if default: e['default'] = True
lst.insert(0, e)
open('assets/courses.js', 'w').write('window.RIDE_COURSE_LIST = ' + json.dumps(lst, indent=1) + ';\n')
print('ok', cid, len(lst), 'courses')
