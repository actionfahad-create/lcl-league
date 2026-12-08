# Parse STUMPS "Match Report" PDFs (pdftotext -layout) into league.json match objects.
import re, sys, json, subprocess, datetime
MON = {m: i + 1 for i, m in enumerate('Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec'.split())}
def info(t, k):
    m = re.search(r'^[ \t]*' + re.escape(k) + r'[ \t]{2,}([^\n]+?)[ \t]*$', t, re.M); return m.group(1).strip() if m else ''
def kind_of(dis):
    d = dis.lower()
    if d.startswith('not out'): return 'not out'
    if d.startswith('retired'): return 'retired'
    if d.startswith('run out'): return 'run out'
    if d.startswith('st '): return 'stumped'
    if d.startswith('lbw'): return 'lbw'
    if d.startswith('c & b') or d.startswith('c&b'): return 'caught'
    if d.startswith('c '): return 'caught'
    if d.startswith('b '): return 'bowled'
    if 'hit wicket' in d: return 'hit wicket'
    return d
def bowler_of(dis, k):
    m = re.search(r'\bb (.+)$', dis)
    if k in ('bowled', 'caught', 'lbw', 'stumped', 'hit wicket') and m: return m.group(1).strip()
    if dis.lower().startswith('c & b '): return dis[6:].strip()
    return None
def balls_of(o):
    a, _, b = str(o).partition('.'); return int(a) * 6 + (int(b) if b else 0)
def parse(path):
    t = subprocess.run(['pdftotext', '-layout', path, '-'], capture_output=True, text=True).stdout
    dt = info(t, 'Date & Time'); m = re.match(r'(\d+) (\w{3}) (\d{4}) (\d+):(\d+) (AM|PM)', dt)
    h = int(m.group(4)) % 12 + (12 if m.group(6) == 'PM' else 0)
    iso = f"{m.group(3)}-{MON[m.group(2)]:02d}-{int(m.group(1)):02d}T{h:02d}:{m.group(5)}"
    toss = info(t, 'Toss'); tm = re.match(r'(.+?) Opted To (Bat|Bowl)', toss)
    head = t[:t.index('Match Information')]
    res_lines = re.findall(r'\s{20,}(\S.*?)\s*$', head, re.M)
    # result text: lines in right column after "Result" until "Player Of The Match"
    right = []
    for line in head.splitlines():
        parts = re.split(r'\s{5,}', line.strip())
        if len(parts) >= 2: right.append(parts[-1])
        elif line.startswith(' ' * 60) and line.strip(): right.append(line.strip())
    i = right.index('Result'); j = right.index('Player Of The Match')
    resultText = ' '.join(right[i + 1:j]); potm = right[j + 1] if j + 1 < len(right) else ''
    r = re.match(r'(.+?) won by (\d+) (runs?|wickets?)', resultText)
    result = {'margin': int(r.group(2)), 'type': 'runs' if r.group(3).startswith('run') else 'wickets', 'winner': r.group(1)} if r else {'type': 'other', 'text': resultText}
    inns = []
    for n, sec in enumerate(re.split(r'\d(?:st|nd) Innings Scorecard', t)[1:3], 1):
        sec = sec.split('Over Comparison')[0].split("Download 'STUMPS")[0]
        lines = sec.splitlines()
        team = re.match(r'\s*(.+?)\s{3,}R\s+B\s+4s', [l for l in lines if re.search(r'\sR\s+B\s+4s\s+6s\s+SR', l)][0]).group(1).strip()
        bat, bowl, fow = [], [], []
        mode = 'bat'
        for l in lines:
            s = l.strip()
            if not s or re.search(r'\sR\s+B\s+4s\s+6s\s+SR', l): continue
            if s.startswith('Extras'):
                mode = 'tot'; ex = re.match(r'Extras\s*(\(.*?\))?\s+(\d+)\s{3,}Overs\s+([\d.]+)', s); extrasText = ((ex.group(1) or '') + ' ' + ex.group(2)).strip() if ex.group(1) else ex.group(2); ext_n = int(ex.group(2)); overs = ex.group(3); continue
            if s.startswith('Total'):
                tt = re.match(r'Total\s+(\d+)/(\d+)', s); total, wk = int(tt.group(1)), int(tt.group(2)); continue
            if s.startswith('Fall Of Wickets'): mode = 'fow'; continue
            if s.startswith('Bowler'): mode = 'bowl'; continue
            if mode == 'bat':
                mm = re.match(r'(.+?)\s{2,}(.+?)\s{2,}(\d+)\s+(\d+)\s+(\d+)\s+(\d+)\s+[\d.]+$', s)
                if not mm: continue
                nm, dis = mm.group(1).strip(), mm.group(2).strip()
                if nm.lower().startswith('non striker'): continue
                cap = '(C)' in nm; kp = '(WK)' in nm.upper(); nm = re.sub(r'\s*\((C|WK|c|wk)\)', '', nm).strip()
                k = kind_of(dis)
                bat.append({'name': nm, 'captain': cap, 'keeper': kp, 'dis': dis, 'kind': k, 'out': k not in ('not out', 'retired'), 'bowler': bowler_of(dis, k),
                            'r': int(mm.group(3)), 'b': int(mm.group(4)), 'f4': int(mm.group(5)), 's6': int(mm.group(6)), 'placeholder': False})
                if bat[-1]['bowler'] is None: del bat[-1]['bowler']
            elif mode == 'fow':
                for fm in re.finditer(r'(\d+)-(\d+) \(([^,]+), ([\d.]+)\)', s):
                    fow.append({'score': int(fm.group(1)), 'wkt': int(fm.group(2)), 'name': fm.group(3).strip(), 'over': fm.group(4)})
            elif mode == 'bowl':
                mm = re.match(r'(.+?)\s{2,}([\d.]+)\s+(\d+)\s+(\d+)\s+(\d+)\s+[\d.]+\s+(\d+)\s+(\d+)\s+(\d+)\s+(\d+)\s+(\d+)$', s)
                if not mm: continue
                nm = mm.group(1).strip(); cap = '(C)' in nm; nm = re.sub(r'\s*\((C|WK)\)', '', nm).strip()
                bowl.append({'name': nm, 'captain': cap, 'o': mm.group(2), 'balls': balls_of(mm.group(2)), 'm': int(mm.group(3)), 'r': int(mm.group(4)), 'w': int(mm.group(5)),
                             'dots': int(mm.group(6)), 'f4': int(mm.group(7)), 's6': int(mm.group(8)), 'wd': int(mm.group(9)), 'nb': int(mm.group(10))})
        ext = ext_n
        inns.append({'team': team, 'batting': bat, 'bowling': bowl, 'fow': fow, 'extras': ext, 'total': total, 'wkts': wk, 'overs': overs, 'balls': balls_of(overs), 'extrasText': extrasText, 'num': n})
    if len(inns) == 2: inns[0]['opp'], inns[1]['opp'] = inns[1]['team'], inns[0]['team']
    now = datetime.datetime.now(datetime.timezone.utc).strftime('%Y-%m-%dT%H:%M:%S.000Z')
    return {'source': 'STUMPS', 'id': info(t, 'Match ID'), 'tournament': info(t, 'Tournament'), 'club': info(t, 'Club'), 'title': info(t, 'Match Title'),
            'formatRaw': info(t, 'Match Format'), 'format': 'Club', 'oversLimit': int(info(t, 'Overs') or 8), 'venue': info(t, 'Venue'),
            'dateText': dt, 'date': iso, 'tossText': toss, 'toss': {'team': tm.group(1), 'decision': tm.group(2).lower()} if tm else None, 'scorer': info(t, 'Scorer'),
            'teams': [x['team'] for x in inns], 'result': result, 'resultText': resultText, 'potm': potm, 'importedAt': now, 'approvedAt': now, 'revision': '1', 'warnings': [], 'innings': inns}
if __name__ == '__main__':
    print(json.dumps([parse(p) for p in sys.argv[1:]], indent=1))
