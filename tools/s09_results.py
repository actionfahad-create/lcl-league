# Rebuild results in data/s09.json from league.json scorecards + line-ups, keeping the published teams/aliases.
import json, re, os, sys, datetime
SITE = sys.argv[1]; HERE = os.path.dirname(os.path.abspath(__file__))
d = json.load(open(os.path.join(SITE, 'data/league.json'))); feed = json.load(open(os.path.join(SITE, 'data/s09.json')))
LU = json.load(open(os.path.join(HERE, 's09_lineups.json')))['lineups']
TEAMS = {t['code']: t['name'] for t in feed['teams']}
key = lambda n: re.sub(r'\s+', ' ', (n or '').lower()).strip()
slug = lambda n: re.sub(r'[^a-z0-9]+', '-', key(n)).strip('-')
F = feed['rules']['fantasy']; AL = feed.get('aliases', {})
def fantasy_points(st):
  p = F['play']
  if st.get('bat'):
    r, b, f4, s6, out = st['r'], st['b'], st['f4'], st['s6'], st['out']
    p += r * F['run'] + f4 * F['four'] + s6 * F['six'] + (F['r50'] if r >= 50 else F['r25'] if r >= 25 else 0)
    if out and r == 0: p += F['duck']
    if b >= F['sr_min_balls'] and r * 100 / b < F['sr_below']: p += F['sr_pen']
  if st.get('bowl'):
    w, balls, rc = st['w'], st['balls'], st['rc']
    p += w * F['wicket'] + (F['w3'] if w >= 3 else 0)
    if balls >= F['econ_min_balls']:
      e = rc * 6 / balls
      for lim, pen in F['econ']:
        if e >= lim: p += pen; break
  return p
pid_of = {}
for t in feed['teams']:
  for p in t['players']:
    for k in p['keys']: pid_of[(t['name'], k)] = p['id']
def PID(team, name):
  k = key(name); i = pid_of.get((team, k))
  return i if i else AL.get(k, k)
from collections import Counter
_c = Counter()
for _m in d['matches']:
  for _i in _m['innings']:
    _o = [x for x in _m['teams'] if x != _i['team']]
    for _e in _i.get('batting', []): _c[(_i['team'], _e['name'])] += 1
    for _e in _i.get('bowling', []): _c[(_o[0] if _o else '', _e['name'])] += 1
SCN = {}
for (_t, _n), _k in _c.most_common():
  if (_t, key(_n)) in pid_of: SCN.setdefault((_t, pid_of[(_t, key(_n))]), _n)
S9 = sorted([m for m in d['matches'] if (m.get('tournament') or '').upper() == 'LCL S09'], key=lambda m: m['date'])
fid = lambda date, a, b: 's9-%s-%s-%s' % (date, slug(a), slug(b))
results, unknown = [], set()
for m in S9:
  a, b = m['teams']; day = m['date'][:10]; stats = {}
  def S(team, name, lineup=False):
    pid = PID(team, name)
    if (team, key(name)) not in pid_of and key(name) not in AL: unknown.add((day, team, name))
    return stats.setdefault((team, pid), {'team': team, 'id': pid, 'bat': False, 'bowl': False, 'r': 0, 'b': 0, 'f4': 0, 's6': 0, 'out': False, 'w': 0, 'balls': 0, 'rc': 0})
  for inn in m['innings']:
    t = inn['team']; o = [x for x in m['teams'] if x != t][0]
    for e in inn.get('batting', []):
      if e.get('placeholder'): continue
      s = S(t, e['name']); s['bat'] = True
      s['r'] += e.get('r') or 0; s['b'] += e.get('b') or 0; s['f4'] += e.get('f4') or 0; s['s6'] += e.get('s6') or 0; s['out'] = s['out'] or bool(e.get('out'))
    for e in inn.get('bowling', []):
      s = S(o, e['name']); s['bowl'] = True
      s['w'] += e.get('w') or 0; s['balls'] += e.get('balls') or 0; s['rc'] += e.get('r') or 0
  for L in LU:
    if L['date'] == day and TEAMS[L['team']] in (a, b):
      for nm in L['players']: S(TEAMS[L['team']], nm)
  lu = {}
  for L in LU:
    if L['date'] == day and TEAMS[L['team']] in (a, b):
      for nm in L['players']: lu.setdefault((TEAMS[L['team']], PID(TEAMS[L['team']], nm)), nm)
  m['dnb'] = [{'name': SCN.get((s['team'], s['id']), lu[(s['team'], s['id'])].title()), 'team': s['team']} for s in stats.values() if not s['bat'] and not s['bowl'] and (s['team'], s['id']) in lu]
  m.pop('dnb')  # STUMPS does not count a line-up player who neither batted nor bowled as a match played
  pts = {s['id']: fantasy_points(s) for s in stats.values()}
  bats = [s for s in stats.values() if s['bat']]; bowls = [s for s in stats.values() if s['bowl']]
  mr = max([s['r'] for s in bats] or [0]); mw = max([s['w'] for s in bowls] or [0])
  potm = m.get('potm'); potm_id = (PID(a, potm) if (a, key(potm)) in pid_of else PID(b, potm)) if potm else None
  # link to the scheduled fixture of these two teams: STUMPS may date a late-night match the next morning
  fday = day
  for fx in feed.get('fixtures', []):
    if {fx['a'], fx['b']} == {a, b}:
      fd = fx['start'][:10]
      if fd != day and 0 < (datetime.date.fromisoformat(day) - datetime.date.fromisoformat(fd)).days <= 1 and not any(r['date'][:10] == fd and {r['a'], r['b']} == {a, b} for r in results):
        fday = fd
  results.append({'match': m['id'], 'ids': [fid(fday, a, b), fid(fday, b, a)], 'date': m['date'], 'a': a, 'b': b,
    'winner': (m.get('result') or {}).get('winner'), 'text': m.get('resultText'), 'potm': potm_id,
    'top_bat': [s['id'] for s in bats if s['r'] == mr and mr > 0], 'top_bowl': [s['id'] for s in bowls if s['w'] == mw and mw > 0],
    'points': pts, 'lines': {s['id']: ({'r': s['r'], 'b': s['b']} if s['bat'] else {}) | ({'w': s['w'], 'rc': s['rc'], 'balls': s['balls']} if s['bowl'] else {}) for s in stats.values()}})
feed['results'] = results; feed['updated'] = datetime.datetime.now(datetime.timezone.utc).isoformat(timespec='seconds')
json.dump(feed, open(os.path.join(SITE, 'data/s09.json'), 'w'), separators=(',', ':'))
json.dump(d, open(os.path.join(SITE, 'data/league.json'), 'w'), separators=(',', ':'), ensure_ascii=False)
print('results', len(results)); print('names not in squads:', sorted(unknown))
