"""Turn a STUMPS player card (the 'player_profile.png' summary) into a careers entry for data/league.json.
bat rows:  fmt: Mat Inn Run Ball HS Avg SR 100s 50s 30s 6s 4s
bowl rows: fmt: Mat Inn Ball Run Mai Wkt Avg Eco BB 3w 5w
as_of: the day AFTER the card was taken (scorecards from that day on are added on top)."""
def bat_s(r):
    mat, inn, run, ball, hs, avg, sr, h, f, t, s6, s4 = r
    a = float(avg); hsn = str(hs).rstrip('*')
    no = max(0, int(inn) - round(int(run) / a)) if a > 0 else (int(inn) if int(run) > 0 else 0)
    return ','.join(map(str, [mat, inn, run, ball, hs, avg, sr, no, 0, h, f, t, s6, s4]))
def bowl_s(r):
    mat, inn, ball, run, mai, wk, avg, eco, bb, w3, w5 = r
    sr = round(int(ball) / int(wk), 1) if int(wk) else 0
    return ','.join(map(str, [mat, inn, ball, run, 0, mai, wk, avg, eco, bb, sr, w3, w5, 0]))
def career(name, as_of, bat, bowl, cid='', teams=None, potm='0'):
    runs = sum(int(r[2]) for r in bat.values()); wk = sum(int(r[5]) for r in bowl.values())
    hs = max(bat.values(), key=lambda r: int(str(r[4]).rstrip('*')))[4] if bat else '0'
    bbs = [r[8] for r in bowl.values() if r[8] not in ('0', 0)]
    bb = max(bbs, key=lambda x: (int(x.split('-')[0]), -int(x.split('-')[1]))) if bbs else ''
    outs = sum(int(r[1]) - int(bat_s(r).split(',')[7]) for r in bat.values())
    rc = sum(int(r[3]) for r in bowl.values())
    return {'id': cid, 'name': name, 'runs': str(runs), 'bavg': str(round(runs / outs, 1) if outs else 0), 'hs': str(hs), 'wkts': str(wk),
            'wavg': str(round(rc / wk, 1) if wk else 0), 'bb': bb, 'potm': potm, 'pot': '0', 'teams': teams or [], 'asOf': as_of, 'source': 'STUMPS card',
            'fmt': {'bat': {k: bat_s(v) for k, v in bat.items()}, 'bowl': {k: bowl_s(v) for k, v in bowl.items()}}}
