// LCL Accounts — sign-in, registration and role dashboards (Admin / Team Owner / User).
// Talks to Supabase (Auth + Postgres with row-level security + Storage). With no keys in
// config.js it runs a clearly-labelled in-memory DEMO so the design can be reviewed safely.
const CFG = Object.assign({ url: '', anonKey: '', google: true, idleMinutes: 30, defaultCountry: '+971', siteUrl: 'index.html' }, window.LCL_AUTH || {});
// Remember me: ticked = stay signed in on this device; unticked = session ends when the browser closes (and after idle time)
const REM = { on: () => { try { return localStorage.getItem('lcl.remember') !== '0'; } catch (_) { return true; } }, set(v) { try { localStorage.setItem('lcl.remember', v ? '1' : '0'); } catch (_) { } } };
const RStore = {
  getItem(k) { try { return localStorage.getItem(k) ?? sessionStorage.getItem(k); } catch (_) { return null; } },
  setItem(k, v) { try { const keep = REM.on(); (keep ? localStorage : sessionStorage).setItem(k, v); (keep ? sessionStorage : localStorage).removeItem(k); } catch (_) { } },
  removeItem(k) { try { localStorage.removeItem(k); sessionStorage.removeItem(k); } catch (_) { } }
};
// Remember how the page was opened, before the sign-in library tidies the address bar
const BOOT_HASH = location.hash, BOOT_SEARCH = location.search;
try { const j = /join=([A-Za-z0-9]{4,10})/.exec(location.hash); if (j) localStorage.setItem('lcl.join', j[1].toUpperCase()); } catch (_) { }
const SB_ESM = 'https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.45.4/+esm';
const LOGO = 'data/brand/lcl-icon.png';
const TZ = 'Asia/Dubai';

const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const ls = { get(k) { try { return localStorage.getItem(k); } catch (_) { return null; } }, set(k, v) { try { localStorage.setItem(k, v); } catch (_) { } } };
const app = $('#app');

// ---------------------------------------------------------------- validation
const COUNTRIES = [
  ['+971', 'UAE', /^5\d{8}$/], ['+91', 'India', /^[6-9]\d{9}$/], ['+966', 'Saudi Arabia', /^5\d{8}$/],
  ['+974', 'Qatar', /^[3-7]\d{7}$/], ['+968', 'Oman', /^[79]\d{7}$/], ['+973', 'Bahrain', /^[3-9]\d{7}$/],
  ['+965', 'Kuwait', /^[4569]\d{7}$/], ['+92', 'Pakistan', /^3\d{9}$/], ['+94', 'Sri Lanka', /^7\d{8}$/],
  ['+880', 'Bangladesh', /^1\d{9}$/], ['+977', 'Nepal', /^9\d{9}$/], ['+44', 'UK', /^7\d{9}$/],
  ['+1', 'USA / Canada', /^\d{10}$/], ['+61', 'Australia', /^4\d{8}$/]
];
const E164 = /^\+[1-9]\d{7,14}$/;
function normMobile(cc, raw) {
  let d = String(raw || '').replace(/[\s\-().]/g, '');
  if (d.startsWith('00')) d = '+' + d.slice(2);
  if (d.startsWith('+')) return E164.test(d) ? d : null;
  if (!/^\d+$/.test(d) || !cc) return null;
  d = d.replace(/^0+/, '');
  const c = COUNTRIES.find(x => x[0] === cc);
  if (c && !c[2].test(d)) return null;
  return E164.test(cc + d) ? cc + d : null;
}
function splitMobile(e) {
  if (!e) return [CFG.defaultCountry, ''];
  const c = [...COUNTRIES].sort((a, b) => b[0].length - a[0].length).find(x => e.startsWith(x[0]));
  return c ? [c[0], e.slice(c[0].length)] : ['', e];
}
const fmtMobile = e => { const [cc, n] = splitMobile(e); return cc ? `${cc} ${n.replace(/(\d{2,3})(?=(\d{3,4})+$)/g, '$1 ')}` : e || '—'; };
const RULES = [['len', '8+ characters'], ['up', 'Uppercase'], ['low', 'Lowercase'], ['num', 'Number'], ['sym', 'Symbol']];
const COMMON = ['password', '12345678', 'qwerty', 'iloveyou', 'cricket', 'lcl12345', 'admin123', 'welcome', 'abc12345', '11111111'];
function pwCheck(p, ctx = {}) {
  const r = { len: p.length >= 8, up: /[A-Z]/.test(p), low: /[a-z]/.test(p), num: /\d/.test(p), sym: /[^A-Za-z0-9]/.test(p) };
  const lp = p.toLowerCase(); let bad = null;
  if (COMMON.some(c => lp.includes(c))) bad = 'Too easy to guess — avoid common words';
  const digits = (ctx.mobile || '').replace(/\D/g, '');
  if (digits.length > 6 && p.includes(digits.slice(-6))) bad = 'Don’t use your mobile number in the password';
  if (p.length > 72) bad = 'Maximum 72 characters';
  const score = Object.values(r).filter(Boolean).length + (p.length >= 12 ? 1 : 0) - (bad ? 2 : 0);
  return { r, bad, ok: Object.values(r).every(Boolean) && !bad, score: Math.max(0, score) };
}
const NOMAIL = '@members.lcl-league.netlify.app';
const noMailFor = m => 'm' + String(m).replace(/\D/g, '') + NOMAIL;
const realEmail = e => (e && !String(e).toLowerCase().endsWith(NOMAIL)) ? e : '';
const okEmail = e => /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(e) && e.length <= 254;

// ---------------------------------------------------------------- dates (Dubai, UTC+4, no DST)
const fmtDT = t => new Intl.DateTimeFormat('en-GB', { weekday: 'short', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit', hour12: true }).format(new Date(t));
const toLocalInput = t => new Date(new Date(t).getTime() + 4 * 3600e3).toISOString().slice(0, 16);
const fromLocalInput = v => new Date(v + ':00+04:00').toISOString();
function left(ms) {
  if (ms <= 0) return 'Closed';
  const m = Math.floor(ms / 60e3), d = Math.floor(m / 1440), h = Math.floor(m % 1440 / 60), mm = m % 60;
  return d ? `${d}d ${h}h left` : h ? `${h}h ${mm}m left` : `${mm}m left`;
}

// ---------------------------------------------------------------- UI helpers
const ICON = {
  eye: '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12z"/><circle cx="12" cy="12" r="3"/></svg>',
  g: '<svg width="18" height="18" viewBox="0 0 48 48"><path fill="#FFC107" d="M43.6 20.5H42V20H24v8h11.3C33.7 32.7 29.2 36 24 36c-6.6 0-12-5.4-12-12s5.4-12 12-12c3.1 0 5.8 1.2 7.9 3l5.7-5.7C34.1 6.1 29.3 4 24 4 12.9 4 4 12.9 4 24s8.9 20 20 20 20-8.9 20-20c0-1.3-.1-2.4-.4-3.5z"/><path fill="#FF3D00" d="m6.3 14.7 6.6 4.8C14.7 15.1 19 12 24 12c3.1 0 5.8 1.2 7.9 3l5.7-5.7C34.1 6.1 29.3 4 24 4 16.3 4 9.7 8.3 6.3 14.7z"/><path fill="#4CAF50" d="M24 44c5.2 0 9.9-2 13.4-5.2l-6.2-5.2C29.2 35.1 26.7 36 24 36c-5.2 0-9.6-3.3-11.3-8l-6.5 5C9.5 39.6 16.2 44 24 44z"/><path fill="#1976D2" d="M43.6 20.5H42V20H24v8h11.3c-.8 2.2-2.2 4.2-4.1 5.6l6.2 5.2C37 39.2 44 34 44 24c0-1.3-.1-2.4-.4-3.5z"/></svg>',
  back: '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2"><path d="M15 18l-6-6 6-6"/></svg>'
};
function toast(msg, kind = '') {
  const t = document.createElement('div'); t.className = 'toast ' + kind; t.textContent = msg;
  $('#toasts').appendChild(t); setTimeout(() => { t.style.transition = 'opacity .4s'; t.style.opacity = 0; setTimeout(() => t.remove(), 400); }, kind === 'err' ? 5200 : 3200);
}
function busy(btn, on) {
  if (!btn) return;
  if (on) { btn.dataset.label = btn.innerHTML; btn.disabled = true; btn.innerHTML = '<i class="spin"></i>'; }
  else { btn.disabled = false; if (btn.dataset.label) btn.innerHTML = btn.dataset.label; }
}
function showErr(form, msg) { const e = $('.err', form); if (!e) return toast(msg, 'err'); e.textContent = msg; e.classList.remove('on'); void e.offsetWidth; e.classList.add('on'); }
function modal(html, opt = {}) {
  return new Promise(res => {
    const m = document.createElement('div'); m.className = 'modal'; m.innerHTML = `<div class="glass" role="dialog" aria-modal="true">${html}</div>`;
    document.body.appendChild(m);
    const close = v => { const out = opt.collect && v != null && v !== '' ? { v, ...opt.collect(m) } : v; m.remove(); removeEventListener('keydown', k); res(out); };
    if (opt.onOpen) opt.onOpen(m);
    const k = e => { if (e.key === 'Escape') close(null); };
    addEventListener('keydown', k);
    m.addEventListener('click', e => { if (e.target === m) close(null); const b = e.target.closest('[data-v]'); if (b) { if (opt.check && !opt.check(b)) { const i = $('input', m); if (i) { i.focus(); i.style.borderColor = 'var(--red,#f87171)'; } return; } close(b.dataset.v); } });
    setTimeout(() => ($('input', m) || $('[data-v]:last-child', m) || m).focus?.(), 30);
  });
}
// today's LCL birthdays & anniversaries (from the website's wishes list, India date)
let CEL_CACHE = null;
async function celebrationsToday() {
  if (!CEL_CACHE) { try { CEL_CACHE = await (await fetch('data/celebrations.json', { cache: 'no-cache' })).json(); } catch (_) { CEL_CACHE = []; } }
  const md = new Date(Date.now() + 5.5 * 36e5).toISOString().slice(5, 10);
  return (CEL_CACHE || []).filter(c => c.md === md);
}
const nameKey = n => String(n || '').toLowerCase().replace(/[^a-z ]/g, ' ').split(/\s+/).filter(w => w.length > 1);
const nameMatch = (a, b) => { const x = nameKey(a), y = nameKey(b); return !!x.length && !!y.length && x[0] === y[0] && (x.length < 2 || y.length < 2 || x[1][0] === y[1][0]); };
const confirmBox = (title, text, yes = 'Yes', cls = 'gold') => modal(`<h4>${esc(title)}</h4><p class="muted">${esc(text)}</p><div class="row"><button class="btn" data-v="">Cancel</button><button class="btn ${cls}" data-v="1">${esc(yes)}</button></div>`);
const mq = n => `<span class="mq"><span>${esc(n)}</span></span>`;
const c4 = n => (Math.round((+n || 0) * 1e4) / 1e4).toFixed(4);
const initials = n => String(n || '?').trim().split(/\s+/).slice(0, 2).map(w => w[0]).join('').toUpperCase();
const avatar = (url, name, cls = 'av') => url ? `<img class="${cls}" src="${esc(url)}" alt="">` : `<span class="${cls}" aria-hidden="true">${esc(initials(name))}</span>`;
const roleName = r => ({ admin: 'Admin', team_owner: 'Team Owner', user: 'Member' }[r] || r);

const mobileField = (name, val, label = 'Mobile number') => {
  const [cc, num] = splitMobile(val);
  return `<label class="fld"><span>${label}</span><div class="mob">
    <select name="${name}_cc" aria-label="Country code">${COUNTRIES.map(c => `<option value="${c[0]}"${c[0] === cc ? ' selected' : ''}>${c[1]} ${c[0]}</option>`).join('')}<option value=""${cc === '' ? ' selected' : ''}>Other (type +code)</option></select>
    <input name="${name}" inputmode="tel" autocomplete="tel-national" placeholder="50 123 4567" value="${esc(num)}" required maxlength="20"></div></label>`;
};
const pwField = (name, label, { meter = false, auto = 'current-password' } = {}) => `<label class="fld"><span>${label}</span><div class="pw">
  <input type="password" name="${name}" autocomplete="${auto}" required minlength="8" maxlength="72"><button type="button" class="eye" data-act="eye" aria-label="Show password">${ICON.eye}</button></div>
  ${meter ? `<div class="meter"><i data-meter="${name}"></i></div><ul class="rules" data-rules="${name}">${RULES.map(([k, t]) => `<li data-k="${k}">${t}</li>`).join('')}<li class="bad" data-bad="${name}" hidden></li></ul>` : ''}</label>`;
function meter(input) {
  const name = input.name, bar = $(`[data-meter="${name}"]`); if (!bar) return;
  const form = input.form, mob = form && form.mobile ? normMobile(form.mobile_cc?.value, form.mobile.value) : S.profile?.mobile;
  const c = pwCheck(input.value, { mobile: mob || '' });
  bar.style.width = Math.min(100, c.score / 6 * 100) + '%';
  bar.style.background = c.ok ? (c.score >= 6 ? 'var(--green)' : '#a3e635') : c.score >= 3 ? 'var(--amber)' : 'var(--red)';
  $$(`[data-rules="${name}"] li[data-k]`).forEach(li => li.classList.toggle('ok', c.r[li.dataset.k]));
  const b = $(`[data-bad="${name}"]`); if (b) { b.hidden = !c.bad; b.textContent = c.bad || ''; }
}

// ---------------------------------------------------------------- photo: square-crop + shrink before upload
async function shrink(file) {
  if (!/^image\/(jpeg|png|webp|heic|heif)/.test(file.type)) throw new Error('Please choose a JPG, PNG or WebP photo.');
  if (file.size > 15e6) throw new Error('That photo is too large (max 15 MB).');
  const bmp = await createImageBitmap(file);
  const side = Math.min(bmp.width, bmp.height), out = Math.min(512, side);
  const c = document.createElement('canvas'); c.width = c.height = out;
  c.getContext('2d').drawImage(bmp, (bmp.width - side) / 2, (bmp.height - side) / 2, side, side, 0, 0, out, out);
  return await new Promise(r => c.toBlob(r, 'image/jpeg', .86));
}

// ================================================================ data layer: Supabase
function friendly(m = '') {
  if (/Database error saving new user/i.test(m)) return 'This mobile number is already registered. Try signing in instead.';
  if (/profiles_mobile_key|duplicate key.*mobile/i.test(m)) return 'This mobile number is already used by another account.';
  if (/profiles_mobile_check/i.test(m)) return 'Please enter a valid mobile number.';
  if (/team_players_team_player_name_key/i.test(m)) return 'That player is already on the team list.';
  if (/row-level security|violates row-level/i.test(m)) return 'Not allowed — it may have closed, or you don’t have permission.';
  if (/Invalid login/i.test(m)) return 'Wrong email or password.';
  if (/rate limit|too many/i.test(m)) return 'Too many attempts. Please wait a few minutes and try again.';
  if (/same.*password|should be different/i.test(m)) return 'Your new password must be different from the old one.';
  if (/weak|Password should/i.test(m)) return 'That password is too weak. Use 8+ characters with upper/lower case, a number and a symbol.';
  if (/Failed to fetch|NetworkError/i.test(m)) return 'No connection. Check your internet and try again.';
  return m || 'Something went wrong. Please try again.';
}
async function liveApi() {
  const { createClient } = await import(SB_ESM);
  const sb = createClient(CFG.url, CFG.anonKey, { auth: { storage: RStore, persistSession: true, autoRefreshToken: true, detectSessionInUrl: true, flowType: 'implicit' } });
  // call a contest function with the chosen team; falls back to the old version (team 1) until the multi-team update is installed
  async function rpcT(fn, args, t, fee = null) {
    const r = await sb.rpc(fn, { ...args, p_team: t, ...(fee != null ? { p_fee: fee } : {}) });
    if (r.error && t === 1 && (fee == null || fee <= 1) && /PGRST202|Could not find the function|p_team/i.test((r.error.code || '') + ' ' + (r.error.message || ''))) return sb.rpc(fn, args);
    return r;
  }
  const here = location.origin + location.pathname;
  const ok = ({ data, error }) => { if (error) throw new Error(friendly(error.message)); return data; };
  const uid = async () => (await sb.auth.getSession()).data.session?.user?.id;
  const stamp = () => new Date().toISOString();
  async function fn(name, body) {
    const { data, error } = await sb.functions.invoke(name, { body });
    if (error) { let m = error.message; try { const j = await error.context.json(); m = j.error || m; } catch (_) { } throw new Error(friendly(m)); }
    if (data && data.error) throw new Error(data.error);
    return data;
  }
  return {
    mode: 'live',
    onAuth(cb) { sb.auth.onAuthStateChange((ev, s) => setTimeout(() => cb(ev, s), 0)); },
    async session() { return (await sb.auth.getSession()).data.session; },
    async profile() { const id = await uid(); return id ? ok(await sb.from('profiles').select('*').eq('id', id).maybeSingle()) : null; },
    async register({ full_name, mobile, email, password }) {
      const noMail = !email; if (noMail) email = noMailFor(mobile);
      const { data, error } = await sb.auth.signUp({ email, password, options: { data: { full_name, mobile }, emailRedirectTo: here } });
      if (error) throw new Error(friendly(error.message));
      if (data.user && Array.isArray(data.user.identities) && data.user.identities.length === 0) throw new Error(noMail ? 'This mobile number is already registered. Try signing in instead.' : 'This email is already registered. Sign in, or use “Forgot password”.');
      return { confirm: !data.session, noMail };
    },
    async loginMobile(mobile, password) { const t = await fn('mobile-login', { mobile, password }); ok(await sb.auth.setSession(t)); },
    async loginGoogle() { ok(await sb.auth.signInWithOAuth({ provider: 'google', options: { redirectTo: here } })); },
    async forgot(email) { ls.set('lcl.recoverAt', String(Date.now())); ok(await sb.auth.resetPasswordForEmail(email, { redirectTo: here })); },
    async verifyLink(token_hash, type) { ok(await sb.auth.verifyOtp({ token_hash, type })); },
    async setPassword(password) { ok(await sb.auth.updateUser({ password })); },
    async hasPassword() { const s = await this.session(); return !!s?.user?.identities?.some(i => i.provider === 'email'); },
    async changePassword(cur, next) {
      const s = await this.session();
      if (await this.hasPassword()) {
        const { error } = await sb.auth.signInWithPassword({ email: s.user.email, password: cur });
        if (error) throw new Error('Your current password is not correct.');
      }
      ok(await sb.auth.updateUser({ password: next }));
    },
    async updateProfile(p) { const id = await uid(); return ok(await sb.from('profiles').update(p).eq('id', id).select().single()); },
    async uploadPhoto(blob) {
      const id = await uid(), path = `${id}/avatar-${Date.now()}.jpg`;
      ok(await sb.storage.from('avatars').upload(path, blob, { contentType: 'image/jpeg', upsert: false }));
      const old = (await this.profile())?.photo_path;
      await this.updateProfile({ photo_path: path });
      if (old && old !== path) sb.storage.from('avatars').remove([old]);
      return path;
    },
    async photoUrl(path) { if (!path) return null; const { data } = await sb.storage.from('avatars').createSignedUrl(path, 3600); return data?.signedUrl || null; },
    async touch() { const id = await uid(); if (id) await sb.from('profiles').update({ last_seen: stamp() }).eq('id', id); },
    async logout(global) { await sb.auth.signOut({ scope: global ? 'global' : 'local' }); },
    async matches() { return ok(await sb.from('prediction_matches').select('*').gte('starts_at', new Date(Date.now() - 10 * 864e5).toISOString()).order('starts_at')); },
    async allMatches() { return ok(await sb.from('prediction_matches').select('*').order('starts_at', { ascending: false }).limit(300)); },
    async myVotes() { return ok(await sb.from('predictions').select('match_id,pick').eq('user_id', await uid())); },
    async vote(match_id, pick) { ok(await sb.from('predictions').upsert({ user_id: await uid(), match_id, pick, updated_at: stamp() })); },
    async tally() { return ok(await sb.rpc('prediction_tally')) || []; },
    async fantasySettings() { return (ok(await sb.from('app_settings').select('value').eq('key', 'fantasy').maybeSingle()))?.value || { open: false }; },
    async myFantasy(season) { return ok(await sb.from('fantasy_teams').select('*').eq('user_id', await uid()).eq('season', season).maybeSingle()); },
    async saveFantasy(t) { ok(await sb.from('fantasy_teams').upsert({ ...t, user_id: await uid(), updated_at: stamp() })); },
    async players(team) { let q = sb.from('team_players').select('*').order('player_name'); if (team) q = q.eq('team', team); return ok(await q); },
    async addPlayer(r) { ok(await sb.from('team_players').insert(r)); },
    async updatePlayer(id, p) { ok(await sb.from('team_players').update(p).eq('id', id)); },
    async removePlayer(id) { ok(await sb.from('team_players').delete().eq('id', id)); },
    async users() { return ok(await sb.from('profiles').select('*').order('created_at', { ascending: false }).limit(2000)); },
    admin(body) { return fn('admin-users', body); },
    async saveMatches(rows) { ok(await sb.from('prediction_matches').upsert(rows)); },
    async deleteMatch(id) { ok(await sb.from('prediction_matches').delete().eq('match_id', id)); },
    async saveFantasySettings(v) { ok(await sb.from('app_settings').upsert({ key: 'fantasy', value: v, updated_at: stamp() })); },
    async adminLog() { return ok(await sb.from('admin_log').select('*').order('at', { ascending: false }).limit(150)); },
    async top4Settings() { return (ok(await sb.from('app_settings').select('value').eq('key', 'top4').maybeSingle()))?.value || { open: false }; },
    async myTop4(season) { return ok(await sb.from('top4_picks').select('*').eq('user_id', await uid()).eq('season', season).maybeSingle()); },
    async saveTop4(season, picks) { ok(await sb.from('top4_picks').upsert({ user_id: await uid(), season, picks, updated_at: stamp() })); },
    async top4Board(season) { return ok(await sb.rpc('top4_board', { p_season: season })) || []; },
    async top4Tally(season) { return ok(await sb.rpc('top4_tally', { p_season: season })) || []; },
    async feed() { const r = await fetch('data/s09.json', { cache: 'no-store' }); if (!r.ok) throw new Error('Could not read the S09 data from the website (data/s09.json).'); return r.json(); },
    async myPredictions() { return ok(await sb.from('predictions').select('match_id,pick,potm,top_bat,top_bowl').eq('user_id', await uid())); },
    async savePrediction(r) { ok(await sb.from('predictions').upsert({ ...r, user_id: await uid(), updated_at: stamp() })); },
    async myFantasyMatches() { return ok(await sb.from('fantasy_match_teams').select('*').eq('user_id', await uid())); },
    async saveFantasyMatch(r) {
      const row = { ...r, team_no: r.team_no || 1, user_id: await uid(), updated_at: stamp() };
      const res = await sb.from('fantasy_match_teams').upsert(row, { onConflict: 'user_id,match_id,team_no' });
      if (res.error && /team_no|no unique or exclusion constraint/i.test(res.error.message || '') && row.team_no === 1) { delete row.team_no; return ok(await sb.from('fantasy_match_teams').upsert(row)); } // before the multi-team update is installed
      ok(res);
    },
    async deleteTeam(m, t) { ok(await sb.rpc('delete_team', { p_match: m, p_team: t })); },
    async switchTeam(c, t) { ok(await sb.rpc('switch_contest_team', { p_contest: c, p_team: t })); },
    async pickStats(m) { return ok(await sb.rpc('pick_stats', { p_match: m })) || []; },
    async gamesPredictions() { return ok(await sb.rpc('games_predictions')) || []; },
    async gamesFantasy() { return ok(await sb.rpc('games_fantasy')) || []; },
    async contestStatus(m) { return ok(await sb.rpc('contest_status', { p_match: m })) || []; },
    async joinContest(m, size, t = 1, fee = null) { return ok(await rpcT('join_contest', { p_match: m, p_size: size }, t, fee)); },
    async createChallenge(m, size, t = 1, fee = null) { return ok(await rpcT('create_challenge', { p_match: m, p_size: size }, t, fee)); },
    async joinChallenge(code, t = 1) { return ok(await rpcT('join_challenge', { p_code: code }, t)); },
    async challengeInfo(code) { return (ok(await sb.rpc('challenge_info', { p_code: code })) || [])[0] || null; },
    async myContests() { return ok(await sb.rpc('my_contests')) || []; },
    async wallet() { return (ok(await sb.rpc('my_wallet')) || [])[0] || null; },
    async claimBonus() { return (ok(await sb.rpc('claim_bonus')) || [])[0] || null; },
    async contestBoard() { return ok(await sb.rpc('contest_board')) || []; },
    async leaveContest(id, t = null) { if (t) { const { data, error } = await sb.rpc('leave_contest', { p_contest: id, p_team: t }); if (!error) return data; if (!/function|schema cache|does not exist/i.test(error.message)) throw new Error(friendly(error.message)); } return ok(await sb.rpc('leave_contest', { p_contest: id })); },
    async myGifts() { return ok(await sb.rpc('my_gifts')) || []; },
    async celebrate() { return ok(await sb.rpc('celebrate_today')) || 0; },
    async giftsSeen(ids) { ok(await sb.rpc('gifts_seen', { p_ids: ids })); },
    async gift(u, n, kind, msg) { return ok(await sb.rpc('admin_gift', { p_user: u, p_coins: n, p_kind: kind, p_message: msg })); },
    async coinLog() { return ok(await sb.rpc('my_coin_log')) || []; },
    async coinsBoard() { return ok(await sb.rpc('coins_board')) || []; },
    async claimPools() { const { data, error } = await sb.rpc('claim_pools'); return error ? 0 : +data || 0; },
    async rewards() { const { data, error } = await sb.rpc('rewards_overview'); if (error) { if (/function|schema cache|does not exist/i.test(error.message)) return null; throw new Error(friendly(error.message)); } return data || []; },
    async poolFans(id) { return ok(await sb.rpc('pool_fans', { p_id: id })) || []; },
    async poolSet(id, amount, enabled) { return ok(await sb.rpc('admin_pool_set', { p_id: id, p_amount: amount, p_enabled: enabled })); },
    async poolAdd(o) { return ok(await sb.rpc('admin_pool_add', { p_title: o.title, p_kind: o.kind, p_amount: o.amount, p_start: o.start, p_end: o.end, p_pay: o.pay, p_weighted: !!o.weighted, p_note: o.note || '' })); },
    async paySeason(id, users) { return ok(await sb.rpc('admin_pay_season', { p_id: id, p_whos: users })); },
    async rewardFeed() { const { data } = await sb.rpc('reward_feed'); return data || []; },
    async activity() { const { data } = await sb.rpc('activity_stats'); return (data || [])[0] || null; },
    async notices() { const { data } = await sb.rpc('my_notices'); return data || []; },
    async notifs(n) { return ok(await sb.rpc('my_notifications', { p_limit: n || 60 })) || []; },
    async notifUnread() { const { data, error } = await sb.rpc('notif_unread'); return error ? 0 : +data || 0; },
    async notifMark(ids, a) { ok(await sb.rpc('notif_mark', { p_ids: ids, p_action: a })); },
    async notifPrefs() { return ok(await sb.rpc('my_notif_prefs')); },
    async setNotifPrefs(p) { return ok(await sb.rpc('set_notif_prefs', { p })); },
    async pushSubscribe(e, k, a, d, pl) { ok(await sb.rpc('push_subscribe', { p_endpoint: e, p_p256dh: k, p_auth: a, p_device: d, p_platform: pl })); },
    async pushUnsubscribe(e) { ok(await sb.rpc('push_unsubscribe', { p_endpoint: e })); },
    async myDevices() { return ok(await sb.rpc('my_devices')) || []; },
    async pushTest() { return ok(await sb.rpc('push_test')); },
    async pushKey() { if (this._pk) return this._pk; let { data } = await sb.rpc('push_public_key'); if (!data) { await this.pushFlush(); ({ data } = await sb.rpc('push_public_key')); } return (this._pk = data || null); },
    async pushFlush() { try { const r = await fetch(CFG.url + '/functions/v1/lcl-push', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' }); return r.ok ? await r.json() : null; } catch (_) { return null; } },
    async notifyAdmin() { return ok(await sb.rpc('admin_notify_overview')) || {}; },
    async notifySend(x) { return ok(await sb.rpc('admin_notify_send', { p_title: x.title, p_body: x.body, p_category: x.category, p_audience: x.audience, p_users: x.audience === 'selected' ? x.users : null, p_url: x.url, p_priority: x.priority, p_send_at: x.at, p_popup: !!x.popup })); },
    async notifyCancel(id) { ok(await sb.rpc('admin_notify_cancel', { p_id: id })); },
    async maintSet(a, b, m, s) { return ok(await sb.rpc('admin_maintenance', { p_start: a, p_end: b, p_message: m, p_services: s })); },
    async maintCancel() { ok(await sb.rpc('admin_maintenance_cancel')); },
    async notifTemplates() { const { data } = await sb.from('notification_templates').select('*').order('sort'); return data || []; },
    onNotif(uid, cb) { const ch = sb.channel('lcl-n-' + uid).on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'notifications', filter: 'user_id=eq.' + uid }, p => cb(p.new)).subscribe(); return () => { try { sb.removeChannel(ch); } catch (_) { } }; },
    async noticeMark(ids, state) { const { error } = await sb.rpc('notice_mark', { p_ids: ids, p_state: state }); if (error) throw new Error(friendly(error.message)); },
    async noticeAdd(kind, title, body, ends) { return ok(await sb.rpc('admin_notice_add', { p_kind: kind, p_title: title, p_body: body, p_ends: ends || null })); },
    async surveyMine() { const { data, error } = await sb.rpc('survey_mine'); return error ? false : data; },
    async surveySubmit(a) { ok(await sb.rpc('survey_submit', { p_answers: a })); },
    async surveyAll() { return ok(await sb.rpc('admin_survey')) || []; },
    async unsettled() { return ok(await sb.rpc('unsettled_matches')) || []; },
    async settle(m, pts) { return ok(await sb.rpc('settle_contests', { p_match: m, p_points: pts })); },
    async siteData() { const r = await fetch('data/league.json', { cache: 'no-store' }); if (!r.ok) throw new Error('Could not read the site data file (data/league.json).'); return r.json(); }
  };
}

// ================================================================ data layer: DEMO (in memory, nothing saved)
function demoApi() {
  const DN = [{ id: 3, category: 'gold', title: '🪙 Your gold is ready!', body: 'Your LCL Gold Mining storage is full. 10.0000 Gold Coins are waiting!', url: 'account.html?tab=rewards', priority: 'normal', created_at: new Date(Date.now() - 36e5).toISOString(), read: false },
    { id: 2, category: 'prediction', title: '⏰ Prediction closing soon!', body: 'MI vs LSG · only 15 minutes left.', url: 'account.html?tab=predict', priority: 'high', created_at: new Date(Date.now() - 5 * 36e5).toISOString(), read: false },
    { id: 1, category: 'match', title: '🏁 Result: Mumbai Indians vs Rcb', body: 'Mumbai Indians won by 2 wickets. Points table updated.', url: 'index.html', priority: 'normal', created_at: new Date(Date.now() - 26 * 36e5).toISOString(), read: true }];
  const DP = { match: true, fantasy: true, prediction: true, gold: true, birthday: true, festival: true, leaderboard: true, tournament: true, website: true, push: true };
  const H = 3600e3, now = Date.now(), PW = 'Demo@2026';
  const mk = (id, full_name, mobile, email, role, team = null) => ({ id, full_name, mobile, email, role, team, blocked: false, photo_path: null, created_at: new Date(now - Math.random() * 60 * 864e5).toISOString(), last_seen: null });
  const users = [mk('u-admin', 'Demo Admin', '+971500000001', 'admin@demo.lcl', 'admin'), mk('u-owner', 'Demo Owner', '+971500000002', 'owner@demo.lcl', 'team_owner', 'INDIAA'),
    mk('u-fan', 'Demo Fan', '+971500000003', 'fan@demo.lcl', 'user'), mk('u-x', 'Sample Member', '+919800000004', 'member@demo.lcl', 'user')];
  const pw = Object.fromEntries(users.map(u => [u.id, PW]));
  const matches = [
    { match_id: 'd1', title: 'Demo · Match 1', team_a: 'INDIAA', team_b: 'IRELANDD', starts_at: new Date(now + 26 * H).toISOString(), open: true, result: null },
    { match_id: 'd2', title: 'Demo · Match 2', team_a: 'SRI LANKAA', team_b: 'INDIAA', starts_at: new Date(now + 74 * H).toISOString(), open: true, result: null },
    { match_id: 'd0', title: 'Demo · Match 0', team_a: 'IRELANDD', team_b: 'SRI LANKAA', starts_at: new Date(now - 20 * H).toISOString(), open: true, result: 'IRELANDD' }];
  const votes = [{ user_id: 'u-x', match_id: 'd1', pick: 'INDIAA' }, { user_id: 'u-x', match_id: 'd0', pick: 'IRELANDD' }];
  const extra = { 'd1|INDIAA': 41, 'd1|IRELANDD': 23, 'd2|SRI LANKAA': 18, 'd2|INDIAA': 29, 'd0|IRELANDD': 37, 'd0|SRI LANKAA': 30 };
  const cats = ['Marque', 'Diamond', 'Gold', 'Silver'];
  let settings = { open: true, season: 'S09', title: 'Demo Fantasy Challenge', size: 11, pool: Array.from({ length: 24 }, (_, i) => ({ id: 'p' + String(i + 1).padStart(3, '0'), name: 'Demo Player ' + (i + 1), cat: cats[i % 4], nat: ['IND', 'IRE', 'SL'][i % 3] })) };
  const fantasy = [];
  const t4s = { open: true, season: 'S09', title: 'Demo · Pick your top 4', lock_at: new Date(now + 5 * 864e5).toISOString(), teams: ['CHENNAI SUPER KINGS', 'DELHI CAPITALS', 'GUJARAT TITANS', 'KOLKATA KNIGHT RIDERS', 'LUCKNOW SUPER GAINTS', 'MUMBAI INDIANS', 'PUNJAB KINGS', 'RAJASTHAN ROYALS', 'ROYAL CHALLENGERS BANGALORE', 'SUNRISERS HYDERABAD'], result: [] };
  const t4 = [{ user_id: 'u-x', season: 'S09', picks: ['GUJARAT TITANS', 'SUNRISERS HYDERABAD', 'DELHI CAPITALS', 'MUMBAI INDIANS'], updated_at: new Date(now - 864e5).toISOString() }];
  let pid = 10; const players = [
    { id: 1, team: 'INDIAA', player_name: 'Demo Batter', role: 'Batter', jersey: 7, is_captain: true, status: 'approved' },
    { id: 2, team: 'INDIAA', player_name: 'Demo Bowler', role: 'Bowler', jersey: 11, is_captain: false, status: 'approved' },
    { id: 3, team: 'INDIAA', player_name: 'New Signing', role: 'All-rounder', jersey: 21, is_captain: false, status: 'pending' }];
  const log = [], gp = [], gf = [], ct = [], wal = {}, clog = [], gifts = [];
  const coin = (u, d, why) => { const w = wal[u] = wal[u] || { coins: 0, at: Date.now() }; if (w.coins + d < 0) throw new Error(`You need ${-d} gold coin${d === -1 ? '' : 's'} for this. You get 1 free coin every 10 hours.`); w.coins += d; clog.push({ u, d, why, at: new Date().toISOString() }); };
  let cur = null; const subs = [];
  const fire = ev => subs.forEach(cb => setTimeout(() => cb(ev, cur), 0));
  const me = () => users.find(u => u.id === cur?.user?.id);
  const need = c => { if (!c) throw new Error('Not allowed — you don’t have permission.'); };
  const wait = (ms = 350) => new Promise(r => setTimeout(r, ms));
  const blobs = {};
  return {
    mode: 'demo', PW,
    onAuth(cb) { subs.push(cb); },
    async session() { return cur; },
    async profile() { return me() ? { ...me() } : null; },
    async register({ full_name, mobile, email, password }) {
      await wait(); if (users.some(u => u.mobile === mobile)) throw new Error('This mobile number is already registered. Try signing in instead.');
      if (email && users.some(u => u.email === email)) throw new Error('This email is already registered. Sign in, or use “Forgot password”.');
      const u = mk('u-' + Date.now(), full_name, mobile, email, 'user'); users.push(u); pw[u.id] = password; return { confirm: true };
    },
    async loginMobile(mobile, password) {
      await wait(500); const u = users.find(x => x.mobile === mobile);
      if (!u || pw[u.id] !== password) throw new Error('Wrong mobile number or password.');
      if (u.blocked) throw new Error('This account is blocked. Please contact the LCL admin.');
      cur = { user: { id: u.id, email: u.email, identities: [{ provider: 'email' }] }, at: Date.now() }; fire('SIGNED_IN');
    },
    async loginGoogle() { await wait(); throw new Error('Google sign-in works once the site is connected to Supabase (demo mode).'); },
    async forgot() { await wait(); },
    async setPassword(p) { await wait(); pw[me().id] = p; },
    async hasPassword() { return true; },
    async changePassword(c, n) { await wait(); if (pw[me().id] !== c) throw new Error('Your current password is not correct.'); if (c === n) throw new Error('Your new password must be different from the old one.'); pw[me().id] = n; },
    async updateProfile(p) {
      await wait(); const u = me();
      if (p.mobile && users.some(x => x.mobile === p.mobile && x.id !== u.id)) throw new Error('This mobile number is already used by another account.');
      ['full_name', 'mobile', 'photo_path'].forEach(k => { if (k in p) u[k] = p[k]; }); return { ...u };
    },
    async uploadPhoto(blob) { await wait(); const path = me().id + '/a' + Date.now(); blobs[path] = URL.createObjectURL(blob); me().photo_path = path; return path; },
    async photoUrl(p) { return p ? blobs[p] || null : null; },
    async touch() { },
    async logout() { cur = null; fire('SIGNED_OUT'); },
    async matches() { await wait(200); return matches.map(m => ({ ...m })).sort((a, b) => a.starts_at.localeCompare(b.starts_at)); },
    async allMatches() { return this.matches(); },
    async myVotes() { return votes.filter(v => v.user_id === me().id); },
    async vote(match_id, pick) {
      await wait(250); const m = matches.find(x => x.match_id === match_id);
      need(m && m.open && Date.now() < Date.parse(m.starts_at) && [m.team_a, m.team_b].includes(pick) && !me().blocked);
      const v = votes.find(x => x.user_id === me().id && x.match_id === match_id); v ? v.pick = pick : votes.push({ user_id: me().id, match_id, pick });
    },
    async tally() {
      const t = { ...extra }; votes.forEach(v => { const k = v.match_id + '|' + v.pick; t[k] = (t[k] || 0) + 1; });
      return Object.entries(t).map(([k, n]) => { const [match_id, pick] = k.split('|'); return { match_id, pick, votes: n }; });
    },
    async fantasySettings() { return JSON.parse(JSON.stringify(settings)); },
    async top4Settings() { return JSON.parse(JSON.stringify(t4s)); },
    async myTop4(season) { return t4.find(x => x.user_id === me().id && x.season === season) || null; },
    async saveTop4(season, picks) { await wait(); need(t4s.open && Date.now() < Date.parse(t4s.lock_at) && new Set(picks).size === 4 && picks.every(x => t4s.teams.includes(x))); const i = t4.findIndex(x => x.user_id === me().id && x.season === season); const row = { user_id: me().id, season, picks, updated_at: new Date().toISOString() }; i >= 0 ? t4[i] = row : t4.push(row); },
    async top4Board(season) { const locked = Date.now() >= Date.parse(t4s.lock_at); return t4.filter(x => x.season === season).map(x => ({ name: (users.find(u => u.id === x.user_id)?.full_name || 'Member').split(' ')[0], picks: locked || x.user_id === me().id ? x.picks : null, score: 0, exact: 0, correct: 0, updated_at: x.updated_at, is_me: x.user_id === me().id })); },
    async top4Tally(season) { const c = {}; t4.filter(x => x.season === season).forEach(x => x.picks.forEach(k => c[k] = (c[k] || 0) + 1)); const n = t4.filter(x => x.season === season).length; return Object.entries(c).map(([team, k]) => ({ team, n: k, members: n })).sort((a, b) => b.n - a.n); },
    async myFantasy(season) { return fantasy.find(f => f.user_id === me().id && f.season === season) || null; },
    async saveFantasy(t) {
      await wait(); need(settings.open && t.players.length === settings.size && new Set(t.players).size === t.players.length && t.players.includes(t.captain) && t.players.includes(t.vice_captain) && t.captain !== t.vice_captain);
      const i = fantasy.findIndex(f => f.user_id === me().id && f.season === t.season); const row = { ...t, user_id: me().id, updated_at: new Date().toISOString() };
      i >= 0 ? fantasy[i] = row : fantasy.push(row);
    },
    async players(team) { const u = me(); need(u.role === 'admin' || (team && team === u.team)); return players.filter(p => !team || p.team === team).map(p => ({ ...p })); },
    async addPlayer(r) { await wait(); const u = me(); need(u.role === 'admin' || r.team === u.team); if (players.some(p => p.team === r.team && p.player_name.toLowerCase() === r.player_name.toLowerCase())) throw new Error('That player is already on the team list.'); players.push({ ...r, id: ++pid, status: u.role === 'admin' ? (r.status || 'approved') : 'pending' }); },
    async updatePlayer(id, p) { await wait(); const u = me(), x = players.find(y => y.id === id); need(x && (u.role === 'admin' || x.team === u.team)); Object.assign(x, p); if (u.role !== 'admin') x.status = 'pending'; },
    async removePlayer(id) { await wait(); const i = players.findIndex(y => y.id === id); need(i >= 0); players.splice(i, 1); },
    async users() { need(me().role === 'admin'); return users.map(u => ({ ...u })); },
    async admin(b) {
      await wait(); need(me().role === 'admin'); const t = users.find(u => u.id === b.user_id); if (!t) throw new Error('User not found.');
      if (t.id === me().id && b.action !== 'reset_password') throw new Error('You can’t change your own role, block or delete yourself.');
      log.unshift({ at: new Date().toISOString(), admin_id: me().id, target_id: t.id, action: b.action === 'reset_password' ? 'reset_password_' + b.mode : b.action, detail: b.role ? { to: b.role, team: b.team || null } : null });
      if (b.action === 'set_role') { if (b.role === 'team_owner' && !b.team) throw new Error('Choose the team this owner manages.'); t.role = b.role; t.team = b.role === 'team_owner' ? b.team : null; return { ok: true }; }
      if (b.action === 'delete') { log[0].action = 'delete_user'; log[0].detail = { name: t.full_name, email: t.email }; users.splice(users.indexOf(t), 1); return { ok: true }; }
      if (b.action === 'block' || b.action === 'unblock') { t.blocked = b.action === 'block'; return { ok: true }; }
      if (b.action === 'reset_password') { if (b.mode === 'temp') { const p = 'Lcl-' + Math.random().toString(36).slice(2, 8) + '#7A'; pw[t.id] = p; return { ok: true, temp_password: p }; } return { ok: true, sent: true }; }
      throw new Error('Unknown action.');
    },
    async saveMatches(rows) { await wait(); need(me().role === 'admin'); rows.forEach(r => { const i = matches.findIndex(m => m.match_id === r.match_id); i >= 0 ? Object.assign(matches[i], r) : matches.push({ open: true, result: null, ...r }); }); },
    async deleteMatch(id) { await wait(); const i = matches.findIndex(m => m.match_id === id); if (i >= 0) matches.splice(i, 1); },
    async saveFantasySettings(v) { await wait(); need(me().role === 'admin'); settings = JSON.parse(JSON.stringify(v)); },
    async adminLog() { return log.slice(0, 150); },
    async feed() { const r = await fetch('data/s09.json').catch(() => null); if (!r || !r.ok) throw new Error('The S09 data file isn’t available in this preview.'); return r.json(); },
    seedFromFeed(f) {
      if (this._seeded) return; this._seeded = true;
      const up = f.fixtures.filter(x => x.teams_known && x.start && Date.parse(x.start) > now).slice(0, 3);
      up.forEach(x => { if (!matches.some(m => m.match_id === x.id)) matches.push({ match_id: x.id, title: 'LCL S09 · ' + x.title, team_a: x.a, team_b: x.b, starts_at: new Date(x.start).toISOString(), open: true, result: null }); });
      f.results.slice(-3).forEach((r, i) => {
        const id = r.ids[0]; matches.push({ match_id: id, title: 'LCL S09', team_a: r.a, team_b: r.b, starts_at: new Date(r.date + '+05:30').toISOString(), open: true, result: null });
        const pl = Object.keys(r.points), top = [...pl].sort((a, b) => r.points[b] - r.points[a]);
        gp.push({ user_id: 'u-x', match_id: id, pick: r.winner, potm: r.potm, top_bat: r.top_bat[0] || null, top_bowl: top[3] || null });
        gp.push({ user_id: 'u-owner', match_id: id, pick: i % 2 ? r.a : r.b, potm: top[1], top_bat: top[2], top_bowl: r.top_bowl[0] || null });
        gf.push({ user_id: 'u-x', match_id: id, players: top.slice(0, 6), captain: top[0], vice: top[1] });
        gf.push({ user_id: 'u-owner', match_id: id, players: top.slice(2, 8), captain: top[2], vice: top[3] });
      });
    },
    async myPredictions() { return gp.filter(r => r.user_id === me().id).map(r => ({ ...r })); },
    async savePrediction(r) { await wait(); const m = matches.find(x => x.match_id === r.match_id); need(m && m.open && Date.now() < Date.parse(m.starts_at) && [m.team_a, m.team_b].includes(r.pick)); const i = gp.findIndex(x => x.user_id === me().id && x.match_id === r.match_id); const row = { ...r, user_id: me().id }; i >= 0 ? gp[i] = row : gp.push(row); },
    async myFantasyMatches() { return gf.filter(r => r.user_id === me().id).map(r => ({ ...r })); },
    async saveFantasyMatch(r) { await wait(); const m = matches.find(x => x.match_id === r.match_id); need(m && Date.now() < Date.parse(m.starts_at) && new Set(r.players).size >= 6 && r.players.includes(r.captain) && r.players.includes(r.vice) && r.captain !== r.vice); const t = r.team_no || 1; const i = gf.findIndex(x => x.user_id === me().id && x.match_id === r.match_id && (x.team_no || 1) === t); const row = { ...r, team_no: t, user_id: me().id }; i >= 0 ? gf[i] = row : gf.push(row); },
    async deleteTeam(mid, t) { if (ct.some(c => c.match_id === mid && c.size !== 100 && (c.teams || {})[me().id] === t && c.users.includes(me().id))) throw new Error(`Team ${t} is playing in a contest. Switch that contest to another team or leave it first.`); const i = gf.findIndex(x => x.user_id === me().id && x.match_id === mid && (x.team_no || 1) === t); if (i >= 0) gf.splice(i, 1); },
    async switchTeam(cid, t) { const c = ct.find(x => x.id === +cid); c.teams = c.teams || {}; c.teams[me().id] = t; },
    async pickStats(mid) { const rows = gf.filter(r => r.match_id === mid), out = {}; rows.forEach(r => [...r.players, ...(r.subs || [])].forEach(p => { const o = out[p] = out[p] || { player: p, sel: 0, cap: 0, vc: 0 }; o.sel++; if (p === r.captain) o.cap++; if (p === r.vice) o.vc++; })); return Object.values(out).map(o => ({ ...o, teams: rows.length })); },
    async gamesPredictions() { return gp.filter(r => { const m = matches.find(x => x.match_id === r.match_id); return m && Date.now() >= Date.parse(m.starts_at); }).map(r => ({ ...r, who: r.user_id, name: (users.find(u => u.id === r.user_id)?.full_name || 'Member').split(' ')[0], is_me: r.user_id === me().id })); },
    async contestStatus(mid) { const paid = feeFor(matches.find(x => x.match_id === mid)); return [2, 3, 5, 10].flatMap(size => (size === 2 ? (paid ? [2, 4, 6, 10, 50] : []) : paid ? [1, 3, 5, 10, 50] : [0]).map(fee => { const pub = ct.filter(c => c.match_id === mid && c.size === size && !c.code && (c.fee || 0) === fee), oi = pub.findIndex(c => c.users.length < size), open = pub[oi]; return { size, fee, mine: pub.filter(c => c.users.includes(me().id)).length, contests: pub.length, open_id: open ? open.id : null, open_filled: open ? open.users.length : 0, in_open: !!open && open.users.includes(me().id), open_no: open ? oi + 1 : null }; })); },
    async joinContest(mid, size, tm = 1, fee = null) { await wait(); const tiers = feeFor(matches.find(x => x.match_id === mid)) ? (size === 2 ? [2, 4, 6, 10, 50] : [1, 3, 5, 10, 50]) : [0]; fee = fee == null ? tiers[0] : fee; need(gf.some(r => r.user_id === me().id && r.match_id === mid)); const pub = ct.filter(x => x.match_id === mid && x.size === size && !x.code && (x.fee || 0) === fee); if (pub.filter(x => x.users.includes(me().id)).length >= 4) throw new Error(`You can join up to 4 ${size}-player contests per match.`); let c = pub.find(x => x.users.length < size); if (c && c.users.includes(me().id)) throw new Error(`You are in ${size}-player contest #${pub.indexOf(c) + 1} already. The next one opens when it is full.`); const fe = feeFor(matches.find(x => x.match_id === mid)); if (!c) { if (pub.length >= 10) throw new Error(`All 10 ${size}-player contests for this match are full.`); c = { id: ct.length + 1, match_id: mid, size, code: null, fee: fee, users: ['u-owner', 'u-x'].slice(0, size - 1 > 1 ? 1 : 0) }; ct.push(c); } if (c.fee) coin(me().id, -c.fee, 'contest'); c.users.push(me().id); (c.teams = c.teams || {})[me().id] = tm; let L = ct.find(x => x.match_id === mid && x.size === 100); if (!L) { L = { id: ct.length + 1, match_id: mid, size: 100, code: null, fee: 0, users: [] }; ct.push(L); } if (!L.users.includes(me().id)) L.users.push(me().id); return c.id; },
    async createChallenge(mid, size, tm = 1, fee = null) { await wait(); need(gf.some(r => r.user_id === me().id && r.match_id === mid)); const code = Math.random().toString(36).slice(2, 8).toUpperCase(); const fe = fee != null ? fee : feeFor(matches.find(x => x.match_id === mid)); if (fe) coin(me().id, -fe, 'challenge'); ct.push({ id: ct.length + 1, match_id: mid, size, code, fee: fe, users: [me().id], by: me().id }); return code; },
    async wallet() { const w = wal[me().id]; let welcome = false, bonus = 0; if (!w) { wal[me().id] = { coins: 0, at: Date.now() }; coin(me().id, 10, 'welcome'); welcome = true; } const x = wal[me().id], hrs = Math.floor((Date.now() - x.at) / 36e5), mined = Math.min(10, hrs * 0.2083); return { coins: x.coins, diamonds: 0, next_bonus_at: mined >= 10 ? null : new Date(x.at + (hrs + 1) * 36e5).toISOString(), welcome, bonus: Math.round(mined * 1e4) / 1e4, mine_rate: 0.2083, mine_cap: 10, mine_from: new Date(x.at).toISOString() }; },
    async contestBoard() { return []; },
    async leaveContest(id) { const c = ct.find(x => x.id === +id); if (!c || c.users.length >= c.size) throw new Error('This contest is full, so you can’t leave it.'); c.users = c.users.filter(u => u !== me().id); if (c.fee) coin(me().id, c.fee, 'refund'); if (!c.users.length) ct.splice(ct.indexOf(c), 1); if (!ct.some(x => x.match_id === c.match_id && x.size !== 100 && x.users.includes(me().id))) { const L = ct.find(x => x.match_id === c.match_id && x.size === 100); if (L) L.users = L.users.filter(u => u !== me().id); } return c.fee || 0; },
    async myGifts() { return gifts.filter(g => g.u === me().id && !g.seen); },
    async celebrate() { return 0; const cel = await celebrationsToday(), d = new Date(Date.now() + 5.5 * 36e5).toISOString().slice(0, 10); if (!cel.length || gifts.some(g => g.u === me().id && g.day === d)) return 0; const n = 2 + Math.floor(Math.random() * 6), b = cel.filter(c => c.t === 'bday').map(c => c.n).join(' & '); coin(me().id, n, 'birthday'); gifts.push({ id: gifts.length + 1, u: me().id, day: d, coins: n, kind: 'birthday', message: `🎂 Today is ${b}'s birthday! Happy Birthday ${b}! 🎉 The whole LCL family is celebrating, and here is a gift for you to join the party. 🏏` }); return n; },
    async giftsSeen(ids) { gifts.forEach(g => { if (ids.includes(g.id)) g.seen = 1; }); },
    async gift(u, n, kind, msg) { coin(u, n, kind); gifts.push({ id: gifts.length + 1, u, coins: n, kind, message: msg }); return n; },
    async claimBonus() { const w = wal[me().id], amt = Math.round(Math.min(10, Math.floor((Date.now() - w.at) / 36e5) * 0.2083) * 1e4) / 1e4; if (!(amt > 0)) throw new Error('Nothing mined yet — 0.2083 gold coin arrives every full hour.'); w.at = Date.now(); coin(me().id, amt, 'mining'); return { coins: w.coins, diamonds: 0, next_bonus_at: new Date(w.at + 36e5).toISOString(), welcome: false, bonus: amt, mine_rate: 0.2083, mine_cap: 10, mine_from: new Date(w.at).toISOString() }; },
    async coinLog() { return clog.filter(r => r.u === me().id).slice().reverse().map(r => ({ delta: r.d, reason: r.why, created_at: r.at })); },
    async claimPools() { return 0; },
    async rewards() { const d = new Date(Date.now() + 5.5 * 36e5).toISOString().slice(0, 10); return [
      { id: 'comp-2026-12', kind: 'compensation', title: '⚠️ Compensation reward', note: 'Results for 5, 6 and 7 Dec were delayed. Every day you logged in on 5, 6 or 7 Dec is one entry.', amount: 100, start_day: '2026-12-05', end_day: '2026-12-07', pay_day: '2026-12-08', weighted: true, enabled: true, status: 'paying', fans: 23, entries: 51, my_entries: 3, my_projected: 5.8823, my_paid: null, paid_total: 41.17, paid_fans: 14 },
      { id: 'bday-' + d, kind: 'birthday', title: '🎂 Demo Member’s birthday', note: 'Everyone who logs in today shares the pool equally. Paid from the next day.', amount: 50, start_day: d, end_day: d, pay_day: d, weighted: false, enabled: true, status: 'open', fans: 12, entries: 12, my_entries: 1, my_projected: 4.1666, my_paid: null, paid_total: 0, paid_fans: 0 },
      { id: 'xmas-2026', kind: 'christmas', title: '🎄 Christmas gift', note: 'Log in at least once between 18 and 24 Dec. Shared equally on 25 Dec.', amount: 50, start_day: '2026-12-18', end_day: '2026-12-24', pay_day: '2026-12-25', weighted: false, enabled: true, status: 'upcoming', fans: 0, entries: 0, my_entries: 0, my_projected: 0, my_paid: null, paid_total: 0, paid_fans: 0 },
      { id: 'newyear-2027', kind: 'newyear', title: '🎆 New Year reward', note: 'Log in at least once between 25 and 31 Dec. Shared equally on 1 Jan.', amount: 30, start_day: '2026-12-25', end_day: '2026-12-31', pay_day: '2027-01-01', weighted: false, enabled: true, status: 'upcoming', fans: 0, entries: 0, my_entries: 0, my_projected: 0, my_paid: null, paid_total: 0, paid_fans: 0 },
      { id: 'season-lb-s09', kind: 'leaderboard', title: '🏆 Season leaderboard prizes', note: 'Shared after the Season 09 final by final leaderboard rank.', amount: 200, start_day: null, end_day: null, pay_day: null, weighted: false, enabled: true, status: 'season', fans: 0, entries: 0, my_entries: 0, my_projected: 0, my_paid: null, paid_total: 0, paid_fans: 0 },
      { id: 'tpl-celebration', kind: 'template', title: 'Birthday & anniversary pool (each day)', note: '', amount: 50, enabled: true, status: 'template', fans: 0, entries: 0, my_entries: 0, my_projected: 0, paid_total: 0, paid_fans: 0 }]; },
    async poolFans() { return [{ name: 'Demo', entries: 3, paid: null }, { name: 'Sample', entries: 1, paid: 1.9607 }]; },
    async poolSet() { }, async poolAdd() { return 'x'; }, async paySeason() { return 0; },
    async rewardFeed() { return [{ name: 'Fahad', amount: 5, reason: 'win', at: new Date().toISOString() }, { name: 'Irfan', amount: 1.0415, reason: 'mining', at: new Date().toISOString() }, { name: 'Althaf', amount: 4.1666, reason: 'birthday', at: new Date().toISOString() }]; },
    async activity() { return { logins_today: 37, online_now: 6, eligible_today: 37, gold_today: 84.2917, active: [{ name: 'Fahad', days: 14 }, { name: 'Shibili', days: 13 }] }; },
    async notices() { return [{ id: 1, kind: 'update', title: '🚀 LCL Season 09 Major Updates', body: '✅ New Gold Mining System\n✅ Birthday Reward Pools', starts_at: new Date().toISOString(), unread: true, show: !sessionStorage.getItem('demo-n') }]; },
    async noticeMark() { sessionStorage.setItem('demo-n', '1'); }, async noticeAdd() { return 1; },
    async notifs() { return DN; }, async notifUnread() { return DN.filter(n => !n.read).length; },
    async notifMark(ids, a) { DN.forEach((n, i) => { if (!ids || ids.includes(n.id)) { if (a === 'read') n.read = true; if (a === 'unread') n.read = false; if (a === 'delete') DN.splice(i, 1); } }); },
    async notifPrefs() { return DP; }, async setNotifPrefs(p) { Object.assign(DP, p); return DP; },
    async pushSubscribe() { }, async pushUnsubscribe() { }, async pushKey() { return null; }, async myDevices() { return []; }, async pushTest() { DN.unshift({ id: Date.now(), category: 'website', title: '🔔 Notifications are working!', body: 'Demo test', url: 'account.html?tab=alerts', priority: 'high', created_at: new Date().toISOString(), read: false }); }, async pushFlush() { return { sent: 0, failed: 0 }; },
    async notifyAdmin() { return { totals: { created: DN.length }, deliveries: { ok: 0, failed: 0 }, scheduled: [], batches: [], recent_auto: [], fans: [{ id: 'demo', name: 'Demo Member', devices: 0 }] }; },
    async notifySend(x) { return x.at ? { scheduled: 1 } : { sent: 1 }; }, async notifyCancel() { }, async maintSet() { }, async maintCancel() { }, async notifTemplates() { return []; },
    async surveyMine() { return null; }, async surveySubmit() { }, async surveyAll() { return []; },
    async coinsBoard() { return Object.entries(wal).sort((a, b) => b[1].coins - a[1].coins).map(([u, w]) => ({ name: (users.find(x => x.id === u)?.full_name || 'Member').split(' ')[0], coins: w.coins, is_me: u === me().id })); },
    async unsettled() { return []; },
    async settle() { return 0; },
    async joinChallenge(code) { await wait(); const c = ct.find(x => x.code === code.toUpperCase()); if (!c) throw new Error('That challenge code was not found.'); if (!gf.some(r => r.user_id === me().id && r.match_id === c.match_id)) throw new Error('Save your team for this match first. Challenges close when the match starts.'); if (!c.users.includes(me().id)) { if (c.users.length >= c.size) throw new Error('This challenge is already full.'); if (c.fee) coin(me().id, -c.fee, 'challenge'); c.users.push(me().id); } return c.match_id; },
    async challengeInfo(code) { const c = ct.find(x => x.code === code.toUpperCase()); return c ? { match_id: c.match_id, size: c.size, fee: c.fee || 0, filled: c.users.length, creator: (users.find(u => u.id === c.by)?.full_name || 'Member').split(' ')[0] } : null; },
    async myContests() { return ct.filter(c => c.users.includes(me().id)).flatMap(c => c.users.map(u => ({ contest_id: c.id, match_id: c.match_id, size: c.size, code: c.code, is_private: !!c.code, fee: c.fee || 0, settled: false, no: ct.filter(x => x.match_id === c.match_id && x.size === c.size && !!x.code === !!c.code && x.id <= c.id).length, team_no: (c.teams || {})[u] || 1, who: u, name: (users.find(x => x.id === u)?.full_name || 'Member').split(' ')[0], is_me: u === me().id, members: c.users.length }))); },
    async gamesFantasy() { return gf.filter(r => { const m = matches.find(x => x.match_id === r.match_id); return m && Date.now() >= Date.parse(m.starts_at); }).map(r => ({ ...r, who: r.user_id, name: (users.find(u => u.id === r.user_id)?.full_name || 'Member').split(' ')[0], is_me: r.user_id === me().id })); },
    async siteData() { const r = await fetch('data/league.json').catch(() => null); if (!r || !r.ok) throw new Error('The site data file isn’t available in this preview — this works on the live site.'); return r.json(); }
  };
}

// ================================================================ idle auto-logout
const Idle = {
  ms: () => Math.max(5, +CFG.idleMinutes || 30) * 60e3, iv: null, warn: null, last: Date.now(),
  mark() { const n = Date.now(); if (n - Idle.last < 4000 && !Idle.warn) return; Idle.last = n; ls.set('lcl.auth.active', String(n)); if (Idle.warn) { Idle.warn.remove(); Idle.warn = null; } },
  lastActive() { return Math.max(Idle.last, +(ls.get('lcl.auth.active') || 0)); },
  start() {
    this.stop();
    if (REM.on()) return true; // "Remember me" — no idle sign-out on this device
    const prev = +(ls.get('lcl.auth.active') || 0);
    if (prev && Date.now() - prev > this.ms()) { signOut(false, `You were signed out after ${CFG.idleMinutes} minutes without activity.`); return false; }
    this.last = 0; this.mark();
    ['pointerdown', 'keydown', 'scroll', 'touchstart', 'mousemove', 'visibilitychange'].forEach(e => addEventListener(e, this.mark, { passive: true }));
    this.iv = setInterval(() => {
      const rem = this.ms() - (Date.now() - this.lastActive());
      if (rem <= 0) { this.stop(); signOut(false, `You were signed out after ${CFG.idleMinutes} minutes without activity.`); }
      else if (rem <= 60e3) {
        if (!this.warn) { this.warn = document.createElement('div'); this.warn.className = 'modal'; this.warn.innerHTML = `<div class="glass" role="alertdialog"><h4>Still there?</h4><p class="muted">For your security you’ll be signed out soon.</p><div class="ring" data-left></div><div class="row"><button class="btn gold" type="button">Keep me signed in</button></div></div>`; this.warn.querySelector('button').onclick = () => { Idle.last = 0; Idle.mark(); }; document.body.appendChild(this.warn); }
        $('[data-left]', this.warn).textContent = Math.ceil(rem / 1000) + 's';
      }
    }, 1000);
    return true;
  },
  stop() { clearInterval(this.iv); this.iv = null; if (this.warn) { this.warn.remove(); this.warn = null; } ['pointerdown', 'keydown', 'scroll', 'touchstart', 'mousemove', 'visibilitychange'].forEach(e => removeEventListener(e, this.mark)); }
};

// ================================================================ app state + boot
let api; const S = { session: null, profile: null, photo: null, tab: null, recovery: false, entering: false, cache: {} };
const sitelink = `<a class="sitelink" href="${esc(CFG.siteUrl)}">${ICON.back} Back to LCL site</a>`;

async function boot() {
  const dots = $('#dots'); for (let i = 0; i < 22; i++) { const d = document.createElement('i'); d.style.left = Math.random() * 100 + '%'; d.style.animationDuration = 9 + Math.random() * 12 + 's'; d.style.animationDelay = -Math.random() * 20 + 's'; dots.appendChild(d); }
  try { api = CFG.url && CFG.anonKey ? await liveApi() : demoApi(); }
  catch (e) { app.innerHTML = `<div class="auth"><div class="card glass in"><p class="err on">Couldn’t load the sign-in service. Check your connection and refresh.</p></div></div>`; return; }
  if (api.mode === 'demo') { const b = document.createElement('div'); b.className = 'demo'; b.textContent = 'DEMO MODE · not connected · nothing is saved'; document.body.appendChild(b); }
  if (/type=recovery/.test(BOOT_HASH)) S.recovery = true;
  const hashErr = /error_description=([^&]+)/.exec(BOOT_HASH);
  if (hashErr) { history.replaceState(null, '', location.pathname); return renderAuth(/otp_expired|expired/i.test(BOOT_HASH) ? 'forgot' : 'login', { msg: /otp_expired|expired/i.test(BOOT_HASH) ? 'This link has expired or was already used. Enter your email to get a new one.' : decodeURIComponent(hashErr[1].replace(/\+/g, ' ')) }); }
  // Email links (reset password / confirm email) carry ?token_hash=...&type=... — verify them here.
  // This works even when the link opens in another browser or phone (e.g. inside Gmail).
  const qs = new URLSearchParams(BOOT_SEARCH), th = qs.get('token_hash'), ty = qs.get('type');
  let linkMsg = '';
  if (th && ty && api.verifyLink) {
    if (ty === 'recovery') S.recovery = true;
    try { await api.verifyLink(th, ty); }
    catch (e) { S.recovery = false; linkMsg = ty === 'recovery' ? 'This reset link has expired or was already used. Enter your email to get a new one.' : 'This confirmation link has expired or was already used. Try signing in, or register again.'; }
    history.replaceState(null, '', location.pathname);
    if (linkMsg) return renderAuth(ty === 'recovery' ? 'forgot' : 'login', { msg: linkMsg });
    if (ty !== 'recovery') toast('Email confirmed — welcome to LCL!', 'ok');
  }
  // older-style links (?code=...) after asking for a reset on this device
  if (/[?&]code=/.test(BOOT_SEARCH) && Date.now() - +(ls.get('lcl.recoverAt') || 0) < 3600e3) S.recovery = true;
  api.onAuth((ev) => {
    if (ev === 'PASSWORD_RECOVERY') { S.recovery = true; renderAuth('reset'); return; }
    if (ev === 'SIGNED_OUT') { S.session = S.profile = null; Idle.stop(); return; }
    if (ev === 'SIGNED_IN' && !S.profile && !S.recovery) enter();
  });
  S.session = await api.session();
  if (S.recovery) return renderAuth('reset');
  if (S.session) enter(); else renderAuth(location.hash === '#register' ? 'register' : 'login');
}

async function enter() {
  if (S.entering) return; S.entering = true;
  try {
    S.session = await api.session(); if (!S.session) return renderAuth('login');
    app.innerHTML = `<div class="auth"><div class="card glass in" style="text-align:center"><div class="brand"><img src="${LOGO}" alt="LCL"></div><p class="muted">Loading your account…</p></div></div>`;
    let p = null; try { p = await api.profile(); } catch (e) { toast(e.message, 'err'); }
    if (!p) { await api.logout(); return renderAuth('login', { msg: 'Your account isn’t ready yet. Please try again in a moment.' }); }
    if (p.blocked) { await api.logout(); return renderAuth('login', { msg: 'This account is blocked. Please contact the LCL admin.' }); }
    S.profile = p; S.photo = await api.photoUrl(p.photo_path).catch(() => null);
    if (!p.mobile) return renderAuth('complete');
    if (!Idle.start()) return;
    if (p.role === 'admin') syncFixtures(true).then(() => settleGold()).catch(() => { });
    { const pend = ls.get('lcl.join'); if (pend) { S.tab = 'fantasy'; setTimeout(() => joinByCode(pend), 300); } }
    api.touch().catch(() => { });
    renderDash();
    refreshWallet(true);
  } finally { S.entering = false; }
}
async function signOut(global, msg) {
  Idle.stop(); if (S.rt) { S.rt(); S.rt = null; } S.profile = null; S.cache = {};
  try { await api.logout(global); } catch (_) { }
  renderAuth('login', msg ? { msg } : {});
}

// ================================================================ auth screens
function renderAuth(view, opt = {}) {
  const top = (title, sub) => `<div class="brand"><img src="${LOGO}" alt="LCL"><h1>${title}</h1><p>${sub}</p></div>`;
  const seg = r => `<div class="seg${r ? ' r' : ''}" role="tablist"><span class="pill"></span><button type="button" role="tab" class="${r ? '' : 'on'}" data-act="go" data-v="login" aria-selected="${!r}">Sign in</button><button type="button" role="tab" class="${r ? 'on' : ''}" data-act="go" data-v="register" aria-selected="${r}">Register</button></div>`;
  const note = opt.msg ? `<div class="okmsg" style="${/block|signed out|isn’t ready|expired/.test(opt.msg) ? 'background:rgba(251,191,36,.1);border-color:rgba(251,191,36,.4);color:#fde68a' : ''}">${esc(opt.msg)}</div>` : '';
  const google = CFG.google ? `<div class="or">OR</div><button type="button" class="btn g wide" data-act="google">${ICON.g} Continue with Google</button>` : '';
  let body = '';
  if (view === 'login') body = `${top('Welcome back, legend', 'Sign in to vote, build your fantasy XI and more')}${seg(false)}${note}
    <form data-form="login" novalidate><p class="err" role="alert"></p>${mobileField('mobile', '')}${pwField('password', 'Password')}
    <div class="links"><label class="check" style="min-height:0;margin:0" title="Untick on a shared phone or computer: you’ll be signed out when the browser closes or after ${esc(CFG.idleMinutes)} minutes idle"><input type="checkbox" name="remember" ${REM.on() ? 'checked' : ''}> <span class="small">Remember me</span></label><button type="button" class="lnk" data-act="go" data-v="forgot">Forgot password?</button></div>
    <button class="btn gold wide">Sign in</button></form>${google}
    ${api.mode === 'demo' ? `<p class="faint small" style="margin:16px 0 0;text-align:center">Demo logins (password <b>${api.PW}</b>):<br><button class="lnk" data-act="demo" data-v="+971500000001">Admin</button> · <button class="lnk" data-act="demo" data-v="+971500000002">Team owner</button> · <button class="lnk" data-act="demo" data-v="+971500000003">User</button></p>` : ''}`;
  if (view === 'register') body = `${top('Join the league', 'Create your free LCL account')}${seg(true)}
    <form data-form="register" novalidate><p class="err" role="alert"></p>
    <label class="fld"><span>Full name</span><input name="full_name" autocomplete="name" required minlength="2" maxlength="80" placeholder="As known in LCL"></label>
    ${mobileField('mobile', '')}
    <label class="fld"><span>Email <span class="faint">(optional)</span></span><input name="email" type="email" autocomplete="email" maxlength="254" placeholder="you@example.com — you can skip this"></label>
    ${pwField('password', 'Password', { meter: true, auto: 'new-password' })}${pwField('confirm', 'Confirm password', { auto: 'new-password' })}
    <p class="faint small" style="margin:-4px 0 16px">You sign in with your <b>mobile number</b> and password. Email is optional — add one only if you want to reset your password by email. Your details stay private.</p>
    <button class="btn gold wide">Create account</button></form>${google}`;
  if (view === 'forgot') body = `${top('Reset password', 'We’ll email you a secure link to set a new password')}${note}
    <form data-form="forgot" novalidate><p class="err" role="alert"></p><label class="fld"><span>Email on your account</span><input name="email" type="email" autocomplete="email" required></label>
    <button class="btn gold wide">Send reset link</button></form><p class="faint small" style="margin:12px 0 0">No email on your account? Message an LCL admin with your mobile number — they can give you a new password.</p><button class="lnk back" data-act="go" data-v="login">← Back to sign in</button>`;
  if (view === 'sent') body = `${top('Check your inbox', '')}<div class="okmsg">${esc(opt.msg || 'If that email is on an LCL account, a reset link is on its way. It expires in 1 hour.')}</div><button class="btn wide" data-act="go" data-v="login">Back to sign in</button>`;
  if (view === 'confirm') body = `${top('Almost there', '')}<div class="okmsg">We sent a confirmation link to <b>${esc(opt.email)}</b>. Open it to activate your account, then sign in with your mobile number.</div><button class="btn gold wide" data-act="go" data-v="login">Go to sign in</button>`;
  if (view === 'reset') body = `${top('New password', 'Choose a strong password you don’t use elsewhere')}
    <form data-form="reset" novalidate><p class="err" role="alert"></p>${pwField('password', 'New password', { meter: true, auto: 'new-password' })}${pwField('confirm', 'Confirm new password', { auto: 'new-password' })}
    <button class="btn gold wide">Save new password</button></form>`;
  if (view === 'complete') body = `${top('One last step', 'Add your mobile number to finish setting up')}
    <form data-form="complete" novalidate><p class="err" role="alert"></p>
    <label class="fld"><span>Full name</span><input name="full_name" required minlength="2" maxlength="80" value="${esc(S.profile?.full_name)}"></label>${mobileField('mobile', '')}
    <button class="btn gold wide">Continue</button></form><button class="lnk back" data-act="logout">Use a different account</button>`;
  app.innerHTML = `${sitelink}<div class="auth"><div class="card glass in">${body}</div></div>`;
  const f = $('input:not([type=hidden])', app); if (f && view !== 'login') f.focus({ preventScroll: true });
}

async function onAuthForm(name, form, btn) {
  const v = n => (form[n]?.value || '').trim();
  const mob = () => normMobile(form.mobile_cc?.value, form.mobile?.value);
  try {
    if (name === 'login') {
      const m = mob(); if (!m) return showErr(form, 'Please enter a valid mobile number (pick the right country).');
      if (!form.password.value) return showErr(form, 'Please enter your password.');
      REM.set(form.remember ? form.remember.checked : true);
      busy(btn, true); await api.loginMobile(m, form.password.value); return;
    }
    if (name === 'register') {
      const full = v('full_name'), m = mob(), email = v('email').toLowerCase(), p = form.password.value;
      if (full.length < 2) return showErr(form, 'Please enter your full name.');
      if (!m) return showErr(form, 'Please enter a valid mobile number (pick the right country).');
      if (email && !okEmail(email)) return showErr(form, 'That email doesn’t look right — fix it, or leave it empty.');
      const c = pwCheck(p, { mobile: m }); if (!c.ok) return showErr(form, c.bad || 'Password needs 8+ characters with uppercase, lowercase, a number and a symbol.');
      if (p !== form.confirm.value) return showErr(form, 'The two passwords don’t match.');
      busy(btn, true); const r = await api.register({ full_name: full, mobile: m, email, password: p });
      if (r.confirm && email) renderAuth('confirm', { email });
      else if (r.confirm) { busy(btn, true); try { await api.loginMobile(m, p); } catch (_) { renderAuth('login', { msg: 'Account created. Sign in with your mobile number and password.' }); } }
      return;
    }
    if (name === 'forgot') {
      const email = v('email').toLowerCase(); if (!okEmail(email)) return showErr(form, 'Please enter a valid email address.');
      busy(btn, true); await api.forgot(email); renderAuth('sent'); return;
    }
    if (name === 'reset') {
      const p = form.password.value, c = pwCheck(p);
      if (!c.ok) return showErr(form, c.bad || 'Password needs 8+ characters with uppercase, lowercase, a number and a symbol.');
      if (p !== form.confirm.value) return showErr(form, 'The two passwords don’t match.');
      busy(btn, true); await api.setPassword(p); S.recovery = false; ls.set('lcl.recoverAt', '0'); history.replaceState(null, '', location.pathname);
      toast('Password updated. You’re signed in.', 'ok'); enter(); return;
    }
    if (name === 'complete') {
      const m = mob(), full = v('full_name');
      if (full.length < 2) return showErr(form, 'Please enter your full name.');
      if (!m) return showErr(form, 'Please enter a valid mobile number (pick the right country).');
      busy(btn, true); S.profile = await api.updateProfile({ full_name: full, mobile: m }); enter(); return;
    }
  } catch (e) { showErr(form, e.message); } finally { busy(btn, false); }
}

// ================================================================ dashboard shell
function tabsFor(role) {
  const t = [['home', 'Home'], ['predict', 'Predictions'], ['fantasy', 'Fantasy'], ['board', 'Leaderboard'], ['rewards', '🎁 Rewards'], ['top4', 'Top 4 pick'], ['alerts', '🔔 Alerts'], ['profile', 'Profile'], ['security', 'Security']];
  if (role === 'team_owner' || role === 'admin') t.splice(0, 0, ['team', role === 'admin' ? 'Teams' : 'My Team'], ['votes', 'Votes']);
  if (role === 'admin') t.splice(0, 0, ['users', 'Users'], ['approvals', 'Approvals'], ['matches', 'Matches'], ['notify', '📣 Notify'], ['stats', 'Statistics'], ['log', 'Activity log']);
  return t;
}
function mqRun(root) {
  $$('.mq', root || document).forEach(e => { const i = e.firstElementChild; if (!i) return; const d = i.scrollWidth - e.clientWidth;
    if (d > 2) { e.classList.add('run'); e.style.setProperty('--d', -(d + 6) + 'px'); e.style.setProperty('--t', Math.max(5, d / 18 + 3).toFixed(1) + 's'); } else e.classList.remove('run'); });
}
new MutationObserver(() => { clearTimeout(mqRun.t); mqRun.t = setTimeout(() => mqRun(), 150); }).observe(document.documentElement, { childList: true, subtree: true });
addEventListener('resize', () => mqRun());
function renderDash() {
  const p = S.profile, tabs = tabsFor(p.role);
  if (!S.tab && /^#top4/.test(location.hash)) S.tab = 'top4';
  { const q = new URLSearchParams(BOOT_SEARCH); if (!S.tab && q.get('tab')) S.tab = q.get('tab'); if (q.get('survey') && !S.svAsk) { S.svAsk = 1; setTimeout(() => { if (surveyOpen()) openSurvey(); }, 1500); } }
  if (!S.tab || !tabs.some(t => t[0] === S.tab)) S.tab = 'home';
  const firstUser = tabs.findIndex(t => t[0] === 'predict');
  app.innerHTML = `<header class="top"><a class="logo" href="${esc(CFG.siteUrl)}" title="Back to LCL site"><img src="${LOGO}" alt=""><b>LCL <em>Account</em></b></a>
    <button type="button" class="coinchip" ${S.wallet ? '' : 'hidden'} data-act="coins" title="Your gold coins, diamonds and next free coin"><span class="cc-row">🪙 <b data-coins>${S.wallet ? c4(S.wallet.coins) : '–'}</b><i class="cc-sep"></i>💎 <b data-dia>${S.wallet ? S.wallet.diamonds || 0 : 0}</b></span><span class="cc-t" data-bonus>⛏ --</span><i class="cc-p" aria-hidden="true"><i data-bonusbar></i></i></button><button type="button" class="bell" data-act="notices" title="Notifications">🔔<i data-nc hidden></i></button><div class="who"><span class="chip ${p.role}">${esc(roleName(p.role))}${p.team ? ' · ' + esc(p.team) : ''}</span><span class="nm">${esc(p.full_name)}</span>${avatar(S.photo, p.full_name)}</div>
    <button class="btn sm" data-act="logout" title="Sign out">Sign out</button></header>
    <nav class="tabs" role="tablist">${tabs.map((t, i) => `${i === firstUser && i ? '<span class="sep"></span>' : ''}<button role="tab" data-act="tab" data-v="${t[0]}" class="${t[0] === S.tab ? 'on' : ''}" aria-selected="${t[0] === S.tab}">${t[1]}</button>`).join('')}</nav>
    <div class="ticker" hidden><div class="tk-in" data-ticker></div></div>
    <main id="view"></main>`;
  showTab(); tickerLoad(); noticeCount(); rtStart(); pushSync();
}
async function showTab() {
  $$('.tabs button').forEach(b => { const on = b.dataset.v === S.tab; b.classList.toggle('on', on); b.setAttribute('aria-selected', on); if (on) b.scrollIntoView({ inline: 'nearest', block: 'nearest' }); });
  const v = $('#view'); if (!v) return;
  v.innerHTML = `<div class="skel" style="margin-top:12px"></div>`;
  const tab = S.tab;
  try {
    const html = await VIEWS[tab]();
    if (S.tab !== tab) return;
    v.innerHTML = `<div class="in">${html}</div>`;
    AFTER[tab]?.();
  } catch (e) { if (S.tab === tab) v.innerHTML = `<div class="sec glass in"><p class="err on">${esc(e.message)}</p><button class="btn" data-act="tab" data-v="${tab}">Try again</button></div>`; }
}
const hero = (t, s) => `<section class="hero glass">${avatar(S.photo, S.profile.full_name)}<div><h2>${t}</h2><p>${s}</p></div></section>`;

// ================================================================ views
const VIEWS = {}, AFTER = {};

// ================================================================ premium home (fan dashboard)
// Only real data is shown as numbers. Anything not yet tracked is labelled "Not live yet" or "—".
const FLAG = { '+971': '🇦🇪', '+91': '🇮🇳', '+966': '🇸🇦', '+974': '🇶🇦', '+968': '🇴🇲', '+973': '🇧🇭', '+965': '🇰🇼', '+92': '🇵🇰', '+94': '🇱🇰', '+880': '🇧🇩', '+977': '🇳🇵', '+44': '🇬🇧', '+1': '🇺🇸', '+61': '🇦🇺' };
const NOTIF = [['match', 'Match alerts', 'Toss, start and result updates'], ['auction', 'Auction alerts', 'Bids, sold and unsold players'], ['voting', 'Voting results', 'When a vote closes'], ['fixtures', 'Fixture announcements', 'New matches and schedule changes'], ['trophy', 'Trophy ceremony updates', 'Awards and ceremony news']];
const prefsGet = (k, d) => { try { return JSON.parse(ls.get(k) || 'null') ?? d; } catch (_) { return d; } };
const followed = () => prefsGet('lcl.follow', []);
const notifPrefs = () => prefsGet('lcl.notif', {});
const reduceMotion = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
const lclId = p => 'LCL-' + String(p.id || '').replace(/-/g, '').slice(0, 8).toUpperCase();
const pad2 = n => String(Math.max(0, n)).padStart(2, '0');
const NA = '<span class="v na">Not live</span>';
const statCard = (ic, val, label) => `<div class="pcard stat"><span class="ic" aria-hidden="true">${ic}</span>${val == null ? NA : `<div class="v" data-count="${val}">0</div>`}<div class="l">${esc(label)}</div></div>`;
const kv = rows => rows.map(([k, v]) => `<div class="kvl"><span>${k}</span><span>${v}</span></div>`).join('');
const bar = pct => `<div class="bar"><i data-w="${Math.max(0, Math.min(100, pct))}"></i></div>`;

VIEWS.home = async () => {
  const p = S.profile;
  const sess = await api.session().catch(() => null);
  const [ms, mine, tl, fset, players] = await Promise.all([
    api.matches(), api.myVotes(), api.tally(), api.fantasySettings().catch(() => ({ open: false })), api.players().catch(() => [])
  ]);
  const season = (fset && fset.season) || 'S09';
  let GS = null; try { GS = await gamesState(true); } catch (_) { }
  const myFM = GS ? Object.values(GS.FM) : [], myPR = GS ? Object.values(GS.P) : [];
  const gT = GS ? seasonTotals() : { pred: [], fan: [] }, meP = gT.pred.find(r => r.me), meF = gT.fan.find(r => r.me);
  const rankP = meP ? gT.pred.indexOf(meP) + 1 : 0, rankF = meF ? gT.fan.indexOf(meF) + 1 : 0;
  const myF = myFM.length ? myFM : null;
  let capHits = 0, capN = 0; if (GS) myFM.forEach(r => { const res = GS.ix.result[r.match_id]; if (!res) return; capN++; const pts = res.points, top = Math.max(...r.players.map(id => pts[id] || 0)); if ((pts[r.captain] || 0) === top && top > 0) capHits++; });
  const now = Date.now();
  const my = Object.fromEntries(mine.map(v => [v.match_id, v.pick]));
  const T = {}; tl.forEach(r => { (T[r.match_id] = T[r.match_id] || {})[r.pick] = +r.votes; });
  const upcoming = ms.filter(m => Date.parse(m.starts_at) > now).sort((a, b) => Date.parse(a.starts_at) - Date.parse(b.starts_at));
  const next = upcoming[0];
  const openVote = ms.filter(m => m.open && Date.parse(m.starts_at) > now).slice(0, 6);
  const done = ms.filter(m => m.result && my[m.match_id]);
  const correct = GS ? myPR.filter(r => { const res = GS.ix.result[r.match_id]; return res && res.winner === r.pick; }).length : done.filter(m => my[m.match_id] === m.result).length;
  const votes = GS ? myPR.length : Object.keys(my).length;
  const earliest = ms.length ? Math.min(...ms.map(m => Date.parse(m.starts_at))) : null;
  const joined = Date.parse(p.created_at);
  const cc = splitMobile(p.mobile)[0];
  const country = (COUNTRIES.find(c => c[0] === cc) || [])[1] || '—';
  const flag = FLAG[cc] || '🏳️';
  const verifiedEmail = !!(sess && sess.user && sess.user.email_confirmed_at);
  const teamList = [...new Set(players.map(x => x.team).filter(Boolean))];
  const fol = followed(), np = notifPrefs();
  const earned = {
    voting: votes >= 5,
    early: earliest != null && joined < earliest,
    fantasy: !!myF
  };
  const ACH = [
    ['fantasy', '🧠', 'Fantasy Expert', 'Create a match fantasy team', earned.fantasy],
    ['auction', '🔨', 'Auction Guru', 'Unlocks with auction activity', false],
    ['voting', '🗳️', 'Voting Legend', 'Cast 5 or more votes', earned.voting],
    ['veteran', '🎖️', 'LCL Veteran', 'Unlocks after a second season', false],
    ['champion', '🏆', 'Champion Supporter', 'Back a championship winner', false],
    ['early', '🌅', 'Early Bird User', 'Join before the first match', earned.early]
  ];
  const cdCard = next ? `<section class="banner wide2" style="grid-column:1/-1">
      <div class="k">Next LCL match · ${esc(fmtDT(next.starts_at))}</div>
      <h2>${esc(next.team_a)} <span style="color:var(--gold)">vs</span> ${esc(next.team_b)}</h2>
      <div class="cd" data-until="${esc(next.starts_at)}">
        <div><b data-u="d">--</b><small>Days</small></div><div><b data-u="h">--</b><small>Hours</small></div>
        <div><b data-u="m">--</b><small>Min</small></div><div><b data-u="s">--</b><small>Sec</small></div></div>
      ${GS && GS.ms.some(x => x.match_id === next.match_id) ? `<div class="nx-act"><button type="button" class="btn ${GS.P[next.match_id] ? '' : 'gold'}" data-act="tab" data-v="predict">🎯 ${GS.P[next.match_id] ? 'Prediction saved ✓ · edit' : 'Predict this match'}</button>
        <button type="button" class="btn ${GS.FM[next.match_id] ? '' : 'gold'}" data-act="fxopen" data-v="${esc(next.match_id)}">⭐ ${GS.FM[next.match_id] ? 'Team saved ✓ · edit' : 'Pick your fantasy team'}</button></div>` : ''}</section>`
    : `<section class="banner wide2" style="grid-column:1/-1"><div class="k">Next LCL match</div><h2>Fixtures announced soon</h2></section>`;

  const voteCard = m => {
    const t = T[m.match_id] || {}, total = (t[m.team_a] || 0) + (t[m.team_b] || 0);
    const pc = k => total ? Math.round((t[k] || 0) / total * 100) : 0;
    const open = m.open && Date.parse(m.starts_at) > now;
    const pick = my[m.match_id];
    return `<div class="vcard"><div class="muted small" style="margin-bottom:10px">${esc(fmtDT(m.starts_at))} · ${open ? '<span style="color:var(--gold)">Voting open</span>' : 'Voting closed'}</div>
      <div class="vrow">${[m.team_a, m.team_b].map(k => `<button class="vbtn ${pick === k ? 'on' : ''}" data-act="vote" data-m="${esc(m.match_id)}" data-v="${esc(k)}" ${open ? '' : 'disabled'}>${esc(k)}<span class="pc">${pc(k)}% of votes</span></button>`).join('')}</div>
      ${pick ? `<div class="disabled-note">Your pick: <b style="color:var(--gold)">${esc(pick)}</b>${open ? ' · you can change it until the match starts' : ''}</div>` : ''}</div>`;
  };
  const soonCats = ['Best Batsman', 'Best Bowler', 'Best Captain', 'Most Popular Player', 'Team Of The Season'];

  return `
  <section class="phero in" style="margin:6px 0 16px">
    <div class="avwrap"><span class="ring"></span>${avatar(S.photo, p.full_name)}</div>
    <div style="min-width:0">
      <h1 class="name">${esc(p.full_name)}</h1>
      <div class="lclid">${esc(lclId(p))}</div>
      <div class="badges">
        ${realEmail(p.email) ? `<span class="bdg ${verifiedEmail ? 'green' : 'dim'}">${verifiedEmail ? '✔ Email verified' : 'Email not verified'}</span>` : ''}
        <span class="bdg gold">✔ Mobile on file</span>
        <span class="bdg">${flag} ${esc(country)}</span>
        <span class="bdg">${p.team ? '🛡️ ' + esc(p.team) : '🛡️ No team yet'}</span>
        <span class="chip ${p.role}">${esc(roleName(p.role))}</span>
      </div>
    </div>
    <div class="hero-actions">
      <button class="btn sm gold" data-act="tab" data-v="profile">Edit profile</button>
      <button class="btn sm" data-act="tab" data-v="security">Change password</button>
      <button class="btn sm red" data-act="logout">Log out</button>
    </div>
  </section>

  <div class="dash-grid">
    ${cdCard}
    <section class="banner" style="grid-column:1/-1;background:linear-gradient(110deg,rgba(255,215,0,.14),#0E1A40 60%)">
      <div class="k">Current season</div><h2>LCL ${esc(season)}</h2>
      <p class="muted small" style="margin:6px 0 0">${fset && fset.open ? 'Fantasy entries are open.' : 'Predictions and match fantasy are open for every S09 match.'}</p>
    </section>
  </div>

  <h3 class="sec-title" style="font:800 22px/1 var(--disp);letter-spacing:.04em;text-transform:uppercase;margin:24px 0 12px">LCL statistics</h3>
  <div class="dash-grid three" style="grid-template-columns:repeat(2,minmax(0,1fr))">
    ${statCard('🗓️', null, 'Seasons participated')}
    ${statCard('🏏', votes, 'Matches voted')}
    ${statCard('✅', correct, 'Correct picks')}
    ${statCard('🧢', myFM.length, 'Fantasy teams created')}
    ${statCard('🏃', null, 'Runs')}
    ${statCard('🎯', null, 'Wickets')}
  </div>
  <p class="faint small" style="margin:8px 2px 0">Runs, wickets, strike rate, economy and awards appear after your player profile is linked by an LCL admin.</p>

  <div class="dash-grid two" style="margin-top:20px">
    <section class="pcard"><h3>Profile details</h3><p class="sub">Only you and LCL admins can see your mobile number and email.</p>
      ${kv([['Full name', esc(p.full_name)], ['Mobile', esc(fmtMobile(p.mobile))], ['Email', esc(realEmail(p.email) || 'Not added')], ['Country', `${flag} ${esc(country)}`], ['Joined', esc(new Date(p.created_at).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' }))], ['Last active', p.last_seen ? esc(fmtDT(p.last_seen)) : 'Not recorded yet']])}
      <div class="row" style="margin-top:14px"><button class="btn sm gold" data-act="tab" data-v="profile">Edit profile</button><button class="btn sm" data-act="tab" data-v="security">Change password</button></div>
    </section>

    <section class="pcard"><h3>Security center</h3><p class="sub">Your account protection at a glance.</p>
      ${kv([
        ['Email verification', !realEmail(p.email) ? '<span class="faint">No email added</span>' : verifiedEmail ? '<span style="color:#bbf7d0">Verified</span>' : '<span style="color:var(--amber)">Not verified</span>'],
        ['Mobile number', p.mobile ? '<span style="color:#bbf7d0">On file</span>' : '<span style="color:var(--amber)">Missing</span>'],
        ['Mobile OTP', '<span class="faint">Not enabled yet</span>'],
        ['Last login device', '<span class="faint">Not recorded yet</span>'],
        ['Password strength', '<span class="faint">Checked when you set a password</span>'],
        ['Two-factor sign-in', '<span class="faint">Coming soon</span>']
      ])}
    </section>

    <section class="pcard"><h3>Match fantasy</h3><p class="sub">Pick 6 players before each S09 match. Points are added the day after.</p>
      ${kv([
        ['Teams created', `${myFM.length}`],
        ['Season rank', rankF ? `#${rankF} of ${gT.fan.length}` : '<span class="faint">After your first scored match</span>'],
        ['Total fantasy points', meF ? `${Math.round(meF.pts * 10) / 10}` : '<span class="faint">0</span>'],
        ['Best match points', meF ? `${meF.best}` : '<span class="faint">—</span>'],
        ['Captain was your top scorer', capN ? `${capHits} of ${capN} matches` : '<span class="faint">—</span>']
      ])}
      <div class="row" style="margin-top:14px"><button class="btn sm gold" data-act="tab" data-v="fantasy">${myFM.length ? 'Open fantasy' : 'Pick your 6'}</button></div>
    </section>

    <section class="pcard"><h3>Auction activity <span class="tag soon">Not live</span></h3><p class="sub">Auction tracking opens with the next auction.</p>
      ${kv([
        ['Players followed', '<span class="faint">—</span>'],
        ['Favourite teams', `${fol.length}`],
        ['Auction prediction points', '<span class="faint">Not live</span>'],
        ['Prediction ranking', '<span class="faint">—</span>']
      ])}
      <p class="disabled-note">Auction is not live right now.</p>
    </section>
  </div>

  <section class="pcard wide2" style="margin-top:20px"><h3>Voting center <span class="tag live">${openVote.length ? 'Live' : 'No open votes'}</span></h3>
    <p class="sub">Vote once per match. Percentages update as votes come in.</p>
    ${openVote.length ? `<div class="dash-grid two">${openVote.map(voteCard).join('')}</div>` : `<div class="empty" style="padding:18px"><b>No open votes right now</b>Match votes appear here when voting opens.</div>`}
    <h3 style="margin-top:22px;font-size:18px">Season awards</h3>
    <div class="dash-grid three" style="grid-template-columns:repeat(auto-fill,minmax(200px,1fr))">
      ${soonCats.map(c => `<div class="vcard"><b>${esc(c)}</b><p class="disabled-note" style="margin-top:6px">Not open yet</p></div>`).join('')}
    </div>
  </section>

  <section class="pcard wide2" style="margin-top:20px"><h3>Achievements</h3><p class="sub">Earned from your real activity. Locked badges show what unlocks them.</p>
    <div class="ach">${ACH.map(([k, ic, t, d, on]) => `<div class="${on ? 'earned' : ''}"><div class="medal">${ic}</div><b>${esc(t)}</b><small>${on ? 'Earned' : esc(d)}</small></div>`).join('')}</div>
  </section>

  <div class="dash-grid two" style="margin-top:20px">
    <section class="pcard"><h3>Wallet &amp; rewards</h3><p class="sub">Points are not active yet. Nothing here can be redeemed.</p>
      ${kv([['Reward points', '<span class="faint">Not active yet</span>'], ['Votes cast', `${votes}`], ['Correct predictions', `${correct}`], ['Prediction points', meP ? `${meP.pts}${rankP ? ` · rank #${rankP}` : ''}` : '<span class="faint">0</span>']])}
      <button class="btn wide" style="margin-top:14px" disabled>Redeem rewards · opens later</button>
    </section>

    <section class="pcard"><h3>🔔 Notifications</h3><p class="sub">Match, fantasy, prediction and reward alerts on your phone — even when LCL is closed.</p>
      ${kv([['This device', PUSH.supported() && PUSH.perm() === 'granted' && ls.get('lcl.pushEp') ? '✅ On' : PUSH.ios && !PUSH.standalone() ? 'Install the app first' : 'Off']])}
      <button class="btn gold wide" style="margin-top:14px" data-act="tab" data-v="alerts">Open notification settings</button>
    </section>
  </div>

  <section class="pcard wide2" style="margin-top:20px"><h3>My teams</h3><p class="sub">Follow a team to keep up with it. Follows are saved on this device.</p>
    ${teamList.length ? `<div class="tlist">${teamList.map(t => { const on = fol.includes(t); return `<div class="tbadge ${on ? 'on' : ''}"><span class="crest">${esc(initials(t))}</span><div style="min-width:0"><b>${esc(t)}</b><small>${on ? 'Following' : 'Not followed'}</small></div>
      <button class="btn" data-act="follow" data-v="${esc(t)}">${on ? 'Unfollow' : 'Follow'}</button></div>`; }).join('')}</div>` : `<div class="empty" style="padding:18px"><b>No teams yet</b>Teams appear here once the squads are published.</div>`}
    <p class="faint small" style="margin:12px 0 0"><a href="https://lcl-league.github.io/lcl-league/">View team stats on the LCL website →</a></p>
  </section>

  <div class="dash-grid two" style="margin-top:20px">
    <section class="pcard"><h3>Trophy showcase</h3><p class="sub">Your LCL trophies appear here.</p>
      <div class="trophies"><div class="trophy"><div class="t">🏆</div><b>Championships</b><small>Not won yet</small></div><div class="trophy"><div class="t">⭐</div><b>MVP awards</b><small>Not won yet</small></div></div>
    </section>
    <section class="pcard"><h3>Activity timeline</h3><p class="sub">Your recent LCL activity.</p>
      <ol class="tl">
        ${mine.slice(0, 6).map(v => { const m = ms.find(x => x.match_id === v.match_id); return `<li>Picked <b>${esc(v.pick)}</b><small>${m ? esc(`${m.team_a} vs ${m.team_b}`) : 'LCL match'}</small></li>`; }).join('')}
        <li>Joined LCL<small>${esc(fmtDT(p.created_at))}</small></li>
      </ol>
    </section>
  </div>

  <section class="pcard wide2" style="margin-top:20px"><h3>Latest news</h3><p class="sub">Match reports and league news are published on the LCL site.</p>
    <a class="btn" href="https://lcl-league.github.io/lcl-league/#news">Read the latest LCL news →</a></section>

  <section class="pcard wide2" style="margin-top:20px"><h3>Settings</h3><p class="sub">Saved on this device.</p>
    <div class="dash-grid two">
      <div>
        <label class="srow"><span>Dark mode</span><input type="checkbox" checked disabled aria-label="Dark mode (always on)"></label>
        <label class="srow"><span>Language</span><select class="inp" disabled style="width:auto;min-height:36px;padding:0 10px"><option>English</option></select></label>
        <label class="srow"><span>Privacy</span><span class="faint small">Mobile and email are private</span></label>
      </div>
      <div style="display:flex;flex-direction:column;justify-content:flex-end;gap:10px">
        <button class="btn" data-act="delinfo">Account deletion</button>
        <p class="faint small" style="margin:0">Deleting an account is permanent. Contact the LCL admin to start it.</p>
      </div>
    </div>
  </section>
  ${p.role === 'admin' || p.role === 'team_owner' ? `<p class="faint small" style="margin:18px 0 0;text-align:center">Admin and team tools are in the tabs above.</p>` : ''}`;
};
AFTER.home = () => {
  (async () => { const act = await api.activity().catch(() => null), feed = await api.rewardFeed().catch(() => []), box = $('#view .in'); if (!act || !box || S.tab !== 'home') return;
    const d = document.createElement('section'); d.className = 'sec glass'; d.innerHTML = `<h3>📊 Fan activity</h3><div class="rw-stats"><div><b>${act.logins_today}</b><span>Today’s logins</span></div><div><b>${act.online_now}</b><span>Online now</span></div><div><b>${act.eligible_today}</b><span>Eligible reward users</span></div><div><b>🪙${c4(act.gold_today)}</b><span>Gold distributed today</span></div></div>${feed.length ? `<p class="small" style="margin-top:8px">🏅 Recent winners: ${feed.slice(0, 5).map(f => `<b>${esc(f.name)}</b> +${c4(f.amount)}`).join(' · ')}</p>` : ''}${(act.active || []).length ? `<p class="faint small">Most active fans: ${act.active.map(a => esc(a.name)).join(' · ')}</p>` : ''}<button type="button" class="btn sm" data-act="tab" data-v="rewards">🎁 Rewards & upcoming pools</button>`;
    box.insertBefore(d, box.children[1] || null); })();
  if (S.cache.cdTimer) clearInterval(S.cache.cdTimer);
  $$('[data-count]').forEach(el => {
    const to = +el.dataset.count;
    if (reduceMotion()) { el.textContent = to.toLocaleString('en-GB'); return; }
    const t0 = performance.now(), dur = 1100;
    const step = t => { const k = Math.min(1, (t - t0) / dur), e = 1 - Math.pow(1 - k, 3); el.textContent = Math.round(to * e).toLocaleString('en-GB'); if (k < 1) requestAnimationFrame(step); };
    requestAnimationFrame(step);
  });
  $$('.pcard .bar i').forEach(i => requestAnimationFrame(() => { i.style.width = i.dataset.w + '%'; }));
  const cd = $('.cd[data-until]');
  if (cd) {
    const until = Date.parse(cd.dataset.until);
    const tick = () => {
      if (!document.body.contains(cd)) { clearInterval(S.cache.cdTimer); return; }
      const d = Math.max(0, until - Date.now());
      const set = (k, v) => { const x = cd.querySelector(`[data-u="${k}"]`); if (x) x.textContent = pad2(v); };
      set('d', Math.floor(d / 864e5)); set('h', Math.floor(d % 864e5 / 36e5)); set('m', Math.floor(d % 36e5 / 6e4)); set('s', Math.floor(d % 6e4 / 1e3));
    };
    tick(); S.cache.cdTimer = setInterval(tick, 1000);
  }
};

// ---- Predictions (everyone)
VIEWS._predictOld = async () => {
  const [ms, mine, tl] = await Promise.all([api.matches(), api.myVotes(), api.tally()]);
  S.cache.ms = ms;
  const my = Object.fromEntries(mine.map(v => [v.match_id, v.pick]));
  const T = {}; tl.forEach(r => { (T[r.match_id] = T[r.match_id] || {})[r.pick] = +r.votes; });
  const done = ms.filter(m => m.result && my[m.match_id]), right = done.filter(m => my[m.match_id] === m.result).length;
  const first = S.profile.full_name.split(' ')[0];
  const cards = ms.map(m => matchCard(m, my[m.match_id], T[m.match_id] || {})).join('');
  return hero(`Hi ${esc(first)}`, done.length ? `Prediction record: <b style="color:var(--gold)">${right}/${done.length}</b> correct` : 'Pick the winner before each match starts — voting locks at the first ball.') +
    (ms.length ? `<div class="grid">${cards}</div>` : `<div class="sec glass empty"><b>No matches open yet</b>Upcoming fixtures will appear here when voting opens.</div>`);
};
function matchCard(m, mine, t, readOnly = false) {
  const open = m.open && Date.now() < lockAt(m) && !readOnly;
  const total = (t[m.team_a] || 0) + (t[m.team_b] || 0);
  const pc = k => total ? Math.round((t[k] || 0) / total * 100) : 0;
  const showPc = !!mine || !open;
  const side = k => `<button class="pick${mine === k ? ' me' : ''}${m.result === k ? ' win' : ''}" ${open ? `data-act="vote" data-m="${esc(m.match_id)}" data-v="${esc(k)}"` : 'disabled'} aria-pressed="${mine === k}">${esc(k)}${showPc ? `<span class="pc">${pc(k)}% · ${t[k] || 0} votes</span><i class="bar" style="width:${pc(k)}%"></i>` : ''}</button>`;
  const state = m.result ? `<span>Result in</span>` : open ? `<span class="live">● ${left(lockAt(m) - Date.now())}</span>` : `<span>Voting closed</span>`;
  return `<article class="match glass"><div class="meta"><span>${esc(m.title || 'Match')} · ${fmtDT(m.starts_at)}</span>${state}</div>
    <div class="vs">${side(m.team_a)}<span class="x">VS</span>${side(m.team_b)}</div>
    ${m.result ? `<p class="res">${esc(m.result)} won${mine ? mine === m.result ? ' — <b style="color:var(--green)">you called it!</b>' : ' — better luck next time' : ''}</p>` : !mine && open ? `<p class="res faint">Tap a team to vote · you can change until the start</p>` : ''}</article>`;
}

// ================================================================ S09 games: predictions + per-match fantasy + leaderboard
// Squads, fixtures, results and fantasy points all come from the website (data/s09.json).
// Supabase only stores each member's picks; scoring is worked out here from the site's scorecards.
let G = null;
const GR = () => G.feed.rules;
async function loadFeed() {
  if (S.cache.feed && Date.now() - S.cache.feedAt < 5 * 60e3) return S.cache.feed;
  const f = await api.feed(); S.cache.feed = f; S.cache.feedAt = Date.now();
  if (api.seedFromFeed) api.seedFromFeed(f);
  return f;
}
function feedIndex(feed) {
  const team = {}, player = {}, result = {};
  feed.teams.forEach(t => { team[t.name] = t; t.players.forEach(p => { player[p.id] = { ...p, team: t.name, code: t.code }; }); });
  feed.results.forEach(r => r.ids.forEach(id => { result[id] = r; }));
  return { team, player, result };
}
const pname = id => (G.ix.player[id] || {}).name || (id ? id.replace(/\b\w/g, c => c.toUpperCase()) : '—');
const tcode = name => (G.ix.team[name] || {}).code || name;
function predPoints(row, r) {
  if (!row || !r) return null; const R = GR().predict, out = { total: 0, parts: [] };
  const add = (ok, pts, label) => { if (ok) { out.total += pts; out.parts.push(`${label} +${pts}`); } };
  add(r.winner && row.pick === r.winner, R.winner, 'Winner');
  add(r.potm && row.potm === r.potm, R.potm, 'Player of the Match');
  add(row.top_bat && r.top_bat.includes(row.top_bat), R.top_bat, 'Top run scorer');
  add(row.top_bowl && r.top_bowl.includes(row.top_bowl), R.top_bowl, 'Top wicket taker');
  return out;
}
// team shape per match: before 6 Dec 2026 → 6 players, max 4 from one team; from 6 Dec → playing 6/10/11 + 2 subs, at least 40% from each team
function fxRule(m) {
  const R = GR().fantasy;
  if (!m || Date.parse(m.starts_at) < GOLD_FROM) return { size: R.size, subs: 0, maxOne: R.max_one_team, minEach: 0, total: R.size };
  const fx = (G && G.fxById[m.match_id]) || {}, fm = String(fx.format || fx.type || '');
  const size = +m.playing > 6 ? +m.playing : +fx.playing || (/T10/i.test(fm) ? 10 : /T20|ODI|Test/i.test(fm) ? 11 : R.size);
  const total = size + 2, minEach = Math.floor(total * 0.4);
  return { size, subs: 2, maxOne: total - minEach, minEach, total };
}
// points: a starter who didn't play is replaced by Sub 1, then Sub 2 (if they played); subs score 1x, never C/VC
function fantasyPoints(row, r) {
  if (!row || !r) return null; const R = GR().fantasy, played = id => r.points[id] != null;
  const bench = (row.subs || []).filter(played), each = [], used = new Set(), tm = id => (G.ix && G.ix.player[id] || {}).team;
  // a starter who didn't play is replaced only by a sub from the SAME team (Team A sub for Team A player)
  const bySide = Date.parse(String(r.date || '').slice(0, 16) + ':00+05:30') >= FLEX_FROM, subFor = id => bench.find(x => !used.has(x) && (!bySide || !tm(id) || !tm(x) || tm(x) === tm(id)));
  row.players.forEach(id => {
    const s = played(id) ? null : subFor(id);
    if (!s) { const base = r.points[id] || 0, m = id === row.captain ? R.captain : id === row.vice ? R.vice : 1; each.push({ id, base, m, pts: Math.round(base * m * 10) / 10 }); }
    else { used.add(s); const base = r.points[s] || 0; each.push({ id: s, base, m: 1, pts: Math.round(base * 10) / 10, for: id }); }
  });
  return { total: Math.round(each.reduce((a, x) => a + x.pts, 0) * 10) / 10, each };
}
function rulesHtml(kind) {
  const R = GR();
  if (kind === 'predict') { const p = R.predict; return `Correct winner <b>${p.winner}</b> · Player of the Match <b>${p.potm}</b> · Top run scorer <b>${p.top_bat}</b> · Top wicket taker <b>${p.top_bowl}</b> points. Ties for top scorer or wickets: everyone tied counts. <b>Points are added the day after each match</b>, when the scorecard is uploaded.`; }
  const f = R.fantasy;
  return `<b>${f.run}</b> per run · +${f.four} per four · +${f.six} per six · +${f.r25} for 25+ runs or +${f.r50} for 50+ · <b>${f.wicket}</b> per wicket · +${f.w3} for 3+ wickets · <b>${f.play}</b> for playing.
    Minus points: duck ${f.duck} · strike rate under ${f.sr_below} (${f.sr_min_balls}+ balls) ${f.sr_pen} · economy ${f.econ.map(([l, p]) => `${l}+ ${p}`).join(', ')} (${f.econ_min_balls}+ balls).
    Captain ${f.captain}× · vice-captain ${f.vice}×. <b>From 6 Dec:</b> pick ${f.size} players + 2 subs (8 in all), at least 3 from each team. If one of your ${f.size} doesn’t play, the sub <b>from the same team</b> comes in and scores — a Team A sub only replaces a Team A player, a Team B sub only a Team B player (subs can’t be C/VC). International: T10 = 10 + 2 subs, T20/ODI/Test = 11 + 2 subs. Matches before 6 Dec: ${f.size} players, at most ${f.max_one_team} from one team. <b>Points are added the day after each match</b>, when the scorecard is uploaded.`;
}
async function gamesState(withBoards) {
  const feed = await loadFeed();
  let [ms, mineP, mineF, tl, gp, gf] = await Promise.all([api.matches(), api.myPredictions(), api.myFantasyMatches(), api.tally().catch(() => []),
    withBoards ? api.gamesPredictions().catch(() => []) : [], withBoards ? api.gamesFantasy().catch(() => []) : []]);
  const ix = feedIndex(feed), AL = feed.aliases || {};
  // picks saved under an old player name still count after a name fix
  const pid = id => !id || ix.player[id] ? id : AL[id] || id;
  const fixP = r => ({ ...r, potm: pid(r.potm), top_bat: pid(r.top_bat), top_bowl: pid(r.top_bowl) });
  const fixF = r => ({ ...r, players: r.players.map(pid), subs: (r.subs || []).map(pid), captain: pid(r.captain), vice: pid(r.vice) });
  mineP = mineP.map(fixP); mineF = mineF.map(fixF); gp = gp.map(fixP); gf = gf.map(fixF);
  const fxById = Object.fromEntries(feed.fixtures.map(f => [f.id, f]));
  const s9 = ms.filter(m => (fxById[m.match_id] || ix.result[m.match_id]) && realMatch(m));
  const T = {}; tl.forEach(r => { (T[r.match_id] = T[r.match_id] || {})[r.pick] = +r.votes; });
  const ctRows = withBoards ? await api.myContests().catch(() => []) : [];
  G = { ct: ctRows, fixF, feed, ix, ms: s9, fxById, P: Object.fromEntries(mineP.map(r => [r.match_id, r])), FM: {}, FMS: {}, T, gp, gf, draft: G?.draft || {} };
  mineF.sort((a, b) => (a.team_no || 1) - (b.team_no || 1)).forEach(r => { r.team_no = r.team_no || 1; (G.FMS[r.match_id] = G.FMS[r.match_id] || []).push(r); if (!G.FM[r.match_id]) G.FM[r.match_id] = r; });
  G.gf.forEach(r => { r.team_no = r.team_no || 1; });
  return G;
}
// my best-scoring team of a match (for season points), or null
function myBest(mid) { const r = G.ix.result[mid], ts = G.FMS[mid] || []; if (!r || !ts.length) return null; return ts.map(t => ({ t, p: fantasyPoints(t, r) })).sort((a, b) => b.p.total - a.p.total)[0]; }
const tTag = n => n > 1 ? ` <span class="tno">T${n}</span>` : '';
// from 6 Dec 2026 (IST) teams, picks and contests lock 30 minutes before the scheduled start; earlier matches lock at the start
const GOLD_FROM = Date.parse('2026-12-06T00:00:00+05:30'), LOCK_EARLY = 30 * 60e3;
const lockAt = m => { const t = Date.parse(m.starts_at); return t >= GOLD_FROM ? t - LOCK_EARLY : t; };
const lockTxt = m => new Date(lockAt(m)).toLocaleString([], { weekday: 'short', hour: 'numeric', minute: '2-digit' });
const isOpen = m => m.open && Date.now() < lockAt(m);
const PH_TEAM = /winner|loser|table\s*\d|\b\d+(st|nd|rd|th)\b|\btbd\b/i;
const realMatch = m => !PH_TEAM.test(m.team_a + ' ' + m.team_b);
const squadOf = m => [m.team_a, m.team_b].map(t => G.ix.team[t]).filter(Boolean);
function playerOptions(m, sel, empty) {
  return `<option value="">${empty}</option>` + squadOf(m).map(t => `<optgroup label="${esc(tcase(t.name))}">${t.players.map(p => `<option value="${esc(p.id)}" ${sel === p.id ? 'selected' : ''}>${esc(p.name)}${p.src === 'auction' ? ' (yet to play)' : ''}</option>`).join('')}</optgroup>`).join('');
}
function seasonTotals() {
  const pred = {}, fan = {};
  const bump = (o, r, pts) => { const x = o[r.who] = o[r.who] || { who: r.who, name: r.name, me: r.is_me, pts: 0, n: 0, best: 0 }; x.pts += pts; x.n++; x.best = Math.max(x.best, pts); };
  G.gp.forEach(r => { const res = G.ix.result[r.match_id]; if (res) bump(pred, r, predPoints(r, res).total); });
  const bestF = {}; G.gf.forEach(r => { const res = G.ix.result[r.match_id]; if (!res) return; const k = r.who + '|' + r.match_id, p = fantasyPoints(r, res).total; if (!bestF[k] || p > bestF[k].p) bestF[k] = { r, p }; });
  Object.values(bestF).forEach(({ r, p }) => bump(fan, r, p));
  const rank = o => Object.values(o).sort((a, b) => b.pts - a.pts || b.best - a.best);
  return { pred: rank(pred), fan: rank(fan) };
}

// ---- Predictions
VIEWS.predict = async () => {
  await gamesState(true);
  const open = G.ms.filter(isOpen).sort((a, b) => a.starts_at.localeCompare(b.starts_at));
  const past = G.ms.filter(m => !isOpen(m)).sort((a, b) => b.starts_at.localeCompare(a.starts_at));
  let mine = 0, n = 0; past.forEach(m => { const p = predPoints(G.P[m.match_id], G.ix.result[m.match_id]); if (p) { mine += p.total; n++; } });
  return hero('Match predictions · ' + esc(G.feed.season), n ? `Your points: <b style="color:var(--gold)">${mine}</b> from ${n} match${n === 1 ? '' : 'es'}` : 'Pick the winner, Player of the Match, top run scorer and top wicket taker. Picks lock at the start of each match.') +
    `<section class="sec glass"><p class="small muted" style="margin:0">${rulesHtml('predict')}</p></section>` +
    (open.length ? `<h3 class="gh">Open now</h3><div class="grid">${open.map(predCard).join('')}</div>` : `<div class="sec glass empty"><b>No matches open right now</b>The next S09 fixtures open here automatically from the website schedule.</div>`) +
    (past.length ? `<h3 class="gh">Played</h3><div class="grid">${past.map(predPast).join('')}</div>` : '');
};
function predCard(m) {
  const mine = G.P[m.match_id] || {}, d = G.draft[m.match_id] || (G.draft[m.match_id] = { pick: mine.pick || '', potm: mine.potm || '', top_bat: mine.top_bat || '', top_bowl: mine.top_bowl || '' });
  const t = G.T[m.match_id] || {}, total = (t[m.team_a] || 0) + (t[m.team_b] || 0), pc = k => total ? Math.round((t[k] || 0) / total * 100) : 0;
  const side = k => `<button class="pick${d.pick === k ? ' me' : ''}" data-act="gpick" data-m="${esc(m.match_id)}" data-v="${esc(k)}" aria-pressed="${d.pick === k}">${esc(tcase(k))}${mine.pick ? `<span class="pc">${pc(k)}% of fans</span><i class="bar" style="width:${pc(k)}%"></i>` : ''}</button>`;
  const sel = (f, label) => `<label class="fld gsel"><span>${label}</span><select data-g="${f}" data-m="${esc(m.match_id)}">${playerOptions(m, d[f], 'Choose a player')}</select></label>`;
  const dirty = ['pick', 'potm', 'top_bat', 'top_bowl'].some(k => (d[k] || '') !== (mine[k] || ''));
  const fx = G.fxById[m.match_id];
  return `<article class="match glass"><div class="meta"><span>${esc(fx ? fx.title : m.title || 'Match')} · ${fmtDT(m.starts_at)}</span><span class="live">● locks in ${left(lockAt(m) - Date.now())}</span></div>
    <div class="vs">${side(m.team_a)}<span class="x">VS</span>${side(m.team_b)}</div>
    <div class="gsels">${sel('potm', 'Player of the Match')}${sel('top_bat', 'Top run scorer')}${sel('top_bowl', 'Top wicket taker')}</div>
    <div class="row" style="justify-content:space-between;margin-top:10px"><span class="faint small">${mine.pick ? `Saved — you can change it until ${esc(lockTxt(m))}` : 'Not saved yet'} · 👥 everyone’s picks show when the match starts</span>
    <button class="btn gold sm" data-act="gsave" data-m="${esc(m.match_id)}" ${d.pick && dirty ? '' : 'disabled'}>${mine.pick ? 'Update picks' : 'Save picks'}</button></div></article>`;
}
function predPast(m) {
  const mine = G.P[m.match_id], r = G.ix.result[m.match_id], pts = predPoints(mine, r);
  const line = (label, v, ok) => `<div class="kvl"><span>${label}</span><span>${v ? esc(v) : '<span class="faint">—</span>'}${ok == null ? '' : ok ? ' <b style="color:var(--green)">✓</b>' : ' <span class="faint">✗</span>'}</span></div>`;
  return `<article class="match glass"><div class="meta"><span>${esc(tcode(m.team_a))} v ${esc(tcode(m.team_b))} · ${fmtDT(m.starts_at)}</span><span>${r ? 'Result in' : 'Result coming soon'}</span></div>
    ${r ? `<p class="res">${esc(r.text || (r.winner ? tcase(r.winner) + ' won' : 'No result'))}</p>` : '<p class="res faint">Scorecard is added the day after the match.</p>'}
    ${mine ? line('Your winner', tcase(mine.pick), r ? mine.pick === r.winner : null) + line('Player of the Match', mine.potm && pname(mine.potm), r ? mine.potm === r.potm : null) + line('Top run scorer', mine.top_bat && pname(mine.top_bat), r ? r.top_bat.includes(mine.top_bat) : null) + line('Top wicket taker', mine.top_bowl && pname(mine.top_bowl), r ? r.top_bowl.includes(mine.top_bowl) : null)
      : '<p class="faint small">You didn’t predict this match.</p>'}
    ${r ? `<p class="small muted" style="margin:8px 0 0">Actual: POTM ${esc(pname(r.potm))} · top scorer ${esc(r.top_bat.map(pname).join(', ') || '—')} · top wickets ${esc(r.top_bowl.map(pname).join(', ') || '—')}</p>` : ''}
    ${pts ? `<p class="res"><b style="color:var(--gold)">${pts.total} points</b>${pts.parts.length ? ` <span class="faint small">(${esc(pts.parts.join(', '))})</span>` : ''}</p>` : ''}${fansPicks(m, r)}</article>`;
}
// everyone's picks for a match (shared by the database once the match has started)
function fansPicks(m, r) {
  const rows = (G.gp || []).filter(x => x.match_id === m.match_id && x.pick);
  if (!rows.length) return Date.now() < Date.parse(m.starts_at) ? '<p class="faint small" style="margin:8px 0 0">👥 Everyone’s picks show here when the match starts.</p>' : '';
  const cnt = k => rows.filter(x => x.pick === k).length, pc = k => Math.round(cnt(k) / rows.length * 100);
  const top = f => { const c = {}; rows.forEach(x => { if (x[f]) c[x[f]] = (c[x[f]] || 0) + 1; }); const b = Object.entries(c).sort((p, q) => q[1] - p[1])[0]; return b ? `${esc(pname(b[0]))} <span class="faint">(${b[1]})</span>` : '—'; };
  const ok = (v, good) => v ? `${esc(v)}${r ? (good ? ' <b style="color:var(--green)">✓</b>' : ' <span class="faint">✗</span>') : ''}` : '<span class="faint">—</span>';
  const list = rows.map(x => ({ x, p: r ? predPoints(x, r).total : null })).sort((a, b) => (b.p || 0) - (a.p || 0) || (b.x.is_me ? 1 : 0) - (a.x.is_me ? 1 : 0) || String(a.x.name).localeCompare(String(b.x.name)));
  return `<details class="fxg-more fp"><summary>👥 Everyone’s picks · ${rows.length} fan${rows.length === 1 ? '' : 's'}</summary>
    <div class="fp-split">${[m.team_a, m.team_b].map(k => `<div class="fp-s"><span>${esc(tcode(k))} <b>${pc(k)}%</b> <span class="faint small">(${cnt(k)})</span>${r && r.winner === k ? ' <b style="color:var(--green)">✓</b>' : ''}</span><i style="width:${pc(k)}%"></i></div>`).join('')}</div>
    <p class="small muted" style="margin:6px 0">Most picked · POTM ${top('potm')} · top scorer ${top('top_bat')} · top wickets ${top('top_bowl')}</p>
    <div class="fp-t"><table><thead><tr><th>Fan</th><th>Winner</th><th>POTM</th><th>Top bat</th><th>Top bowl</th>${r ? '<th>Pts</th>' : ''}</tr></thead><tbody>
    ${list.map(({ x, p }) => `<tr${x.is_me ? ' class="me"' : ''}><td>${mq(x.name || 'Member')}${x.is_me ? ' <span class="faint small">(you)</span>' : ''}</td><td>${ok(tcode(x.pick), r && x.pick === r.winner)}</td><td>${ok(x.potm && pname(x.potm), r && x.potm === r.potm)}</td><td>${ok(x.top_bat && pname(x.top_bat), r && r.top_bat.includes(x.top_bat))}</td><td>${ok(x.top_bowl && pname(x.top_bowl), r && r.top_bowl.includes(x.top_bowl))}</td>${r ? `<td><b>${p}</b></td>` : ''}</tr>`).join('')}
    </tbody></table></div></details>`;
}

// ---- Fantasy team on a cricket ground (players by role, C/VC, points)
let ROLE_C = null;
function roleOf(id) {
  if (!ROLE_C || ROLE_C.f !== G.feed) { const t = {}; G.feed.results.forEach(r => Object.entries(r.lines).forEach(([k, l]) => { const o = t[k] = t[k] || { b: 0, bb: 0 }; o.b += l.b || 0; o.bb += l.balls || 0; })); ROLE_C = { f: G.feed, t }; }
  const o = ROLE_C.t[id]; if (!o) return 'Batters';
  return o.bb >= 12 && o.b >= 8 ? 'All-rounders' : o.bb >= 12 ? 'Bowlers' : 'Batters';
}
function pitchHtml(m, row, pts, label) {
  const each = pts ? Object.fromEntries(pts.each.map(x => [x.id, x])) : {};
  const groups = ['Batters', 'All-rounders', 'Bowlers'].map(g => [g, row.players.filter(id => roleOf(id) === g)]).filter(([, l]) => l.length);
  const card = id => { const p = G.ix.player[id] || {}, side = p.team === m.team_a ? 'a' : 'b', e = each[id];
    const av = p.photo ? `<img src="${esc(p.photo)}" alt="" loading="lazy">` : `<span class="pi-ini">${esc((pname(id)[0] || '?').toUpperCase())}</span>`;
    const badge = id === row.captain ? '<i class="pi-b c">C</i>' : id === row.vice ? '<i class="pi-b vc">VC</i>' : '';
    return `<div class="pi"><div class="pi-av">${av}${badge}</div><b class="pi-n ${side}">${esc(pname(id))}</b><small>${e ? `${e.pts} Pts` : pts ? '0 Pts' : esc(p.code || '')}</small></div>`; };
  return `<div class="fxg" aria-label="Your fantasy team on the ground"><div class="fxg-top"><b>${esc(label || 'My team')}</b><span>${esc(tcode(m.team_a))} <i class="dot a"></i> v <i class="dot b"></i> ${esc(tcode(m.team_b))}</span></div>
    <div class="fxg-field"><span class="fxg-strip" aria-hidden="true"></span>${groups.map(([g, l]) => `<div class="fxg-row"><span class="fxg-lbl">${g}</span><div class="fxg-ps">${l.map(card).join('')}</div></div>`).join('')}</div>
    ${(row.subs || []).length ? `<div class="fxg-bench"><span class="fxg-lbl">Subs</span>${row.subs.map((id, i) => { const p = G.ix.player[id] || {}, e = each[id], av = p.photo ? `<img src="${esc(p.photo)}" alt="" loading="lazy">` : `<span class="pi-ini">${esc((pname(id)[0] || '?').toUpperCase())}</span>`;
      return `<div class="pi sub${e ? ' in' : ''}"><div class="pi-av">${av}<i class="pi-b s">S${i + 1}</i></div><b class="pi-n ${p.team === m.team_a ? 'a' : 'b'}">${esc(pname(id))}</b><small>${e ? `IN for ${esc(pname(e.for))} · ${e.pts} Pts` : pts ? 'Not needed' : esc(p.code || '')}</small></div>`; }).join('')}</div>` : ''}
    <div class="fxg-foot">${pts ? `<b>${pts.total}</b><span>Total points</span>` : `<b>${row.players.length + (row.subs || []).length}/${fxRule(m).total}</b><span>Players picked${row.captain ? '' : ' · choose C and VC'}</span>`}</div></div>`;
}

// ---- Fantasy (per match)
let FX = null;
const TCOL = { CSK: ['#f9cd05', '#1d3d8f'], DC: ['#17449b', '#ef1c25'], GT: ['#1b2133', '#c8a654'], KKR: ['#3a225d', '#d4af37'], LSG: ['#0057e2', '#f28b00'], MI: ['#004ba0', '#d1ab3e'], PBKS: ['#dd1f2d', '#c0c0c0'], RR: ['#ea1a85', '#254aa5'], RCB: ['#d11d1b', '#111111'], SRH: ['#f26522', '#111111'] };
const tBadge = name => { const c = tcode(name), k = TCOL[c] || ['#334', '#888']; return `<span class="fxc-logo" style="--c1:${k[0]};--c2:${k[1]}">${esc(c)}</span>`; };
function shortLeft(ms) { if (ms <= 0) return 'Locked'; const s = Math.floor(ms / 1000), d = Math.floor(s / 86400), h = Math.floor(s % 86400 / 3600), m = Math.floor(s % 3600 / 60), x = s % 60; return d ? `${d}d ${h}h` : h ? `${h}h ${String(m).padStart(2, '0')}m` : `${m}m ${String(x).padStart(2, '0')}s`; }
const hhmmss = ms => { const s = Math.max(0, Math.floor(ms / 1000)); return [Math.floor(s / 3600), Math.floor(s % 3600 / 60), s % 60].map(v => String(v).padStart(2, '0')); };
let FX_TICK = 0;
const istDay = t => { const f = d => new Date(d).toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' }); return f(t) === f(Date.now()) ? 'today’s' : f(t) === f(Date.now() + 864e5) ? 'tomorrow’s' : new Date(t).toLocaleDateString('en-GB', { timeZone: 'Asia/Kolkata', weekday: 'long' }) + '’s'; };
function fxCard(m) {
  const sv = G.FM[m.match_id], fx = G.fxById[m.match_id], t = lockAt(m), st = Date.parse(m.starts_at);
  return `<button type="button" class="fxc" data-act="fxopen" data-v="${esc(m.match_id)}" aria-label="${esc(tcode(m.team_a))} v ${esc(tcode(m.team_b))}: ${sv ? 'edit your team' : 'create your team'}">
    <div class="fxc-h"><span>LCL ${esc(G.feed.season)} · ${esc(fx ? fx.title : m.title || 'Match')}</span>${sv ? `<span class="fxc-ok">✓ ${(G.FMS[m.match_id] || []).length > 1 ? (G.FMS[m.match_id] || []).length + ' teams' : 'Team'} saved</span>` : ''}</div>
    <div class="fxc-b"><div class="fxc-t">${tBadge(m.team_a)}<b>${esc(tcode(m.team_a))}</b></div>
      <div class="fxc-m"><span class="fxc-cd" data-lock="${t}">${shortLeft(t - Date.now())}</span><small>${new Date(st).toLocaleString([], { weekday: 'short', hour: 'numeric', minute: '2-digit' })}${t < st ? ' start' : ''}</small></div>
      <div class="fxc-t r"><b>${esc(tcode(m.team_b))}</b>${tBadge(m.team_b)}</div></div>
    <div class="fxc-n"><span>${esc(tcase(m.team_a))}</span><span>${esc(tcase(m.team_b))}</span></div>
    <div class="fxc-f"><span class="fxc-go${sv ? ' ed' : ''}">${sv ? 'Edit team' : 'Create team'}</span>${sv ? `<span class="faint small">C: ${esc(pname(sv.captain))} · VC: ${esc(pname(sv.vice))}</span>` : `<span class="faint small">${fxRule(m).subs ? `Pick ${fxRule(m).size} + ${fxRule(m).subs} subs` : `Pick ${fxRule(m).size} players`}</span>`}</div></button>`;
}
VIEWS.fantasy = async () => {
  await gamesState(true);
  const open = G.ms.filter(isOpen).sort((a, b) => a.starts_at.localeCompare(b.starts_at));
  const past = G.ms.filter(m => !isOpen(m) && G.FM[m.match_id]).sort((a, b) => b.starts_at.localeCompare(a.starts_at));
  const want = S.cache.fxMid, mid = want && open.some(m => m.match_id === want) ? want : open[0]?.match_id;
  const building = S.cache.fxView === 'build' && !!mid;
  const TS = S.cache.fxTeam = S.cache.fxTeam || {}, tno = mid ? (TS[mid] || (G.FMS[mid] || [])[0]?.team_no || 1) : 1;
  const saved = mid ? (G.FMS[mid] || []).find(t => t.team_no === tno) || null : null;
  FX = mid ? { mid, team: tno, players: [...(saved?.players || [])], subs: [...(saved?.subs || [])], c: saved?.captain || '', vc: saved?.vice || '', saved } : null;
  let tot = 0; past.forEach(m => { const b = myBest(m.match_id); if (b) tot += b.p.total; });
  tot = Math.round(tot * 10) / 10;
  const fan = seasonTotals().fan, ri = fan.findIndex(r => r.me);
  const prev = +(ls.get('lcl.fxpts') || 0); ls.set('lcl.fxpts', String(tot));
  const fxh = `<section class="fxh glass"><div class="fxh-t"><span class="fxh-k">⭐ LCL ${esc(G.feed.season)} · Match Fantasy</span><b>${esc(S.profile.full_name.split(' ')[0])}’s contest</b></div>
    <div class="fxh-g"><div><small>Rank</small><b>${ri >= 0 ? '#' + (ri + 1) : '—'}</b><span>${fan.length ? `of ${fan.length}` : 'no scores yet'}</span></div>
    <div class="fxh-pts${tot > prev ? ' up' : ''}"><small>Season points</small><b data-from="${tot > prev ? prev : tot}" data-to="${tot}">${tot > prev ? prev : tot}</b><span>${past.length} match${past.length === 1 ? '' : 'es'}${tot > prev ? ` · +${Math.round((tot - prev) * 10) / 10} new` : ''}</span></div>
    <div><small>Captain</small><b id="fxh-c">—</b><span>2× points</span></div><div><small>Vice-captain</small><b id="fxh-vc">—</b><span>1.5× points</span></div>
    <div><small>Players left to pick</small><b id="fxh-rem">—</b><span id="fxh-m">${open.length ? '' : 'no match open'}</span></div></div></section>`;
  if (building) { const m = open.find(x => x.match_id === mid);
    return `<div class="fxb-bar"><button type="button" class="fxb-back" data-act="fxlist">← All upcoming matches</button><span>${tBadge(m.team_a)} ${esc(tcode(m.team_a))} v ${esc(tcode(m.team_b))} ${tBadge(m.team_b)}</span></div>` + fxh + `<div id="fxm"></div>`; }
  const nx = open[0], savedN = open.filter(m => G.FM[m.match_id]).length;
  const fxhL = fxh.replace(/<div><small>Captain<\/small>[\s\S]*<\/div><\/div><\/section>$/, `<div><small>Teams saved</small><b>${savedN}/${open.length}</b><span>open matches</span></div></div></section>`);
  const finN = G.ms.filter(m => !isOpen(m)).length, tab = ['fin', 'pts'].includes(S.cache.fxTab) ? S.cache.fxTab : 'up';
  const tabs = `<div class="fx-tabs" role="tablist"><button type="button" role="tab" class="${tab === 'up' ? 'on' : ''}" data-act="fxtab" data-v="up">📅 Upcoming <small>${open.length}</small></button><button type="button" role="tab" class="${tab === 'fin' ? 'on' : ''}" data-act="fxtab" data-v="fin">🏁 Finished <small>${finN}</small></button><button type="button" role="tab" class="${tab === 'pts' ? 'on' : ''}" data-act="fxtab" data-v="pts">📊 Points</button></div>`;
  if (tab === 'fin') return fxhL + tabs + await finishedHtml();
  if (tab === 'pts') return fxhL + tabs + pointsTableHtml();
  return fxhL + tabs + (nx ? `<div class="fxt" role="status"><span class="fxt-k">⏰ Next lock</span><b>${esc(tcode(nx.team_a))} v ${esc(tcode(nx.team_b))}</b><span class="fxt-cd" data-lockhms="${lockAt(nx)}">${hhmmss(lockAt(nx) - Date.now()).map((v, i) => `<i><b>${v}</b><small>${['Hrs', 'Min', 'Sec'][i]}</small></i>`).join('<em>:</em>')}</span></div>` : '') +
    (open.length ? `<h3 class="gh">Upcoming matches</h3><div class="fxc-list">${open.map(fxCard).join('')}</div>` : `<div class="sec glass empty"><b>No match open for fantasy right now</b>The next S09 fixtures open here automatically from the website schedule.</div>`) +
    `<details class="sec glass fxr"><summary>How points work</summary><p class="small muted" style="margin:8px 0 0">${rulesHtml('fantasy')}</p></details>` +
    (past.length ? `<h3 class="gh">Your past teams</h3><div class="grid">${past.map(m => (G.FMS[m.match_id] || [G.FM[m.match_id]]).map((t, i) => fxPast(m, t, i === 0)).join('')).join('')}</div>` : '');
  return fxh + `<section class="sec glass"><p class="small muted" style="margin:0">${rulesHtml('fantasy')}</p></section>` +
    (open.length ? `<section class="sec glass"><label class="fld" style="max-width:520px;margin:0"><span>Match</span><select data-fxm>${open.map(m => `<option value="${esc(m.match_id)}" ${m.match_id === mid ? 'selected' : ''}>${esc(tcode(m.team_a))} v ${esc(tcode(m.team_b))} · ${fmtDT(m.starts_at)}${G.FM[m.match_id] ? ' · team saved ✓' : ''}</option>`).join('')}</select></label></section><div id="fxm"></div>`
      : `<div class="sec glass empty"><b>No match open for fantasy right now</b>The next S09 fixtures open here automatically from the website schedule.</div>`) +
    (past.length ? `<h3 class="gh">Your past teams</h3><div class="grid">${past.map(m => (G.FMS[m.match_id] || [G.FM[m.match_id]]).map((t, i) => fxPast(m, t, i === 0)).join('')).join('')}</div>` : '');
};
AFTER.fantasy = () => {
  try { let h = 0; ['header.top', 'nav.tabs'].forEach(q => { const e = $(q); if (e && /sticky|fixed/.test(getComputedStyle(e).position)) h = Math.max(h, e.getBoundingClientRect().bottom); }); document.documentElement.style.setProperty('--stick', Math.round(h) + 'px'); } catch (_) { }
  if (FX && $('#fxm')) drawFX();
  clearInterval(FX_TICK); FX_TICK = setInterval(() => {
    if (S.tab !== 'fantasy') return clearInterval(FX_TICK);
    $$('[data-lock]').forEach(e => { e.textContent = shortLeft(+e.dataset.lock - Date.now()); });
    $$('[data-lockhms]').forEach(e => { const v = hhmmss(+e.dataset.lockhms - Date.now()); $$('i b', e).forEach((b, i) => { b.textContent = v[i]; }); });
  }, 1000);
  const b = $('.fxh-pts b'); if (b && +b.dataset.to > +b.dataset.from && !reduceMotion()) { const a = +b.dataset.from, z = +b.dataset.to, t0 = performance.now(); const step = t => { const k = Math.min(1, (t - t0) / 1200); b.textContent = Math.round((a + (z - a) * (1 - Math.pow(1 - k, 3))) * 10) / 10; if (k < 1) requestAnimationFrame(step); }; requestAnimationFrame(step); } else if (b) b.textContent = b.dataset.to;
};
function drawFX() {
  const el = $('#fxm'); if (!el || !FX) return;
  const keepCt = $('#fxct') && $('#fxct').innerHTML;
  const m = G.ms.find(x => x.match_id === FX.mid), R = fxRule(m), sq = squadOf(m);
  FX.subs = FX.subs || []; if (!R.subs) FX.subs = [];
  const all = [...FX.players, ...FX.subs], per = t => all.filter(id => G.ix.player[id]?.team === t.name).length;
  const short = sq.filter(t => per(t) < R.minEach), subTm = FX.subs.map(id => G.ix.player[id]?.team), sameSubs = FX.subs.length === 2 && subTm[0] === subTm[1];
  const ready = FX.players.length === R.size && FX.subs.length === R.subs && FX.c && FX.vc && FX.c !== FX.vc && !short.length && !sameSubs;
  const dirty = !FX.saved || JSON.stringify([...FX.players].sort()) !== JSON.stringify([...FX.saved.players].sort()) || JSON.stringify(FX.subs) !== JSON.stringify(FX.saved.subs || []) || FX.c !== FX.saved.captain || FX.vc !== FX.saved.vice;
  const need = R.size - FX.players.length, needS = R.subs - FX.subs.length;
  const hint = need > 0 ? `Pick ${need} more player${need === 1 ? '' : 's'}` : needS > 0 ? (FX.subs.length ? `Now pick Sub 2 from ${esc(tcode(sq.find(t => t.name !== subTm[0])?.name || ''))}` : `Now pick 2 subs (1 from each team)`) : sameSubs ? 'Subs must be from different teams' : short.length ? `Need at least ${R.minEach} from ${esc(tcode(short[0].name))}` : !FX.c && !FX.vc ? 'Tap C and VC next to 2 players' : !FX.c ? 'Tap C to choose a captain' : !FX.vc ? 'Tap VC to choose a vice-captain' : '';
  const hc = $('#fxh-c'), hv = $('#fxh-vc'), hr = $('#fxh-rem'), hm = $('#fxh-m');
  if (hc) hc.textContent = FX.c ? pname(FX.c) : 'Not chosen'; if (hv) hv.textContent = FX.vc ? pname(FX.vc) : 'Not chosen';
  if (hr) hr.textContent = String(R.total - all.length); if (hm) hm.textContent = `${tcode(m.team_a)} v ${tcode(m.team_b)}`;
  const recent = id => { const p = G.ix.player[id]; let last = null; G.feed.results.forEach(r => { if (r.points[id] != null && (r.a === p.team || r.b === p.team)) last = r.points[id]; }); return last; };
  const pt = FX.pt != null ? FX.pt : 0, building = all.length < R.total;
  // selection % (all fans' teams for this match; numbers only)
  const PS = PSTATS[FX.mid]; if (PS === undefined || PS === null) { PSTATS[FX.mid] = false; api.pickStats(FX.mid).then(rows => { const o = { n: 0 }; rows.forEach(r => { o[r.player] = r; o.n = r.teams; }); PSTATS[FX.mid] = o; if (FX && FX.mid === m.match_id && $('#fxm')) drawFX(); }).catch(() => { PSTATS[FX.mid] = { n: 0 }; }); }
  const pct = (id, k) => { const o = PSTATS[FX.mid]; if (!o || !o.n || !o[id]) return 0; return Math.round(o[id][k] / o.n * 100); };
  const selLine = id => { const o = PSTATS[FX.mid]; if (!o || !o.n) return ''; return `<span class="pl-sel">Sel <b>${pct(id, 'sel')}%</b> · C ${pct(id, 'cap')}% · VC ${pct(id, 'vc')}%</span>`; };
  // my teams for this match (up to 4)
  const mineT = G.FMS[FX.mid] || [], nos = mineT.map(t => t.team_no), canNew = nos.length < 4 && (!FX.saved || nos.includes(FX.team));
  const TEAMS = `<div class="fx-teams"><span class="fx-tl">My teams</span>${[...new Set([...nos, ...(FX.saved ? [] : [FX.team])])].sort().map(n => `<button type="button" class="${n === FX.team ? 'on' : ''}" data-act="fxteam" data-v="${n}">Team ${n}${nos.includes(n) ? '' : ' · new'}</button>`).join('')}${canNew ? `<button type="button" class="add" data-act="fxteam" data-v="new">+ New team</button>` : ''}${FX.saved && mineT.length > 1 ? `<button type="button" class="del" data-act="fxdelteam" data-v="${FX.team}">🗑 Delete Team ${FX.team}</button>` : ''}<span class="faint small">Up to 4 teams per match. Each contest plays one of your teams.</span></div>`;
  const BAR = TEAMS + `<div class="fbar glass"><span class="count">${all.length}<small>/${R.total}</small></span><span class="muted small">${hint ? `<b style="color:var(--gold)">${hint}</b>` : `C: ${esc(pname(FX.c))} · VC: ${esc(pname(FX.vc))}${R.subs ? ` · Subs: ${FX.subs.map(pname).map(esc).join(', ')}` : ''}`}</span><span class="sp"></span>
      <span class="live small">● locks in ${left(lockAt(m) - Date.now())}</span><button class="btn gold${ready ? '' : ' wait'}" data-act="fxsave" data-ready="${ready ? 1 : 0}" ${!ready || dirty ? '' : 'disabled'}>${FX.saved ? (dirty ? 'Update team' : 'Saved ✓') : 'Save team'}</button></div>`, YOUR = `<section class="sec glass"><h3>Your ${R.size}${R.subs ? ` + ${R.subs} subs` : ''}</h3><p>Tap C or VC to choose your captain (2×) and vice-captain (1.5×).${R.subs ? ` At least ${R.minEach} players from each team. If one of your ${R.size} doesn’t play, Sub 1 (then Sub 2) comes in automatically.` : ''}</p>${FX.saved ? `<p class="fx-edit">✏️ <b>To change your team:</b> tap <b>⇄ Swap</b> next to a player${R.subs ? ' or sub' : ''} and choose who comes in. Tap <b>C</b> / <b>VC</b> to change captain. Then tap <b>Update team</b>. Open until ${esc(lockTxt(G.ms.find(x => x.match_id === FX.mid) || { starts_at: new Date().toISOString() }))}.</p>` : ''}
      <div class="xi">${FX.players.length ? FX.players.map(id => `<span class="p">${esc(pname(id))} <span class="faint small">${esc(G.ix.player[id]?.code || '')}</span><button class="cv${FX.c === id ? ' on' : ''}" data-act="fxc" data-v="${esc(id)}" aria-label="Captain">C</button><button class="cv vc${FX.vc === id ? ' on' : ''}" data-act="fxvc" data-v="${esc(id)}" aria-label="Vice-captain">VC</button><button class="cv sw" data-act="fxswap" data-v="${esc(id)}" aria-label="Swap ${esc(pname(id))}">⇄ Swap</button></span>`).join('') : '<p class="faint">No players picked yet — tap players in the list above 👆</p>'}</div>
      ${R.subs ? `<h4 class="fx-subh">🔁 Subs <span class="faint small">1 from each team · come in if a starter doesn’t play</span></h4><div class="xi subs">${[0, 1].slice(0, R.subs).map(i => { const id = FX.subs[i];
        return id ? `<span class="p sub"><i class="sn">Sub ${i + 1}</i>${esc(pname(id))} <span class="faint small">${esc(G.ix.player[id]?.code || '')}</span>${i ? `<button class="cv" data-act="fxsubup" data-v="${esc(id)}" aria-label="Make Sub 1">↑ Sub 1</button>` : ''}<button class="cv" data-act="fxtostart" data-v="${esc(id)}" aria-label="Move into playing ${R.size}">▲ Play</button><button class="cv sw" data-act="fxswap" data-v="${esc(id)}" aria-label="Swap ${esc(pname(id))}">⇄ Swap</button></span>`
          : `<span class="p sub empty"><i class="sn">Sub ${i + 1}</i><span class="faint small">${FX.players.length < R.size ? `pick your ${R.size} first` : 'tap a player in the list'}</span></span>`; }).join('')}</div>` : ''}</section>`, PITCH = `${FX.players.length ? pitchHtml(m, { players: FX.players, subs: FX.subs, captain: FX.c, vice: FX.vc }, null, `${S.profile.full_name.split(' ')[0]}’s team${FX.saved && !dirty ? ' · saved ✓' : ''}`) : ''}`, SHARE = `${FX.saved && !dirty ? `<div class="row" style="justify-content:center;margin:-4px 0 14px;flex-direction:column;align-items:center;gap:6px"><a class="btn" target="_blank" rel="noopener" href="https://wa.me/?text=${encodeURIComponent(`🏏 I've created my team for ${istDay(m.starts_at)} LCL fantasy: ${tcode(m.team_a)} v ${tcode(m.team_b)} ⭐\nThink you can beat me? Come and make your team before ${new Date(lockAt(m)).toLocaleTimeString('en-US', { timeZone: 'Asia/Kolkata', hour: 'numeric', minute: '2-digit' })} IST 🔥\n\n👉 ${location.origin}/account`)}">📲 Challenge friends on WhatsApp</a><span class="faint small">Your players stay secret until the match starts.</span><span class="small" style="color:var(--gold)">✏️ Want changes? Tap a player to swap or pick a new C/VC, then <b>Update team</b> — open until ${esc(lockTxt(m))}.</span></div>` : ''}`, POOL = `<div class="fx-pool"><div class="pool-tabs" role="tablist">${sq.map((t, ix) => `<button type="button" role="tab" class="${ix === pt ? 'on' : ''}" data-act="fxpt" data-v="${ix}" aria-selected="${ix === pt}">${esc(tcode(t.name))} <small>${per(t)} picked</small></button>`).join('')}</div>
    <p class="pool-help">👇 Tap a player to add him${R.subs ? ` · first ${R.size} = playing, next ${R.subs} = subs` : ''}. Tap again to remove.</p>
    <div class="grid" style="grid-template-columns:repeat(auto-fit,minmax(280px,1fr))">${sq.map((t, ix) => `<section class="sec glass pool-t${ix === pt ? ' act' : ''}"><h3>${esc(tcase(t.name))} <span class="faint small">${per(t)} picked${R.subs ? ` · min ${R.minEach}, max ${R.maxOne}` : ` · max ${R.maxOne}`}</span></h3>
      <div class="pool">${t.players.map(p => { const on = FX.players.includes(p.id), sb = FX.subs.indexOf(p.id), lp = recent(p.id), blockS = R.subs && FX.players.length === R.size && FX.subs.length === 1 && sb < 0 && !on && G.ix.player[p.id]?.team === subTm[0];
        return `<button class="pl${on ? ' on' : ''}${sb >= 0 ? ' on sub' : ''}${blockS ? ' dim' : ''}" data-act="fxpick" data-v="${esc(p.id)}" aria-pressed="${on || sb >= 0}">${sb >= 0 ? `<i class="pl-s">S${sb + 1}</i>` : ''}${p.photo ? `<img class="av" src="${esc(p.photo)}" alt="" loading="lazy" style="width:34px;height:34px">` : ''}<b>${esc(p.name)}${p.captain ? ' <span class="chip admin" style="font-size:10px">C</span>' : ''}</b><span class="faint small">${p.src === 'auction' ? 'Yet to play in S09' : lp != null ? `Last match: ${lp} pts` : ''}</span>${selLine(p.id)}</button>`; }).join('')}</div></section>`).join('')}</div></div>`;
  el.innerHTML = building ? BAR + POOL + YOUR + PITCH + '<div id="fxct"></div>' : BAR + YOUR + PITCH + SHARE + '<div id="fxct"></div>' + '<h3 class="pool-h">Change players</h3>' + POOL;
  if (keepCt) $('#fxct').innerHTML = keepCt; else drawContests();
}
// ---- gold coins (virtual, free, no cash value): 10 on first sign-in, +1 every 10 hours, Gold challenges cost 1, winners get 2
async function refreshWallet(announce) {
  let w = null; try { w = await api.wallet(); } catch (_) { return null; }
  if (!w) return null; S.wallet = w; $$('[data-coins]').forEach(e => { e.textContent = c4(w.coins); }); $$('[data-dia]').forEach(e => { e.textContent = w.diamonds || 0; }); $$('.coinchip').forEach(e => { e.hidden = false; });
  if (announce !== false) { if (w.welcome) toast('🎁 Welcome! You got 10.0000 free gold coins for fantasy contests', 'ok');
    (async () => { try { await api.celebrate(); } catch (_) { } try { if (await api.claimPools()) { await refreshWallet(false); coinRain(); } } catch (_) { } await showGifts(); showNotices(); maybeSurvey(); pushPrompt(); })(); }
  bonusTick();
  return w;
}
// gifts from the LCL admin (birthday, anniversary...): shown once as a popup
const GIFT_SHOWN = new Set();
async function showGifts() {
  const uid = S.profile && S.profile.id; if (!uid || GIFT_SHOWN.has(uid)) return; GIFT_SHOWN.add(uid);
  let gs = []; try { gs = await api.myGifts(); } catch (_) { return; } if (!gs.length) return;
  const icon = k => k === 'birthday' ? '🎂' : k === 'anniversary' ? '💍' : '🎁';
  await modal(`<div class="gift">${gs.map(g => `<div class="gift-i"><div class="gift-e">${icon(g.kind)}</div><h4>${g.message && /^🎂 Today is|^💍 Today is/.test(g.message) ? '🎉 Celebration gift!' : /your share/.test(g.message || '') ? '🎁 Reward pool share!' : g.kind === 'birthday' ? 'Happy Birthday!' : g.kind === 'anniversary' ? 'Happy Anniversary!' : 'A gift for you!'}</h4>
    ${g.message ? `<p>${esc(g.message)}</p>` : ''}<div class="gift-c">+${c4(g.coins)} 🪙 gold coins</div></div>`).join('')}
    <p class="faint small">From the Legendary Cricket League family 🏏</p><button class="btn gold" data-v="ok">Thank you! 🙏</button></div>`);
  api.giftsSeen(gs.map(g => g.id)).catch(() => { });
}
// live login-bonus countdown (header chip + wallet card); 1 coin can be claimed 10 hours after the last claim
const BONUS_MS = 10 * 36e5;
// gold mining: 0.2083 every full hour since the last claim, stored up to 10.0000
const mineNow = w => { if (!w || w.mine_rate == null) return null; const rate = +w.mine_rate, cap = +w.mine_cap || 10, from = Date.parse(w.mine_from || Date.now()), hrs = Math.floor(Math.max(0, Date.now() - from) / 36e5), got = Math.min(cap, Math.round(hrs * rate * 1e4) / 1e4), full = got >= cap; return { rate, cap, got, full, next: full ? 0 : from + (hrs + 1) * 36e5 - Date.now() }; };
function bonusTick() {
  const w = S.wallet; if (!w) return;
  const mn = mineNow(w);
  if (!mn) { const left = Date.parse(w.next_bonus_at) - Date.now(), ready = left <= 0, pct = ready ? 100 : Math.max(0, Math.min(100, 100 - left / BONUS_MS * 100));
    const t = ready ? '🎁 Claim 1' : '⏳ ' + hhmmss(left).join(':');
    $$('[data-bonus]').forEach(e => { if (e.textContent !== t) e.textContent = t; }); $$('[data-bonusbar]').forEach(e => { e.style.width = pct.toFixed(2) + '%'; });
    $$('.coinchip,.wal').forEach(e => e.classList.toggle('ready', ready));
    $$('[data-act=claim]').forEach(e => { e.disabled = !ready; e.textContent = ready ? '🎁 Claim your free coin' : `Next coin in ${hhmmss(left).join(':')}`; }); return; }
  const ready = mn.got > 0, pct = mn.got / mn.cap * 100;
  const t = `⛏ ${c4(mn.got)}` + (mn.full ? ' · FULL' : ' · ' + hhmmss(mn.next).slice(1).join(':'));
  $$('[data-bonus]').forEach(e => { if (e.textContent !== t) e.textContent = t; });
  $$('[data-bonusbar]').forEach(e => { e.style.width = pct.toFixed(2) + '%'; });
  $$('[data-mine]').forEach(e => { e.textContent = c4(mn.got); }); $$('[data-mine-next]').forEach(e => { e.textContent = mn.full ? 'Storage full — claim to keep mining' : `next +${c4(mn.rate)} in ${hhmmss(mn.next).join(':')}`; });
  $$('.coinchip,.wal').forEach(e => e.classList.toggle('ready', mn.full));
  $$('[data-act=claim]').forEach(e => { e.disabled = !ready; e.textContent = ready ? `⛏ Claim ${c4(mn.got)} gold` : `Mining… next +${c4(mn.rate)} in ${hhmmss(mn.next).join(':')}`; });
}
setInterval(() => { if (S.wallet && document.visibilityState !== 'hidden') bonusTick(); }, 1000);
async function claimBonus(el) {
  if (el) busy(el, true);
  try { const w = await api.claimBonus(); if (w) { S.wallet = w; $$('[data-coins]').forEach(e => { e.textContent = c4(w.coins); }); coinRain(); toast(w.mine_rate != null ? `⛏ +${c4(w.bonus)} gold claimed! You have ${c4(w.coins)}. Mining starts again now.` : `🪙 +1 gold coin! You have ${w.coins}. Next free coin in 10 hours.`, 'ok'); if (S.tab === 'rewards') showTab(); const lg = $('.wal-h'); if (lg && S.tab === 'fantasy' && $('#fxct')) { $('#fxct').innerHTML = ''; drawContests(); } } }
  catch (e) { toast(e.message, 'err'); await refreshWallet(false); }
  finally { if (el) busy(el, false); if (S.wallet) $$('[data-coins]').forEach(e => { e.textContent = c4(S.wallet.coins); }); bonusTick(); }
}
const untilTxt = iso => { const ms = Date.parse(iso) - Date.now(); if (!(ms > 0)) return 'now'; const t = Math.ceil(ms / 6e4), h = Math.floor(t / 60), m = t % 60; return h ? `${h}h ${m}m` : `${m} min`; };
async function settleGold() {
  const ids = await api.unsettled().catch(() => []); if (!ids.length) return 0;
  const feed = await loadFeed(), ix = feedIndex(feed), AL = feed.aliases || {}; let n = 0;
  for (const id of ids) {
    const r = ix.result[id]; if (!r) continue;
    const pts = { ...r.points }; Object.entries(AL).forEach(([old, nw]) => { if (pts[old] == null && !ix.player[old] && pts[nw] != null) pts[old] = pts[nw]; });
    n += +(await api.settle(id, pts).catch(e => { toast(e.message, 'err'); return 0; })) || 0;
  }
  if (n) { toast(`🪙 ${n} contest${n === 1 ? '' : 's'} settled · winners paid`, 'ok'); refreshWallet(false); }
  return n;
}
const feeFor = m => m && Date.parse(m.starts_at) >= GOLD_FROM ? 1 : 0;
const REASON = { birthday: '🎂 Birthday reward', anniversary: '💍 Anniversary reward', gift: '🎁 Gift from LCL', contest: '⚔️ Contest entry', welcome: '🎁 Welcome coins', bonus: '⏰ Login bonus', mining: '⛏ Gold mining', compensation: '⚠️ Compensation reward', christmas: '🎄 Christmas reward', newyear: '🎆 New Year reward', leaderboard: '🏆 Season prize', event: '🎉 Event reward', challenge: '🤝 Challenge entry', refund: '↩️ Refund', win: '🏆 Battle won' };
// ---- contests: 🪙 Gold (3/5/10 battles + private challenges; 1 coin from 6 Dec, winner 2) and 💎 Diamond (admin-hosted, later)
function fxMissing() {
  if (!FX) return [];
  const m = G.ms.find(x => x.match_id === FX.mid), R = fxRule(m), out = [];
  if (FX.players.length < R.size) out.push(`Pick ${R.size - FX.players.length} more player${R.size - FX.players.length === 1 ? '' : 's'} (${FX.players.length}/${R.size})`);
  if (R.subs && (FX.subs || []).length < R.subs) out.push(`Pick ${R.subs - (FX.subs || []).length} sub${R.subs - (FX.subs || []).length === 1 ? '' : 's'} — 1 from each team`);
  if (!FX.c) out.push('Tap <b>C</b> next to your captain');
  if (!FX.vc) out.push('Tap <b>VC</b> next to your vice-captain');
  out.push('Tap <b>Save team</b> at the top');
  return out;
}
const FLEX_FROM = Date.parse('2026-12-09T00:00:00+05:30');
const payout = (n, fee) => { const k = Math.max(1, Math.floor(n / 2)), t = k * (k + 1) / 2; return Array.from({ length: k }, (_, i) => Math.floor(0.75 * n * fee * (k - i) / t * 1e4) / 1e4); };
const PRIZE = { 2: 1.5, 3: 2, 5: 3, 10: 5, 100: 2 }, MIN_PLAYERS = 3, TIERS = [1, 3, 5, 10, 50], TIERS2 = [2, 4, 6, 10, 50];
const teamCap = size => Math.min(+size - 1, 4), tiersOf = size => +size === 2 ? TIERS2 : TIERS, minOf = (size, mid) => { if (+size === 100) return 1; const f = mid && G.fxById && G.fxById[mid]; return (!f || Date.parse(f.start) >= GOLD_FROM) ? +size : Math.min(+size, MIN_PLAYERS); };
const prizeOfOld = (size, fee) => +size === 2 ? Math.floor((+fee || 0) * 1.5) : (PRIZE[size] || 0) * Math.max(+fee || 0, 1);
const prizeOf = (size, fee, n) => (+fee || 0) > 0 && +size !== 100 ? c4(payout(n || +size, +fee)[0]) : +size === 2 ? Math.floor((+fee || 0) * 1.5) : (PRIZE[size] || 0) * Math.max(+fee || 0, 1);
const C_NAMES = { 2: '🤜 2-player battle', 3: '⚔️ 3-player battle', 5: '🔥 5-player battle', 10: '🏟️ 10-player league', 100: '👑 LCL Battle' };
async function drawContests() {
  const el = $('#fxct'); if (!el || !FX) return;
  const mid = FX.mid, saved = !!(G.FMS[mid] || []).length;
  let st = [], mine = [], w = null, lg = []; try { [st, mine, w, lg] = await Promise.all([api.contestStatus(mid), api.myContests(), refreshWallet(), api.coinLog().catch(() => [])]); } catch (e) { el.innerHTML = /function|schema cache|does not exist/i.test(e.message) ? '<section class="sec glass"><h3>Contests</h3><p class="faint">3, 5 and 10-player contests open soon.</p></section>' : `<p class="faint small">${esc(e.message)}</p>`; return; }
  if (!$('#fxct') || FX.mid !== mid) return;
  const gold = !!w, coins = w ? w.coins : 0, dia = w ? w.diamonds || 0 : 0;
  const m = G.ms.find(x => x.match_id === mid) || {}, mfee = gold ? feeFor(m) : 0;
  const tag = f => f ? '🪙 ' + f : 'Free';
  const flexM = Date.parse(m.starts_at || 0) >= FLEX_FROM;
  const memb = {}; mine.filter(r => r.match_id === mid).forEach(r => { (memb[r.contest_id] = memb[r.contest_id] || []).push(r); });
  const locked = !isOpen(G.ms.find(x => x.match_id === mid) || { starts_at: 0 });
  const who = id => (memb[id] || []).map(r => locked ? teamChip(mid, r, (r.team_no || 1) > 1 ? ` T${r.team_no}` : '') : `<span class="ct-m${r.is_me ? ' me' : ''}">${esc(r.name)}${r.is_me ? ' (you)' : ''}${(r.team_no || 1) > 1 ? ` T${r.team_no}` : ''}</span>`).join('');
  const priv = {}; mine.filter(r => r.match_id === mid && r.is_private).forEach(r => { (priv[r.contest_id] = priv[r.contest_id] || { id: r.contest_id, myT: 1, code: r.code, size: r.size, fee: r.fee || 0, members: r.members, names: [] }).names.push(r.name + (r.is_me ? ' (you)' : '')); ; if (r.is_me) { priv[r.contest_id].myT = r.team_no || 1; (priv[r.contest_id].myTs = priv[r.contest_id].myTs || []).push(r.team_no || 1); } });
  const MAX_MINE = 4, MAX_SETS = 10;
  const pubMine = {}; Object.entries(memb).forEach(([id, rows]) => { const r0 = rows[0]; if (!r0.is_private) (pubMine[r0.size] = pubMine[r0.size] || []).push({ id, no: r0.no, rows, members: r0.members }); });
  const bySize = {}; st.forEach(r => (bySize[r.size] = bySize[r.size] || []).push(r));
  const TSEL = S.cache.ctTier = S.cache.ctTier || {};
  const pickTier = sz => { const rows = bySize[sz], w = TSEL[mid + '|' + sz]; return rows.find(r => (r.fee ?? 0) === w) || rows.find(r => r.mine) || [...rows].filter(r => r.open_id && r.open_filled > 0).sort((a, b) => b.open_filled / b.size - a.open_filled / a.size || b.fee - a.fee)[0] || rows[0]; };
  const tierBar = sz => { const rows = bySize[sz]; if (rows.length < 2) return ''; const cur = pickTier(sz);
    return `<div class="tiers" role="tablist" aria-label="Entry">${rows.map(r => `<button type="button" role="tab" class="${r === cur ? 'on' : ''}${r.mine ? ' in' : ''}" data-act="cttier" data-v="${sz}" data-f="${r.fee}"><b>🪙${r.fee}</b><small>🏆${+(+(flexM ? prizeOf(sz, r.fee) : prizeOfOld(sz, r.fee))).toFixed(2)}</small>${r.mine ? '<i>✓</i>' : r.open_id && r.open_filled > 0 ? `<em class="tl">${r.open_filled}/${sz}</em>` : ''}</button>`).join('')}</div>`; };
  const joinBtn = (r, f) => { const full10 = !r.open_id && r.contests >= MAX_SETS;
    return !saved ? `<button type="button" class="btn sm gold" data-act="ctneed">Join · ${tag(f)}</button>`
      : r.mine >= MAX_MINE ? '<span class="ct-ok">✓ Max 4</span>'
      : r.in_open ? (() => { const myIn = (memb[r.open_id] || []).filter(x => x.is_me).map(x => x.team_no || 1), more = myIn.length < teamCap(r.size) && (G.FMS[mid] || []).some(t => !myIn.includes(t.team_no));
          return more ? `<button type="button" class="btn sm" data-act="ctjoin" data-v="${r.size}" data-f="${r.fee ?? ''}" data-x="${myIn.join(',')}" ${coins >= f ? '' : 'disabled'}>+ Add team · ${tag(f)}</button>` : `<span class="ct-wait" title="${esc(+r.size === 2 ? '2-player battle: only 1 of your teams' : myIn.length >= teamCap(r.size) ? `Max ${teamCap(r.size)} of your teams here — 1 spot is for another player` : 'Save another team (Team ' + (myIn.length + 1) + ') to add it here')}">✓ In #${r.open_no}<small class="ct-why">${+r.size === 2 ? '1 team max' : myIn.length >= teamCap(r.size) ? `${myIn.length}/${teamCap(r.size)} of your teams` : 'save another team to add'}</small></span>`; })()
      : full10 ? '<span class="faint small">All full</span>'
      : `<button type="button" class="btn sm gold" data-act="ctjoin" data-v="${r.size}" data-f="${r.fee ?? ''}" ${coins >= f ? '' : 'disabled'}>Join${r.open_id ? ` #${r.open_no}` : ''} · ${tag(f)}</button>`; };
  const liveList = sz => { const rows = (bySize[sz] || []).filter(x => x.open_id && x.open_filled > 0).sort((a, b) => b.fee - a.fee); if (!rows.length) return '';
    return `<div class="ct-live"><div class="ct-lh">⚡ Started — waiting for players (${rows.length})</div>${rows.map(x => { const f = gold ? +(x.fee ?? mfee) || 0 : 0, lf = x.size - x.open_filled;
      return `<div class="ct-lr${lf <= 1 ? ' hot' : ''}"><span class="ct-le">${f ? `🪙<b>${f}</b>` : '<b>Free</b>'}</span><span class="ct-li"><b>#${x.open_no} · ${x.open_filled}/${x.size} joined</b><small>${lf} spot${lf === 1 ? '' : 's'} left${gold && f && flexM ? ` · pool now 🪙${c4(0.75 * x.open_filled * f)} · ${x.open_fans != null ? `${x.open_fans} fan${x.open_fans === 1 ? '' : 's'}${x.open_fans < 2 ? ' · needs 1 more fan' : ' · ✓ eligible'}` : ''}` : gold ? ` · 🏆 ${prizeOfOld(x.size, f)} coins` : ''}</small></span>${joinBtn(x, f)}</div>`; }).join('')}</div>`; };
  const card = r => { const f = gold ? +(r.fee ?? mfee) || 0 : 0, mine = (pubMine[r.size] || []).filter(c => (c.rows[0].fee || 0) === (r.fee ?? (c.rows[0].fee || 0))).sort((x, y) => x.no - y.no), left = r.size - (r.open_filled || 0);
    const full10 = !r.open_id && r.contests >= MAX_SETS, maxed = r.mine >= MAX_MINE;
    const btn = !saved ? `<button type="button" class="btn sm gold" data-act="ctneed">Join · ${tag(f)}</button>`
      : maxed ? '<span class="ct-ok">✓ Max 4</span>'
      : r.in_open ? (() => { const myIn = (memb[r.open_id] || []).filter(x => x.is_me).map(x => x.team_no || 1), more = myIn.length < teamCap(r.size) && (G.FMS[mid] || []).some(t => !myIn.includes(t.team_no));
          return more ? `<button type="button" class="btn sm" data-act="ctjoin" data-v="${r.size}" data-f="${r.fee ?? ''}" data-x="${myIn.join(',')}" ${coins >= f ? '' : 'disabled'}>+ Add team to #${r.open_no} · ${tag(f)}</button>` : `<span class="ct-wait" title="${esc(+r.size === 2 ? '2-player battle: only 1 of your teams' : myIn.length >= teamCap(r.size) ? `Max ${teamCap(r.size)} of your teams here — 1 spot is for another player` : 'Save another team (Team ' + (myIn.length + 1) + ') to add it here')}">✓ In #${r.open_no}<small class="ct-why">${+r.size === 2 ? '1 team max' : myIn.length >= teamCap(r.size) ? `${myIn.length}/${teamCap(r.size)} of your teams` : 'save another team to add'}</small></span>`; })()
      : full10 ? '<span class="faint small">All full</span>'
      : `<button type="button" class="btn sm gold" data-act="ctjoin" data-v="${r.size}" data-f="${r.fee ?? ''}" ${coins >= f ? '' : 'disabled'}>Join${r.open_id ? ` #${r.open_no}` : ''} · ${tag(f)}</button>`;
    const line = full10 ? `All ${MAX_SETS} contests are full` : r.open_id ? `Contest #${r.open_no}: ${r.open_filled}/${r.size} joined · ${left} spot${left === 1 ? '' : 's'} left${r.in_open ? ' · the next one opens when it’s full' : ''}` : `Contest #${r.contests + 1} opens when you join`;
    return `<div class="ct goldc${r.mine ? ' on' : ''}"><div class="ct-h"><b>${C_NAMES[r.size]}</b><span>${r.size} spots · ${f ? `entry 🪙${f}` : 'Free'}${gold ? (f && flexM ? ` · pool 🪙${c4(0.75 * r.size * f)} if full · top ${Math.max(1, Math.floor(r.size / 2))} paid` : ` · 🏆 ${prizeOfOld(r.size, f)} coins`) : ''}</span></div>${tierBar(r.size)}
      ${r.open_id ? `<div class="ct-bar"><i style="width:${Math.round((r.open_filled || 0) / r.size * 100)}%"></i></div>` : ''}
      <div class="ct-f"><span class="${r.open_id && left <= 1 ? 'hot' : ''}">${line}</span>${btn}</div>
      <div class="ct-sets"><span>${r.contests} of ${MAX_SETS} contests started</span><span>You: ${r.mine}/${MAX_MINE}</span></div>${liveList(r.size)}
      ${mine.map(c => { const myTs = c.rows.filter(x => x.is_me).map(x => x.team_no || 1), myT = myTs[0] || 1; return `<div class="ct-mine"><div class="ct-mh"><b>#${c.no} ${myTs.map(t => `<span class="tno">Team ${t}</span>`).join(' ')}</b><span class="${c.members >= r.size ? 'full' : ''}">${c.members >= r.size ? `Full · ${c.members}/${r.size} ✓` : (() => { const fans = new Set(c.rows.map(x => x.who || x.name)).size; return flexM ? `${fans} fan${fans === 1 ? '' : 's'} · ${c.members} team${c.members === 1 ? '' : 's'} · ${fans >= 2 ? '✓ eligible' : 'needs 1 more fan'}` : `${c.members}/${r.size} · needs ${r.size - c.members} more to play`; })()}</span></div><div class="ct-ms">${who(c.id)}</div>${c.members < r.size ? `<button type="button" class="ct-leave" data-act="ctleave" data-v="${c.id}" data-t="${myTs.join(',')}" data-n="${esc(C_NAMES[r.size] + ' #' + c.no)}">${myTs.length > 1 ? `Leave #${c.no} / take out a team` : `Leave #${c.no}`}${c.rows[0].fee ? ' · coin back' : ''}</button>` : ''}${(G.FMS[mid] || []).length > 1 && myTs.length === 1 ? `<button type="button" class="ct-sw" data-act="ctswitch" data-v="${c.id}" data-t="${myT}">⇄ Change team</button>` : ''}</div>`; }).join('')}</div>`; };
  const lcl = (pubMine[100] || [])[0];
  const lclCard = `<div class="ct lclb${lcl ? ' on' : ''}"><div class="ct-h"><b>👑 LCL Battle</b><span>Free${gold ? ` · 🏆 ${PRIZE[100]} coins` : ''}</span></div>
    <div class="ct-f"><span>${lcl ? `You’re in · ${lcl.members} fan${lcl.members === 1 ? '' : 's'} so far` : 'Join any one contest below (a 3, 5 or 10-player battle or a challenge) and you’re in automatically — free'}</span>${lcl ? '<span class="ct-ok">✓ In</span>' : ''}</div>
    ${lcl ? `<div class="ct-ms">${who(lcl.id)}</div>` : ''}</div>`;
  const miss = saved ? [] : fxMissing();
  const warn = saved ? '' : `<div class="ct-need" role="alert"><b>⚠️ You can’t join contests yet — your team isn’t saved.</b><ol>${miss.map(x => `<li>${x}</li>`).join('')}</ol><button type="button" class="btn sm" data-act="ctneed">Show me</button></div>`;
  el.innerHTML = `<section class="sec glass ctw">
    ${gold ? `<div class="wal"><div class="wal-c">🪙 <b data-coins>${c4(coins)}</b><small>gold</small><span class="wal-d">💎 <b data-dia>${dia}</b><small>diamonds</small></span></div><div class="wal-t"><b>⛏ Gold mining: +0.2083 every hour</b><span>Your mine stores up to 10.0000 gold. Claim it to keep mining — <b data-mine>0.0000</b> stored · <span data-mine-next></span></span>
        <div class="wal-p"><i data-bonusbar></i></div><button type="button" class="btn gold sm" data-act="claim" disabled>…</button></div>
      ${lg.length ? `<details class="wal-h"><summary>History</summary><div class="list">${lg.slice(0, 12).map(r => `<div class="kvl"><span>${REASON[r.reason] || esc(r.reason)}${r.code ? ` <span class="faint small">${esc(r.code)}</span>` : ''}</span><span class="${r.delta > 0 ? 'up' : 'dn'}">${r.delta > 0 ? '+' : ''}${c4(r.delta)}</span></div>`).join('')}</div></details>` : ''}</div>` : ''}
    <h3 class="tier gld">🪙 Gold contests <span>${gold ? (mfee ? '1 · 3 · 5 · 10 · 50 coin entries' : 'free for this match') : 'for fun'}</span></h3>
    <p>${saved ? `Your same team plays in every contest. Each battle fills one at a time — when it’s full, the next one opens.${gold ? ` ${mfee ? 'Pick an entry of <b>1, 3, 5, 10 or 50 coins</b>. <b>2-player battle:</b> entries 2, 4, 6, 10 or 50.' + (flexM ? '' : ' The winner gets <b>2×</b> the entry in a 3-player battle, <b>3×</b> in a 5-player battle and <b>5×</b> in a 10-player league; 2-player <b>1.5×</b> (a tie gives both their entry back).') : 'Prizes: 3-player <b>2 coins</b> · 5-player <b>3 coins</b> · 10-player <b>5 coins</b>.'} ${mfee && !flexM ? '<b>A battle must be full to play</b> — if it isn’t full by the lock, it’s cancelled and everyone gets their coins back. You can put more of your teams in the same battle (each pays its entry), but at least one spot is always for another player. <b>New flex prizes start with the 9 Dec matches.</b>' : mfee ? '<b>Flex battles:</b> a battle plays with whoever joined by the lock — it needs at least <b>2 different fans</b> (otherwise everyone gets their coins back). <b>Prize pool = 75% of all entries</b>, and the <b>top half of the teams are paid</b> (4 teams → top 2, 6 → top 3, 10 → top 5); tied teams share. You can put up to 4 of your teams in a battle (each pays its entry), always leaving at least one spot for another fan.' : `Each contest needs at least ${MIN_PLAYERS} players — with fewer, no prize.`}` : ''}${gold && !mfee ? ' <b>Free today</b> — from 6 Dec each entry costs 1 gold coin.' : ''}` : '<b>Save your team first</b>, then join contests.'}</p>
    ${warn}${lclCard}
    <div class="ct on all"><div class="ct-h"><b>🌍 Overall leaderboard</b><span>Everyone · free</span></div><div class="ct-f"><span>Every saved team is in automatically</span><span class="ct-ok">✓ In</span></div></div>
    <div class="ct-g">${[2, 3, 5, 10].filter(sz => bySize[sz] && bySize[sz].length).map(sz => card(pickTier(sz))).join('')}</div>
    <h3 style="margin-top:18px">🤝 Challenge your friends</h3><p>Make a private contest and send the code. Only people with the code can join. Same prizes. ${mfee ? 'From the 9 Dec matches: same flex rules — it plays with whoever joined by the lock (at least 2 different fans), 75% of entries are the prize pool and the top half are paid. Earlier matches: it must be full to play.' : `At least ${MIN_PLAYERS} players needed.`}</p>
    ${Object.values(priv).map(c => `<div class="ct on goldc"><div class="ct-h"><b>Code ${esc(c.code)}</b><span>${c.members}/${c.size} joined${c.fee ? ` · 🪙${c.fee}` : ''}${gold && PRIZE[c.size] ? ` · 🏆 ${prizeOf(c.size, c.fee)} coins` : ''}</span></div><div class="ct-f"><span class="small">${c.members < minOf(c.size) ? `Needs ${minOf(c.size) - c.members} more to play` : 'Ready to play ✓'}</span>
      <a class="btn sm" target="_blank" rel="noopener" href="https://wa.me/?text=${encodeURIComponent(`⚔️ I challenge you in LCL fantasy! ${tcode(m.team_a)} v ${tcode(m.team_b)}\nJoin my ${c.size}-player challenge with code *${c.code}*${c.fee ? ` (${c.fee} gold coin${c.fee === 1 ? '' : 's'} entry, winner gets ${prizeOf(c.size, c.fee)} 🪙)` : gold ? ` (free today, winner gets ${PRIZE[c.size] || 2} 🪙)` : ''} before the match starts 🔥\nNew here? You get 10 free gold coins when you sign up.\n\n👉 ${location.origin}/account#join=${c.code}`)}">📲 Send code</a></div>${(G.FMS[mid] || []).length > 1 && (c.myTs || []).length === 1 ? `<button type="button" class="ct-sw" data-act="ctswitch" data-v="${c.id}" data-t="${c.myT}">⇄ Change team (now Team ${c.myT})</button>` : ''}${c.members < c.size && (c.myTs || []).length < teamCap(c.size) && (G.FMS[mid] || []).some(t => !(c.myTs || []).includes(t.team_no)) ? `<button type="button" class="ct-sw" data-act="chadd" data-v="${esc(c.code)}" data-x="${(c.myTs || []).join(',')}">+ Add another team${c.fee ? ` · 🪙${c.fee}` : ''}</button>` : ''}${c.members < c.size ? `<button type="button" class="ct-leave" data-act="ctleave" data-v="${c.id}" data-t="${(c.myTs || []).join(',')}" data-n="${esc('challenge ' + c.code)}">${(c.myTs || []).length > 1 ? 'Leave / take out a team' : 'Leave'}${c.fee ? ' · coin back' : ''}</button>` : ''}<div class="ct-ms">${c.names.map(n => `<span class="ct-m${/\(you\)$/.test(n) ? ' me' : ''}">${esc(n)}</span>`).join('')}</div></div>`).join('')}
    <div class="ct-new">${(mfee ? [2, 3, 5, 10] : [3, 5, 10]).map(n => `<button type="button" class="btn sm${gold ? ' gold' : ''}" data-act="${saved ? 'ctnew' : 'ctneed'}" data-v="${n}" ${!saved || coins >= mfee ? '' : 'disabled'}>+ ${n}-player challenge${gold ? (mfee ? ' · choose entry' : ` · Free · 🏆 ${PRIZE[n]}`) : ''}</button>`).join('')}</div>
    ${gold && saved && coins < mfee ? `<p class="faint small" style="margin-top:8px">No gold coins left. Claim your next free coin at the top when the timer reaches zero.</p>` : ''}
    <div class="search" style="margin-top:12px"><input class="inp" name="ctcode" maxlength="8" placeholder="Have a code? e.g. 7KD3QX" style="text-transform:uppercase"><button type="button" class="btn blue" data-act="ctcode">Join</button></div>
    ${gold ? `<h3 class="tier dia" style="margin-top:20px">💎 Diamond contests <span>coming soon</span></h3><div class="ct dia-soon"><div class="ct-h"><b>Private contests hosted by the LCL admin</b><span>💎 ${dia}</span></div><div class="ct-f"><span class="small">Diamond contests will open later. Everyone starts with 0 diamonds.</span></div></div>
    <p class="faint small" style="margin-top:10px">Gold coins and diamonds are free and just for fun: they can’t be bought, sold or exchanged for money.</p>` : ''}</section>`;
}
// which of my teams plays? (asks only when I have more than one saved team)
async function pickTeam(mid, title, cur, excl) {
  const ex = (excl || []).map(Number), ts = (G.FMS[mid] || []).filter(t => !ex.includes(t.team_no)); if (!ts.length) { toast('All your saved teams are already in this contest. Make another team first (up to 4).', 'err'); return null; } if (ts.length === 1 && !ex.length) return ts[0].team_no;
  const v = await modal(`<div class="sw"><h4>${esc(title)}</h4><p class="muted small">Choose which of your teams plays in this contest.</p><div class="sw-l">${ts.map(t => `<button type="button" class="sw-p${t.team_no === cur ? ' cur' : ''}" data-v="${t.team_no}"><span class="tno big">T${t.team_no}</span><span><b>Team ${t.team_no}${t.team_no === cur ? ' (playing now)' : ''}</b><small>C ${esc(pname(t.captain))} · VC ${esc(pname(t.vice))} · ${t.players.slice(0, 4).map(pname).map(esc).join(', ')}…</small></span></button>`).join('')}</div><div class="row" style="margin-top:12px"><button class="btn" data-v="">Cancel</button></div></div>`);
  return v ? +v : null;
}
async function joinByCode(code) {
  code = String(code || '').trim().toUpperCase(); if (!code) return;
  try { let tm = 1; const info = await api.challengeInfo(code).catch(() => null); if (info && G && G.FMS && (G.FMS[info.match_id] || []).length > 1) { tm = await pickTeam(info.match_id, 'Join challenge ' + code); if (!tm) return; } else if (info && G && G.FMS && (G.FMS[info.match_id] || []).length) tm = G.FMS[info.match_id][0].team_no;
    const mid = await api.joinChallenge(code, tm); ls.set('lcl.join', ''); toast('You joined the challenge ✓', 'ok'); refreshWallet(false); S.cache.fxMid = mid; S.cache.fxView = 'build'; S.tab = 'fantasy'; showTab(); }
  catch (e) {
    if (/Save your team/i.test(e.message)) { const info = await api.challengeInfo(code).catch(() => null); ls.set('lcl.join', code);
      if (info) { toast(`${info.creator} challenged you!${info.fee ? ` Entry ${info.fee} gold coin.` : ''} Pick your team, then you'll join automatically.`, 'ok'); S.cache.fxMid = info.match_id; S.cache.fxView = 'build'; S.tab = 'fantasy'; showTab(); return; } }
    ls.set('lcl.join', ''); toast(e.message, 'err');
  }
}
const PSTATS = {};
// view another fan's team once the match has locked (their picks are secret until then)
const TEAMS_SEEN = {};
async function teamView(mid, who, name, tno = 1) {
  const m = G.ms.find(x => x.match_id === mid) || { match_id: mid, team_a: G.fxById[mid]?.a, team_b: G.fxById[mid]?.b, starts_at: G.fxById[mid]?.start };
  if (m.starts_at && isOpen(m)) { toast('Teams stay secret until the match locks.', 'err'); return; }
  const key = mid + '|' + who + '|' + tno;
  let row = TEAMS_SEEN[key] || (G.gf || []).find(r => r.match_id === mid && r.who === who && (r.team_no || 1) === tno);
  if (!row) { try { const all = (await api.gamesFantasy()).map(G.fixF || (r => r)); all.forEach(r => { TEAMS_SEEN[r.match_id + '|' + r.who + '|' + (r.team_no || 1)] = r; }); G.gf = all; row = TEAMS_SEEN[key]; } catch (e) { toast(e.message, 'err'); return; } }
  if (!row) { await modal(`<h4>${esc(name)}</h4><p class="muted">No team found for this match yet. Teams show here once the match has locked.</p><div class="row"><button class="btn" data-v="">Close</button></div>`); return; }
  const r = G.ix.result[mid], pts = r ? fantasyPoints(row, r) : null;
  await modal(`<div class="tv-team">${pitchHtml(m, row, pts, `${name}’s team${tno > 1 ? ' ' + tno : ''}`)}<div class="row" style="justify-content:center;margin-top:10px"><button class="btn" data-v="">Close</button></div></div>`);
}
const teamChip = (mid, r, extra = '') => `<button type="button" class="ct-m tm${r.is_me ? ' me' : ''}" data-act="ctteam" data-m="${esc(mid)}" data-w="${esc(r.who)}" data-t="${r.team_no || 1}" data-n="${esc(r.name)}" title="See ${esc(r.name)}’s team">${esc(r.name)}${r.is_me ? ' (you)' : ''}${extra} 👁</button>`;

// ---- Dream Team: the best 6 of a match (max 4 from one team) with the best captain and vice-captain
function dreamTeam(r) {
  const rows = Object.entries(r.points || {}).sort((a, b) => b[1] - a[1]), pick = [], per = {};
  for (const [id] of rows) { const t = (G.ix.player[id] || {}).team || '?'; if ((per[t] || 0) >= 4) continue; per[t] = (per[t] || 0) + 1; pick.push(id); if (pick.length === 6) break; }
  return pick.length ? { players: pick, subs: [], captain: pick[0], vice: pick[1] || pick[0] } : null;
}
const lineTxt = l => !l ? '' : [l.r != null ? `${l.r}${l.b != null ? ` (${l.b})` : ''}` : '', l.w != null ? `${l.w}/${l.rc}${l.balls != null ? ` in ${Math.floor(l.balls / 6)}${l.balls % 6 ? '.' + l.balls % 6 : ''} ov` : ''}` : ''].filter(Boolean).join(' · ');
function matchPointsHtml(m, r) {
  const dt = dreamTeam(r); if (!dt) return '';
  const pts = fantasyPoints(dt, r), rows = Object.entries(r.points).sort((a, b) => b[1] - a[1]);
  return `<h4 style="margin-top:14px">🌟 Dream Team <span class="faint small">best possible team · ${pts.total} pts</span></h4>
    ${pitchHtml(m, dt, pts, '🌟 Dream Team')}
    <details class="fxg-more" open><summary>📊 Every player’s fantasy points</summary><ol class="pp-l">${rows.map(([id, p], i) => { const pl = G.ix.player[id] || {};
      return `<li class="${dt.players.includes(id) ? 'dt' : ''}"><span class="pp-r">${i + 1}</span><span class="pp-n"><b>${esc(pname(id))}</b>${id === dt.captain ? ' <span class="chip admin" style="font-size:10px">C</span>' : id === dt.vice ? ' <span class="chip" style="font-size:10px">VC</span>' : ''}<small>${esc(pl.code || '')}${r.lines && r.lines[id] ? ' · ' + esc(lineTxt(r.lines[id])) : ' · in line-up'}</small></span><b class="pp-p">${p}</b></li>`; }).join('')}</ol></details>`;
}
// ---- season fantasy points table (every S09 player)
function pointsTableHtml() {
  const agg = {}, res = [...G.feed.results].sort((a, b) => String(a.date).localeCompare(String(b.date)));
  res.forEach(r => Object.entries(r.points || {}).forEach(([id, p]) => { const o = agg[id] = agg[id] || { id, tot: 0, n: 0, best: -1e9, last: 0 }; o.tot += p; o.n++; o.best = Math.max(o.best, p); o.last = p; }));
  const teams = G.feed.teams.map(t => t.code), sel = S.cache.ptTeam || '';
  const rows = Object.values(agg).filter(o => !sel || (G.ix.player[o.id] || {}).code === sel).sort((a, b) => b.tot - a.tot || b.best - a.best);
  return `<section class="sec glass"><h3>📊 Player fantasy points · ${esc(G.feed.season)}</h3><p class="faint small">Season totals from every S09 scorecard on the website. Points: 2/run, +1 four, +2 six, 25 per wicket, 4 for playing, bonuses and penalties (see “How points work”).</p>
    <div class="pt-f"><button type="button" class="${sel ? '' : 'on'}" data-act="pttm" data-v="">All</button>${teams.map(c => `<button type="button" class="${sel === c ? 'on' : ''}" data-act="pttm" data-v="${esc(c)}">${esc(c)}</button>`).join('')}</div>
    <div class="pt-w"><table class="t4-board pt"><thead><tr><th>#</th><th>Player</th><th>M</th><th>Total</th><th>Avg</th><th>Best</th><th>Last</th></tr></thead><tbody>${rows.map((o, i) => { const pl = G.ix.player[o.id] || {};
      return `<tr><td>${i + 1}</td><td><b>${esc(pname(o.id))}</b> <span class="faint small">${esc(pl.code || '')}</span></td><td>${o.n}</td><td><b style="color:var(--gold)">${o.tot}</b></td><td>${Math.round(o.tot / o.n * 10) / 10}</td><td>${o.best}</td><td>${o.last}</td></tr>`; }).join('') || '<tr><td colspan="7" class="faint">No scorecards yet.</td></tr>'}</tbody></table></div></section>`;
}
// ---- finished matches: result, every fan's team ranked by points (tap to view), and the match's contest winners
async function finishedHtml() {
  const fin = G.ms.filter(m => !isOpen(m)).sort((a, b) => b.starts_at.localeCompare(a.starts_at)).slice(0, 30);
  if (!fin.length) return '<div class="sec glass empty"><b>No finished matches yet</b>Matches show here once they lock.</div>';
  const openId = S.cache.fxFin || fin[0].match_id;
  const cards = await Promise.all(fin.map(async m => {
    const r = G.ix.result[m.match_id], mine = G.FM[m.match_id], b = myBest(m.match_id), myPts = b ? b.p.total : null, open = m.match_id === openId;
    const head = `<button type="button" class="fin-h" data-act="fxfin" data-v="${esc(m.match_id)}" aria-expanded="${open}">
      <span class="fin-t">${tBadge(m.team_a)} <b>${esc(tcode(m.team_a))} v ${esc(tcode(m.team_b))}</b> ${tBadge(m.team_b)}</span>
      <span class="fin-s">${new Date(m.starts_at).toLocaleDateString([], { weekday: 'short', day: 'numeric', month: 'short' })} · ${r ? `🏆 ${r.winner ? esc(tcode(r.winner)) + esc((r.text || ' won').replace(r.winner, '')) : 'No result'}${r.potm ? ` · POTM ${esc(pname(r.potm))}` : ''}` : Date.now() < Date.parse(m.starts_at) ? '🔒 Locked · starts soon' : '⏳ Scorecard soon'}</span>
      <span class="fin-me">${mine ? (myPts != null ? `You: <b>${myPts}</b> pts${(G.FMS[m.match_id] || []).length > 1 ? ` <small>(best of ${(G.FMS[m.match_id] || []).length})</small>` : ''}` : 'Your team is in') : 'You didn’t play'}</span><span class="fin-x">${open ? '▲' : '▼'}</span></button>`;
    if (!open) return `<div class="fin glass">${head}</div>`;
    const teams = (G.gf || []).filter(x => x.match_id === m.match_id).map(x => ({ ...x, pts: r ? fantasyPoints(x, r).total : null })).sort((a, b) => (b.pts ?? -1e9) - (a.pts ?? -1e9) || a.name.localeCompare(b.name));
    const list = teams.length ? `<ol class="fin-l">${teams.map((x, i) => `<li class="${x.is_me ? 'me' : ''}"><span class="fin-r">${r ? i + 1 : '•'}</span><button type="button" class="lnk-team" data-act="ctteam" data-m="${esc(m.match_id)}" data-w="${esc(x.who)}" data-t="${x.team_no || 1}" data-n="${esc(x.name)}">${mq(x.name)}${(x.team_no || 1) > 1 ? ' T' + x.team_no : ''}${x.is_me ? ' (you)' : ''} 👁</button><span class="faint small">C ${esc(pname(x.captain))} · VC ${esc(pname(x.vice))}</span><b>${x.pts == null ? '—' : x.pts}</b></li>`).join('')}</ol>`
      : '<p class="faint">No fantasy teams for this match.</p>';
    const ct = await contestResultsHtml(m.match_id);
    return `<div class="fin glass open">${head}<div class="fin-b">${r ? matchPointsHtml(m, r) : ''}<h4 style="margin-top:14px">⭐ All fans’ teams (${teams.length})</h4><p class="faint small" style="margin:0 0 6px">Tap a name to see the full team.</p>${list}${ct}</div></div>`;
  }));
  return `<div class="fin-list">${cards.join('')}</div>`;
}

function contestResults(m) {
  const mine = (G.ct || []).filter(r => r.match_id === m.match_id); if (!mine.length) return '';
  const res = G.ix.result[m.match_id], byWho = {}; G.gf.filter(r => r.match_id === m.match_id).forEach(r => { byWho[r.who + '|' + (r.team_no || 1)] = r; });
  const groups = {}; mine.forEach(r => { (groups[r.contest_id] = groups[r.contest_id] || { size: r.size, no: r.no, code: r.code, fee: r.fee || 0, settled: r.settled, members: r.members, rows: [] }).rows.push(r); });
  return `<div class="ctr">${Object.values(groups).map(g => { const rows = g.rows.map(r => { const t = byWho[r.who + '|' + (r.team_no || 1)]; return { ...r, pts: res && t ? fantasyPoints(t, res).total : null }; }).sort((a, b) => (b.pts ?? -1) - (a.pts ?? -1));
    const me = rows.findIndex(r => r.is_me), top = res && rows.length ? rows[0].pts : null, won = res && rows[me] && rows[me].pts === top;
    const pz = prizeOf(g.size, g.fee);
    const pay = !S.wallet ? '' : g.members < minOf(g.size, m.match_id) ? `<div class="ct-pay">↩️ ${minOf(g.size, m.match_id) >= g.size ? `Not full (${g.members}/${g.size}) · cancelled` : `Fewer than ${minOf(g.size, m.match_id)} players · no prize`}${g.fee ? ' · your coins are refunded' : ''}</div>` : !pz ? '' : !res ? `<div class="ct-pay">🪙 Winner gets ${pz} gold coins</div>` : won ? `<div class="ct-pay win">🏆 You won ${pz} gold coins${g.settled ? '' : ' · paid shortly'}</div>` : '<div class="ct-pay">Better luck next match 🍀</div>';
    return `<div class="ct on${g.fee ? ' goldc' : ''}"><div class="ct-h"><b>${g.code ? '🤝 Challenge ' + esc(g.code) : '🪙 ' + C_NAMES[g.size] + (g.no ? ` #${g.no}` : '') + (g.fee ? ` · entry ${g.fee}` : '')}</b><span>${res ? `You: #${me + 1} of ${rows.length}` : 'Points after the scorecard'}</span></div>${pay}
      <div class="list">${rows.map((r, i) => `<div class="kvl"><span>${res ? `${i + 1}. ` : ''}<button type="button" class="lnk-team" data-act="ctteam" data-m="${esc(m.match_id)}" data-w="${esc(r.who)}" data-t="${r.team_no || 1}" data-n="${esc(r.name)}">${mq(r.name)}${(r.team_no || 1) > 1 ? ' T' + r.team_no : ''} 👁</button>${r.is_me ? ' <span class="chip">You</span>' : ''}</span><span>${r.pts == null ? '—' : r.pts}</span></div>`).join('')}</div><p class="faint small" style="margin:6px 0 0">👁 Tap a name to see their team.</p></div>`; }).join('')}</div>`;
}

function fxPast(m, row = G.FM[m.match_id], first = true) {
  const r = G.ix.result[m.match_id], pts = fantasyPoints(row, r);
  return `<article class="match glass"><div class="meta"><span>${esc(tcode(m.team_a))} v ${esc(tcode(m.team_b))} · ${fmtDT(m.starts_at)}</span><span>${pts ? `<b style="color:var(--gold)">${pts.total} pts</b>` : 'Points after the scorecard'}</span></div>
    ${pitchHtml(m, row, pts, `${S.profile.full_name.split(' ')[0]}’s team${(G.FMS[m.match_id] || []).length > 1 ? ' ' + (row.team_no || 1) : ''}`)}
    ${Date.now() >= Date.parse(m.starts_at) ? `<div class="row" style="justify-content:center;margin:-4px 0 10px"><a class="btn sm" target="_blank" rel="noopener" href="https://wa.me/?text=${encodeURIComponent(`⭐ My LCL fantasy team · ${tcode(m.team_a)} v ${tcode(m.team_b)}${pts ? ` · ${pts.total} points` : ''}\n` + row.players.map(id => { const e = pts && pts.each.find(x => x.id === id); return `• ${pname(id)}${id === row.captain ? ' (C)' : id === row.vice ? ' (VC)' : ''}${e ? ` – ${e.pts}` : ''}`; }).join('\n') + ((row.subs || []).length ? '\nSubs: ' + row.subs.map(pname).join(', ') : '') + `\n\n👉 ${location.origin}/account`)}">📲 Share my team</a></div>` : '<p class="faint small" style="text-align:center;margin:-4px 0 10px">🔒 Team locked · you can share it once the match starts</p>'}
    ${first ? contestResults(m) : ''}
    <details class="fxg-more"><summary>Score details</summary><div class="list">${[...row.players, ...(row.subs || [])].map((id, k) => { const e = pts && pts.each.find(x => x.id === id), ln = r && r.lines[id], isSub = k >= row.players.length, rep = pts && pts.each.find(x => x.for === id);
      return `<div class="kvl"><span>${esc(pname(id))}${id === row.captain ? ' <span class="chip admin" style="font-size:10px">C</span>' : id === row.vice ? ' <span class="chip" style="font-size:10px">VC</span>' : ''}${isSub ? ` <span class="chip" style="font-size:10px">Sub ${k - row.players.length + 1}</span>${e ? ` <span class="faint small">in for ${esc(pname(e.for))}</span>` : ''}` : ''}${ln ? ` <span class="faint small">${ln.r != null ? `${ln.r}(${ln.b})` : ''}${ln.w != null ? ` ${ln.w}/${ln.rc}` : ''}</span>` : ''}</span><span>${e ? `${e.pts}${e.m !== 1 ? ` <span class="faint small">(${e.base}×${e.m})</span>` : ''}` : r ? (isSub ? '<span class="faint">not needed</span>' : `<span class="faint">didn’t play${rep ? ` → ${esc(pname(rep.id))}` : ' · 0'}</span>`) : '—'}</span></div>`; }).join('')}</div></details></article>`;
}

// ---- Leaderboard (season)
VIEWS.board = async () => {
  await gamesState(true);
  const { pred, fan } = seasonTotals(), played = G.feed.results.length;
  const table = (rows, unit) => rows.length ? `<table class="t4-board"><thead><tr><th>#</th><th>Member</th><th>Matches</th><th>Best</th><th>${unit}</th></tr></thead><tbody>${rows.map((r, i) => `<tr class="${r.me ? 'me' : ''}"><td>${i + 1}</td><td class="nmc">${mq(r.name)}${r.me ? ' <span class="chip">You</span>' : ''}</td><td>${r.n}</td><td>${r.best}</td><td><b>${Math.round(r.pts * 10) / 10}</b></td></tr>`).join('')}</tbody></table>`
    : '<p class="faint">No scored matches yet. Points appear once the scorecard of a match you picked is on the website.</p>';
  const meP = pred.findIndex(r => r.me), meF = fan.findIndex(r => r.me);
  const cb = await api.coinsBoard().catch(() => null);
  const resSec = await contestResultsHtml();
  const coinsSec = cb && cb.length ? `<section class="sec glass"><h3>🪙 Gold coins</h3><p>Most gold coins right now</p><table class="t4-board"><thead><tr><th>#</th><th>Member</th><th>Coins</th></tr></thead><tbody>${cb.map((r, i) => `<tr class="${r.is_me ? 'me' : ''}"><td>${i + 1}</td><td class="nmc">${mq(r.name)}${r.is_me ? ' <span class="chip">You</span>' : ''}</td><td><b>🪙 ${c4(r.coins)}</b></td></tr>`).join('')}</tbody></table></section>` : '';
  return hero('Leaderboard · ' + esc(G.feed.season), `${played} S09 scorecard${played === 1 ? '' : 's'} on the website${meP >= 0 ? ` · You’re <b style="color:var(--gold)">#${meP + 1}</b> in predictions` : ''}${meF >= 0 ? ` and <b style="color:var(--gold)">#${meF + 1}</b> in fantasy` : ''}`) +
    `<div class="grid"><section class="sec glass"><h3>🎯 Predictions</h3><p>Season points from match predictions</p>${table(pred, 'Points')}</section>
     <section class="sec glass"><h3>⭐ Fantasy</h3><p>Season points from match fantasy teams</p>${table(fan, 'Points')}</section>${coinsSec}</div>${seasonPrizeHtml(pred)}${resSec}
     <p class="faint small" style="text-align:center">Members are shown by first name. Picks become visible to others once a match starts. Points update when the website adds each scorecard.</p>`;
};

// ================================================================ rewards, notifications, ticker, survey (S09 upgrade)
const fmtDay = d => d ? new Date(d + 'T12:00:00').toLocaleDateString([], { day: 'numeric', month: 'short' }) : '—';
const POOL_ST = { open: ['🟢', 'Collecting fans now'], waiting: ['⏳', 'Closed · paying soon'], paying: ['✅', 'Paying now'], upcoming: ['📅', 'Upcoming'], season: ['🏆', 'After the season final'], off: ['⏸', 'Switched off'], template: ['⚙️', 'Default for each celebration'] };
function seasonShares(n) { const t = n * (n + 1) / 2; return Array.from({ length: n }, (_, i) => (n - i) / t); }
function seasonPrizeHtml(fan, pool) {
  const amt = pool ? +pool.amount : 200; if (!fan || !fan.length) return '';
  const sh = seasonShares(fan.length);
  return `<section class="sec glass"><h3>🏆 Season prize pool · 🪙${c4(amt)}</h3><p>Paid after the Season 09 final by the final <b>predictions</b> leaderboard. With ${fan.length} members, last place gets 1 share, the next 2 shares … 1st gets ${fan.length} shares (total ${fan.length * (fan.length + 1) / 2}). Projection from today’s table:</p>
    <table class="t4-board"><thead><tr><th>#</th><th>Member</th><th>Points</th><th>Share</th><th>Coins</th></tr></thead><tbody>${fan.map((r, i) => `<tr class="${r.me ? 'me' : ''}"><td>${i + 1}</td><td class="nmc">${mq(r.name)}${r.me ? ' <span class="chip">You</span>' : ''}</td><td>${Math.round(r.pts * 10) / 10}</td><td>${(sh[i] * 100).toFixed(2)}%</td><td style="white-space:nowrap"><b>🪙${c4(Math.floor(amt * sh[i] * 1e4) / 1e4)}</b></td></tr>`).join('')}</tbody></table></section>`;
}
function poolCard(p, admin) {
  const [ic, st] = POOL_ST[p.status] || ['', p.status], amt = +p.amount, ent = +p.entries || 0, me = +p.my_entries || 0;
  const when = p.start_day ? (p.start_day === p.end_day ? `Log in on <b>${fmtDay(p.start_day)}</b>` : `Log in between <b>${fmtDay(p.start_day)}</b> and <b>${fmtDay(p.end_day)}</b>`) + (p.pay_day ? ` · paid from <b>${fmtDay(p.pay_day)}</b>` : '') : '';
  const maths = ent ? `🪙${c4(amt)} × ${me || 'your entries'} ÷ ${ent} entr${ent === 1 ? 'y' : 'ies'}${me ? ` = <b>🪙${c4(Math.floor(amt * me / ent * 1e4) / 1e4)}</b>` : ''}` : 'No eligible fans yet';
  const mine = p.my_paid != null ? `<span class="rw-got">✅ You got 🪙${c4(p.my_paid)}</span>` : me ? `<span class="rw-got">${p.status === 'paying' ? 'Your share is added when you open the site' : 'Projected'}: 🪙${c4(p.my_projected)}</span>` : p.status === 'open' || p.status === 'upcoming' ? '<span class="faint small">Log in during the dates to be eligible</span>' : '';
  return `<div class="rw-pool${p.enabled ? '' : ' off'}"><div class="rw-h"><b>${esc(p.title)}</b><span class="rw-amt">🪙${c4(amt)}</span></div>
    <div class="rw-st">${ic} ${st}${when ? ' · ' + when : ''}</div>${p.note ? `<p class="faint small">${esc(p.note)}</p>` : ''}
    ${p.kind !== 'template' && p.kind !== 'leaderboard' ? `<div class="rw-m"><span>👥 ${p.fans} fan${p.fans === 1 ? '' : 's'} · ${ent} entr${ent === 1 ? 'y' : 'ies'}${p.weighted ? ' (1 per login day)' : ''}</span><span>${maths}</span></div>
    <div class="rw-f">${mine}<button type="button" class="lnk" data-act="poolfans" data-v="${esc(p.id)}" data-n="${esc(p.title)}">See eligible fans</button></div>
    ${+p.paid_fans ? `<div class="faint small">Paid so far: 🪙${c4(p.paid_total)} to ${p.paid_fans} fan${p.paid_fans === 1 ? '' : 's'}</div>` : ''}` : ''}
    ${admin ? `<div class="row" style="margin-top:6px"><button type="button" class="btn sm" data-act="poolset" data-v="${esc(p.id)}" data-a="${amt}" data-e="${p.enabled ? 1 : 0}" data-n="${esc(p.title)}">✏️ Edit amount / on-off</button></div>` : ''}</div>`;
}
VIEWS.rewards = async () => {
  const admin = S.profile.role === 'admin';
  const [pools, feed, act, lg, w] = await Promise.all([api.rewards().catch(() => null), api.rewardFeed().catch(() => []), api.activity().catch(() => null), api.coinLog().catch(() => []), refreshWallet(false)]);
  let fanBoard = null; try { await gamesState(true); fanBoard = seasonTotals().pred; } catch (_) { }
  const mn = mineNow(w);
  const mineSec = w ? `<section class="sec glass rw-mine"><h3>⛏ Gold mining</h3>${mn ? `<div class="rw-mn"><div class="rw-mv"><b data-mine>${c4(mn.got)}</b><span>/ ${c4(mn.cap)}</span></div><div class="rw-bar"><i data-bonusbar style="width:${(mn.got / mn.cap * 100).toFixed(2)}%"></i></div>
      <div class="rw-ms"><span>Rate <b>+${c4(mn.rate)}</b> / hour</span><span data-mine-next></span></div><button type="button" class="btn gold" data-act="claim">…</button>
      <p class="faint small">Mining adds 0.2083 gold every full hour after your last claim and stops when 10.0000 is stored — claim to keep mining.</p></div>` : '<p class="faint">Mining starts after tonight’s upgrade.</p>'}
      <details class="wal-h"><summary>Claim history</summary><div class="list">${lg.filter(r => r.reason === 'mining' || r.reason === 'bonus').slice(0, 20).map(r => `<div class="kvl"><span>${REASON[r.reason]} · ${new Date(r.created_at).toLocaleString([], { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' })}</span><span class="up">+${c4(r.delta)}</span></div>`).join('') || '<p class="faint small">No claims yet.</p>'}</div></details></section>` : '';
  const actSec = act ? `<section class="sec glass"><h3>📊 Fan activity</h3><div class="rw-stats"><div><b>${act.logins_today}</b><span>Logins today</span></div><div><b>${act.online_now}</b><span>Online now</span></div><div><b>${act.eligible_today}</b><span>Eligible for today’s rewards</span></div><div><b>🪙${c4(act.gold_today)}</b><span>Gold given today</span></div></div>
      ${(act.active || []).length ? `<p class="faint small" style="margin-top:8px">Most active (30 days): ${act.active.map(a => `<b>${esc(a.name)}</b> ${a.days}d`).join(' · ')}</p>` : ''}</section>` : '';
  const list = (pools || []).filter(p => admin || (p.kind !== 'template' && p.enabled));
  const live = list.filter(p => ['open', 'waiting', 'paying'].includes(p.status)), up = list.filter(p => p.status === 'upcoming' || p.status === 'season'), tpl = list.filter(p => p.status === 'template' || p.status === 'off');
  const cal = list.filter(p => p.pay_day || p.start_day).sort((a, b) => String(a.start_day || a.pay_day).localeCompare(String(b.start_day || b.pay_day)));
  const poolSec = pools == null ? '<section class="sec glass"><h3>🎁 Reward pools</h3><p class="faint">Reward pools go live after tonight’s upgrade.</p></section>'
    : `<section class="sec glass"><h3>🎁 Reward pools</h3><p>Every pool is shared by the fans who log in during its dates. Your share = pool × your entries ÷ all entries. Shares are added automatically the next time you open the site.</p>${live.map(p => poolCard(p, admin)).join('') || '<p class="faint">No pool is collecting right now.</p>'}</section>
      <section class="sec glass"><h3>📅 Upcoming rewards</h3>${up.map(p => poolCard(p, admin)).join('') || '<p class="faint">Nothing scheduled.</p>'}
      <div class="list rw-cal">${cal.map(p => `<div class="kvl"><span>${esc(p.title)}</span><span>${p.start_day ? fmtDay(p.start_day) + (p.end_day !== p.start_day ? '–' + fmtDay(p.end_day) : '') : ''}${p.pay_day ? ' → paid ' + fmtDay(p.pay_day) : ''}</span></div>`).join('')}</div>
      <p class="faint small">🎂💍 Every member birthday and wedding anniversary gets its own pool (🪙${c4((tpl.find(p => p.id === 'tpl-celebration') || {}).amount || 50)}): log in that day, your share arrives the next day.</p></section>
      ${admin ? `<section class="sec glass"><h3>⚙️ Admin · pools</h3>${tpl.map(p => poolCard(p, true)).join('')}<div class="row"><button type="button" class="btn sm" data-act="pooladd">+ New reward pool</button><button type="button" class="btn sm" data-act="noticeadd">📣 New notification</button><button type="button" class="btn sm" data-act="surveyres">📋 Survey results</button></div></section>` : ''}`;
  const lb = (pools || []).find(p => p.kind === 'leaderboard');
  const seasonSec = fanBoard ? seasonPrizeHtml(fanBoard, lb) + (admin && lb && !+lb.paid_fans ? `<div class="row" style="justify-content:center"><button type="button" class="btn sm red" data-act="payseason" data-v="${esc(lb.id)}" data-a="${lb.amount}" data-u="${fanBoard.map(r => r.who).join(',')}">Admin: pay season prizes now (after the final)</button></div>` : '') : '';
  const feedSec = `<section class="sec glass"><h3>🏅 Recent winners · last 12 hours</h3>${feed.length ? `<div class="list">${feed.map(f => `<div class="kvl"><span>✅ <b>${esc(f.name)}</b> · ${REASON[f.reason] || esc(f.reason)}</span><span class="up">+🪙${c4(f.amount)}</span></div>`).join('')}</div>` : '<p class="faint">No rewards in the last 12 hours.</p>'}</section>`;
  const histSec = `<section class="sec glass"><h3>🧾 My reward history</h3>${lg.length ? `<div class="list">${lg.slice(0, 40).map(r => `<div class="kvl"><span>${REASON[r.reason] || esc(r.reason)} <span class="faint small">${new Date(r.created_at).toLocaleString([], { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' })}</span></span><span class="${r.delta > 0 ? 'up' : 'dn'}">${r.delta > 0 ? '+' : ''}${c4(r.delta)}</span></div>`).join('')}</div>` : '<p class="faint">Nothing yet.</p>'}</section>`;
  const sv = surveyOpen() ? `<section class="sec glass"><h3>📝 LCL survey · ${SV_LABEL}</h3><p>Tell us what you think of the website — 2 minutes.</p><button type="button" class="btn gold" data-act="survey">Open the survey</button></section>` : '';
  return hero('🎁 Rewards & transparency', 'Gold mining, reward pools, season prizes and every calculation in the open.') + `<div class="grid">${mineSec}${actSec}</div>${poolSec}${seasonSec}<div class="grid">${feedSec}${histSec}</div>${sv}`;
};
AFTER.rewards = () => bonusTick();

// coin rain on a claim
function coinRain() {
  if (reduceMotion()) return; const box = document.createElement('div'); box.className = 'coinrain';
  box.innerHTML = Array.from({ length: 26 }, () => `<i style="left:${Math.random() * 100}%;animation-delay:${(Math.random() * 0.8).toFixed(2)}s;animation-duration:${(1.4 + Math.random()).toFixed(2)}s">🪙</i>`).join('');
  document.body.appendChild(box); setTimeout(() => box.remove(), 3000);
}
// live reward ticker (last 12 hours), right to left
async function tickerLoad() {
  const el = $('[data-ticker]'); if (!el) return;
  const rows = await api.rewardFeed().catch(() => []); const box = el.parentElement;
  if (!rows.length) { box.hidden = true; } else {
    const items = rows.map(f => `<span>✅ <b>${esc(f.name)}</b> ${f.reason === 'mining' ? 'earned a mining reward' : f.reason === 'win' ? 'won a fantasy reward' : f.reason === 'birthday' ? 'got a birthday reward' : f.reason === 'anniversary' ? 'got an anniversary reward' : 'received'} · 🪙${c4(f.amount)}</span>`).join('');
    el.innerHTML = items + items; el.style.animationDuration = Math.max(20, rows.length * 5) + 's'; box.hidden = false;
  }
  clearTimeout(tickerLoad.t); tickerLoad.t = setTimeout(tickerLoad, 120000);
}
// notification center
async function noticeCount() {
  const [ns, nu] = await Promise.all([api.notices().catch(() => []), api.notifUnread ? api.notifUnread().catch(() => 0) : 0]), n = ns.filter(x => x.unread).length + (+nu || 0);
  $$('[data-nc]').forEach(e => { e.textContent = n > 99 ? '99+' : n; e.hidden = !n; });
  try { if (navigator.setAppBadge) n ? navigator.setAppBadge(n) : navigator.clearAppBadge(); } catch (_) { }
  return ns;
}
async function openNotices(all) {
  const ns = await noticeCount(), list = all ? ns : ns.filter(x => x.show);
  if (!list.length) { if (all) await modal(`<h4>🔔 Notifications</h4><p class="faint">You’re all caught up.</p><button class="btn" data-v="ok">Close</button>`); return; }
  const ids = list.map(x => x.id);
  const r = await modal(`<div class="ntc"><h4>🔔 Notifications</h4>${list.map(x => `<div class="ntc-i${x.unread ? ' new' : ''}"><b>${esc(x.title)}</b><div class="ntc-b">${esc(x.body).replace(/\n/g, '<br>')}</div><span class="faint small">${new Date(x.starts_at).toLocaleString([], { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' })}</span></div>`).join('')}
    <div class="row ntc-btns"><button class="btn" data-v="hide">Don’t show again</button><button class="btn" data-v="later">Remind me later</button><button class="btn" data-v="details">View details</button><button class="btn gold" data-v="read">Mark as read</button></div></div>`);
  const st = r === 'details' ? 'read' : r === 'hide' || r === 'later' || r === 'read' ? r : all ? 'read' : 'later';
  await api.noticeMark(ids, st).catch(() => { }); noticeCount();
  if (r === 'details') { S.tab = 'rewards'; showTab(); }
}
const showNotices = async () => { await celebrationPopup().catch(() => { }); await openNotices(false).catch(() => { }); };
async function celebrationPopup() {
  const cel = await celebrationsToday(); if (!cel.length) return;
  const d = new Date(Date.now() + 5.5 * 36e5).toISOString().slice(0, 10), k = 'lcl.celpop.' + d; if (ls.get(k)) return; ls.set(k, '1');
  const b = cel.filter(c => c.t === 'bday').map(c => c.n), a = cel.filter(c => c.t === 'anniv').map(c => c.n), j = x => x.join(' & ');
  await modal(`<div class="gift"><div class="gift-e">${b.length ? '🎂' : '💍'}</div><h4>🎉 ${b.length ? 'Birthday' : 'Anniversary'} Celebration</h4>
    ${b.length ? `<p>Today is <b>${esc(j(b))}</b>’s birthday.</p>` : ''}${a.length ? `<p>Today is <b>${esc(j(a))}</b>’s wedding anniversary.</p>` : ''}
    <p>All fans logging in today become eligible. A reward pool of <b>50.0000 gold coins</b> will be shared tomorrow.</p><p class="faint small">Come back tomorrow to claim your share.</p>
    <button class="btn gold" data-v="ok">I’m in! 🎉</button></div>`);
}
// survey 2–11 Jan 2027 (India time) — moved from 12–21 Dec
const SV_FROM = '2026-01-02', SV_LABEL = '2–11 Jan';
const surveyOpen = () => { const t = Date.now(); return t >= Date.parse('2027-01-02T00:00:00+05:30') && t < Date.parse('2027-01-12T00:00:00+05:30'); };
// pops up by itself at most once every 3 days, and never again once answered
async function maybeSurvey() {
  if (!surveyOpen()) return; const last = +(ls.get('lcl.svLater') || 0); if (Date.now() - last < 3 * 864e5) return;
  const mine = await api.surveyMine().catch(() => false); if (mine === false || mine) return;
  // wait 20 s after login and until no other popup (gifts, notices, celebrations) is on screen
  await new Promise(r => setTimeout(r, 20000));
  for (let i = 0; i < 120 && document.querySelector('.modal'); i++) await new Promise(r => setTimeout(r, 1000));
  if (document.querySelector('.modal') || !S.session) return;
  ls.set('lcl.svLater', String(Date.now())); await openSurvey();
}
const SURVEY_Q = [['overall', 'Overall website rating'], ['fantasy', 'Fantasy experience'], ['prediction', 'Prediction experience'], ['auction', 'Auction experience'], ['performance', 'Website speed & performance']];
async function openSurvey() {
  const prev = (await api.surveyMine().catch(() => null)) || {};
  const rate = (k, l) => `<fieldset class="sv-q"><legend>${l}</legend><div class="sv-scale">${[1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map(n => `<label><input type="radio" name="${k}" value="${n}"${String(prev[k] || '') === String(n) ? ' checked' : ''}><span>${n}</span></label>`).join('')}</div></fieldset>`;
  const r = await modal(`<div class="sv"><div class="sv-head"><h4>📝 LCL survey</h4><button type="button" class="sv-x" data-v="" aria-label="Close">✕</button></div>
    <div class="sv-body"><p class="faint small">Tap a number: 1 = poor, 10 = excellent. Everything is optional — about 1 minute.</p>
    ${SURVEY_Q.map(([k, l]) => rate(k, l)).join('')}
    <label class="fld"><span>Favourite feature</span><input name="fav" maxlength="200" placeholder="e.g. Fantasy contests" value="${esc(prev.fav || '')}"></label>
    <label class="fld"><span>Feature you want next</span><input name="req" maxlength="300" placeholder="Your idea" value="${esc(prev.req || '')}"></label>
    <label class="fld"><span>Comments or suggestions</span><textarea name="comments" rows="3" maxlength="1000" placeholder="Anything you'd like to tell us">${esc(prev.comments || '')}</textarea></label></div>
    <div class="sv-foot"><button class="btn" data-v="">Later</button><button class="btn gold" data-v="1">Send ✓</button></div></div>`,
    { collect: m => Object.fromEntries([...SURVEY_Q.map(q => q[0]), 'fav', 'req', 'comments'].map(k => { const c = $(`[name=${k}]:checked`, m), i = $(`[name=${k}]`, m), v = c ? c.value : (i && i.type !== 'radio' ? i.value : ''); return [k, /^\d+$/.test(v) ? +v : v]; })) });
  if (r && r.v) { const { v, ...a } = r; a.suggestions = prev.suggestions || ''; try { await api.surveySubmit(a); toast('Thank you for your feedback! 🙏', 'ok'); } catch (e) { toast(e.message, 'err'); } }
}
async function surveyResults() {
  const rows = await api.surveyAll().catch(e => { toast(e.message, 'err'); return null; }); if (!rows) return;
  const avg = k => { const v = rows.map(r => +r.answers[k]).filter(x => x > 0); return v.length ? (v.reduce((a, b) => a + b, 0) / v.length).toFixed(1) : '—'; };
  await modal(`<h4>📋 Survey results · ${rows.length} response${rows.length === 1 ? '' : 's'}</h4><div class="list">${SURVEY_Q.map(([k, l]) => `<div class="kvl"><span>${l}</span><b>${avg(k)}</b></div>`).join('')}</div>
    <h4 style="margin-top:12px">Requests & suggestions</h4><div class="list" style="max-height:45vh;overflow:auto">${rows.map(r => `<div class="kvl" style="display:block"><b>${esc(r.name)}</b>${['fav', 'req', 'comments', 'suggestions'].filter(k => r.answers[k]).map(k => `<div class="small"><span class="faint">${k}:</span> ${esc(r.answers[k])}</div>`).join('')}</div>`).join('') || '<p class="faint">No responses yet.</p>'}</div><button class="btn" data-v="ok">Close</button>`);
}

// ---- contest results for everyone: every battle, challenge and LCL Battle of matches in the last 14 days
let CB_CACHE = null;
async function contestResultsHtml(only) {
  let rows = []; try { rows = only && CB_CACHE ? CB_CACHE : (CB_CACHE = await api.contestBoard()); } catch (_) { return ''; }
  if (only) rows = rows.filter(r => r.match_id === only); if (!rows.length) return '';
  const byM = {}; rows.forEach(r => { const m = (byM[r.match_id] = byM[r.match_id] || {}), c = (m[r.contest_id] = m[r.contest_id] || { size: r.size, fee: r.fee || 0, no: r.no, priv: r.is_private, settled: r.settled, rows: [] }); c.rows.push(r); });
  const order = Object.keys(byM).sort((a, b) => { const fa = G.fxById[a], fb = G.fxById[b]; return Date.parse(fb?.start || 0) - Date.parse(fa?.start || 0); });
  const rank = c => [3, 5, 10, 100].indexOf(c.size) + (c.priv ? 10 : 0);
  const blocks = order.map(mid => {
    const fx = G.fxById[mid] || {}, r = G.ix.result[mid], cs = Object.values(byM[mid]).sort((a, b) => (b.size === 100) - (a.size === 100) || rank(a) - rank(b) || a.no - b.no);
    const body = cs.map(c => {
      const name = (c.size === 100 ? '👑 LCL Battle' : c.priv ? `🤝 Challenge (${c.size})` : `${C_NAMES[c.size]} #${c.no}`) + (c.fee ? ` · 🪙${c.fee}` : ''), pz = prizeOf(c.size, c.fee);
      const flex = c.fee > 0 && c.size !== 100 && Date.parse(fx.start || 0) >= FLEX_FROM, fansN = new Set(c.rows.map(x => x.who)).size, pay = flex ? payout(c.rows.length, c.fee) : null;
      if (flex ? fansN < 2 : c.rows.length < minOf(c.size, mid)) return `<div class="cr"><div class="cr-h"><b>${name}</b><span class="faint small">${c.rows.length}/${c.size} joined · ${flex ? 'only 1 fan, cancelled' : minOf(c.size, mid) >= c.size ? 'not full, cancelled' : 'not enough to play'}${c.fee ? ' · coins refunded' : ''}</span></div></div>`;
      if (!r) return `<div class="cr"><div class="cr-h"><b>${name}</b><span class="faint small">${c.rows.length} players · waiting for the scorecard</span></div></div>`;
      const st = c.rows.map(x => ({ ...x, team_no: x.team_no || 1, pts: x.players ? fantasyPoints(G.fixF(x), r)?.total || 0 : 0 })).sort((a, b) => b.pts - a.pts), top = st[0].pts;
      return `<div class="cr"><div class="cr-h"><b>${name}</b><span>🏆 ${[...new Set(st.filter(x => x.pts === top).map(x => x.name + (x.is_me ? '|me' : '')))].map(n => `<b class="${n.endsWith('|me') ? 'me' : ''}">${esc(n.replace('|me', ''))}</b>`).join(' & ')} · ${top} pts${pay ? ` · pool 🪙${c4(0.75 * c.rows.length * c.fee)} · top ${pay.length} paid (${pay.map(c4).join(' / ')})` : c.fee ? ` · +${prizeOfOld(c.size, c.fee)} 🪙` : pz ? ` · +${pz} 🪙` : ''}</span></div>
        <details><summary>Standings (${st.length})</summary><ol class="cr-l">${st.map(x => { const kk = mid + '|' + x.who + '|' + x.team_no; TEAMS_SEEN[kk] = TEAMS_SEEN[kk] || (x.players ? G.fixF(x) : null); return `<li class="${x.is_me ? 'me' : ''}"><button type="button" class="lnk-team" data-act="ctteam" data-m="${esc(mid)}" data-w="${esc(x.who)}" data-t="${x.team_no}" data-n="${esc(x.name)}">${mq(x.name)}${x.team_no > 1 ? ' T' + x.team_no : ''}${x.is_me ? ' (you)' : ''} 👁</button><b>${x.pts}</b></li>`; }).join('')}</ol></details></div>`;
    }).join('');
    return `<div class="cr-m"><h4>${esc(tcode(fx.a || ''))} v ${esc(tcode(fx.b || ''))} <span class="faint small">${fx.start ? new Date(fx.start).toLocaleDateString([], { weekday: 'short', day: 'numeric', month: 'short' }) : ''}${r ? '' : ' · scorecard soon'}</span></h4>${body}</div>`;
  }).join('');
  if (only) return `<h4 style="margin-top:14px">🏆 Contests</h4>${blocks.replace(/<h4>[\s\S]*?<\/h4>/, '')}`;
  return `<section class="sec glass"><h3>🏆 Contest results</h3><p>Every battle, challenge and LCL Battle, published when the match scorecard is on the website. Coins are paid automatically.</p>${blocks}</section>`;
}

// ---- admin: keep the voting list in step with the website schedule (runs when an admin signs in)
async function syncFixtures(quiet) {
  const feed = await loadFeed(), have = Object.fromEntries((await api.allMatches()).map(m => [m.match_id, m]));
  const rows = [];
  feed.fixtures.filter(f => f.teams_known && f.start && Date.parse(f.start) > Date.now()).forEach(f => {
    const fm = String(f.format || f.type || ''), pl = +f.playing || (/T10/i.test(fm) ? 10 : /T20|ODI|Test/i.test(fm) ? 11 : 6);
    const row = { match_id: f.id, title: 'LCL S09 · ' + f.title, team_a: f.a, team_b: f.b, starts_at: new Date(f.start).toISOString(), ...(pl > 6 ? { playing: pl } : {}) }, h = have[f.id];
    if (!h) rows.push({ ...row, open: true, result: null });
    else if (Date.parse(h.starts_at) !== Date.parse(row.starts_at) || h.team_a !== row.team_a || h.team_b !== row.team_b || h.title !== row.title) rows.push({ ...h, ...row });
  });
  if (rows.length) await api.saveMatches(rows);
  if (!quiet || rows.length) toast(rows.length ? `Schedule synced from the website: ${rows.length} match${rows.length === 1 ? '' : 'es'} added or updated` : 'Schedule already up to date', 'ok');
  return rows.length;
}

// ---- events for the games
document.addEventListener('change', e => {
  const s = e.target.closest && e.target.closest('[data-g]');
  if (s && G) { const d = G.draft[s.dataset.m]; d[s.dataset.g] = s.value; const b = $(`[data-act=gsave][data-m="${CSS.escape(s.dataset.m)}"]`), mine = G.P[s.dataset.m] || {}; if (b) b.disabled = !(d.pick && ['pick', 'potm', 'top_bat', 'top_bowl'].some(k => (d[k] || '') !== (mine[k] || ''))); return; }
  const fm = e.target.closest && e.target.closest('[data-fxm]');
  if (fm && G) { const saved = G.FM[fm.value]; FX = { mid: fm.value, team: 1, players: [...(saved?.players || [])], subs: [...(saved?.subs || [])], c: saved?.captain || '', vc: saved?.vice || '', saved }; drawFX(); }
});
async function gamesClick(act, el, v) {
  if (act === 'gpick') { const d = G.draft[el.dataset.m]; d.pick = v; const card = el.closest('.match'); $$('.pick', card).forEach(b => { const on = b.dataset.v === v; b.classList.toggle('me', on); b.setAttribute('aria-pressed', on); }); const b = $('[data-act=gsave]', card), mine = G.P[el.dataset.m] || {}; b.disabled = !['pick', 'potm', 'top_bat', 'top_bowl'].some(k => (d[k] || '') !== (mine[k] || '')); return true; }
  if (act === 'gsave') { const m = el.dataset.m, d = G.draft[m]; busy(el, true); await api.savePrediction({ match_id: m, pick: d.pick, potm: d.potm || null, top_bat: d.top_bat || null, top_bowl: d.top_bowl || null }); delete G.draft[m]; toast('Your picks are saved', 'ok'); showTab(); return true; }
  if (act === 'claim') { await claimBonus(el); return true; }
  if (act === 'coins') { S.tab = 'rewards'; showTab(); return true; }
  if (act === 'notices') { await openBell(); return true; }
  if (act === 'poolfans') { const rows = await api.poolFans(v).catch(e => { toast(e.message, 'err'); return null; }); if (rows) await modal(`<h4>Eligible fans · ${esc(el.dataset.n || '')}</h4><div class="list" style="max-height:55vh;overflow:auto">${rows.length ? rows.map(r => `<div class="kvl"><span>${esc(r.name)}</span><span>${r.entries} entr${r.entries === 1 ? 'y' : 'ies'}${r.paid != null ? ` · paid 🪙${c4(r.paid)}` : ''}</span></div>`).join('') : '<p class="faint">No eligible fans yet.</p>'}</div><button class="btn" data-v="ok">Close</button>`); return true; }
  if (act === 'poolset') { const cur = el.dataset; const r = await modal(`<h4>Edit pool</h4><p class="muted small">${esc(cur.n)}</p><label class="fld"><span>Amount (gold coins)</span><input name="amt" type="number" min="0" step="0.0001" value="${esc(cur.a)}"></label><label class="fld"><span><input type="checkbox" name="en" ${cur.e === '1' ? 'checked' : ''}> Enabled</span></label><div class="row"><button class="btn" data-v="">Cancel</button><button class="btn gold" data-v="1">Save</button></div>`, { collect: m => ({ amt: +$('[name=amt]', m).value, en: $('[name=en]', m).checked }) });
    if (r && r.v) { try { await api.poolSet(v, r.amt, r.en); toast('Pool saved ✓', 'ok'); showTab(); } catch (e) { toast(e.message, 'err'); } } return true; }
  if (act === 'pooladd') { const r = await modal(`<h4>New reward pool</h4><label class="fld"><span>Title</span><input name="t" maxlength="80" placeholder="🎉 Final day reward"></label><label class="fld"><span>Amount (gold coins)</span><input name="a" type="number" min="0" step="0.0001" value="50"></label><label class="fld"><span>Fans who log in from</span><input name="s" type="date"></label><label class="fld"><span>until (inclusive)</span><input name="e" type="date"></label><label class="fld"><span>Pay from</span><input name="p" type="date"></label><label class="fld"><span><input type="checkbox" name="w"> Every login day is one entry</span></label><label class="fld"><span>Note</span><input name="n" maxlength="300"></label><div class="row"><button class="btn" data-v="">Cancel</button><button class="btn gold" data-v="1">Create</button></div>`, { collect: m => ({ title: $('[name=t]', m).value, amount: +$('[name=a]', m).value, start: $('[name=s]', m).value, end: $('[name=e]', m).value, pay: $('[name=p]', m).value, weighted: $('[name=w]', m).checked, note: $('[name=n]', m).value, kind: 'event' }) });
    if (r && r.v) { try { await api.poolAdd(r); toast('Pool created ✓', 'ok'); showTab(); } catch (e) { toast(e.message, 'err'); } } return true; }
  if (act === 'noticeadd') { const r = await modal(`<h4>New notification</h4><label class="fld"><span>Title</span><input name="t" maxlength="120"></label><label class="fld"><span>Message</span><textarea name="b" rows="5" maxlength="2000"></textarea></label><label class="fld"><span>Show until (optional)</span><input name="e" type="datetime-local"></label><div class="row"><button class="btn" data-v="">Cancel</button><button class="btn gold" data-v="1">Publish</button></div>`, { collect: m => ({ t: $('[name=t]', m).value, b: $('[name=b]', m).value, e: $('[name=e]', m).value }) });
    if (r && r.v && r.t && r.b) { try { await api.noticeAdd('update', r.t, r.b, r.e ? new Date(r.e).toISOString() : null); toast('Notification published ✓', 'ok'); } catch (e) { toast(e.message, 'err'); } } return true; }
  if (act === 'payseason') { const ids = (el.dataset.u || '').split(',').filter(Boolean); if (!ids.length) return true;
    if (!await confirmBox('Pay season prizes now?', `This pays the ${c4(el.dataset.a)} coin season pool to ${ids.length} members by their current predictions leaderboard rank. It can only be done once.`, 'Pay now')) return true;
    try { const n = await api.paySeason(v, ids); toast(`Paid ${n} members ✓`, 'ok'); showTab(); } catch (e) { toast(e.message, 'err'); } return true; }
  if (act === 'survey') { await openSurvey(); return true; }
  if (act === 'surveyres') { await surveyResults(); return true; }
  if (act === 'pttm') { S.cache.ptTeam = v; showTab(); return true; }
  if (act === 'fxtab') { S.cache.fxTab = v; CB_CACHE = null; showTab(); return true; }
  if (act === 'fxfin') { S.cache.fxFin = S.cache.fxFin === v ? '__none' : v; showTab(); return true; }
  if (act === 'ctteam') { await teamView(el.dataset.m, el.dataset.w, el.dataset.n, +(el.dataset.t || 1)); return true; }
  if (act === 'cttier') { (S.cache.ctTier = S.cache.ctTier || {})[FX.mid + '|' + v] = +el.dataset.f; $('#fxct').innerHTML = ''; drawContests(); return true; }
  if (act === 'chadd') { const tm = await pickTeam(FX.mid, 'Add another team to this challenge', 0, (el.dataset.x || '').split(',').filter(Boolean)); if (!tm) return true; busy(el, true); try { await api.joinChallenge(v, tm); toast(`Team ${tm} added to the challenge ✓`, 'ok'); refreshWallet(false); } catch (e) { toast(e.message, 'err'); } $('#fxct').innerHTML = ''; drawContests(); return true; }
  if (act === 'ctswitch') {
    const tm = await pickTeam(FX.mid, 'Change the team playing in this contest', +el.dataset.t); if (!tm || tm === +el.dataset.t) return true;
    busy(el, true); try { await api.switchTeam(+v, tm); toast(`Team ${tm} now plays in this contest ✓`, 'ok'); } catch (e) { toast(e.message, 'err'); } finally { $('#fxct').innerHTML = ''; drawContests(); } return true;
  }
  if (act === 'ctleave') {
    const myTs = (el.dataset.t || '').split(',').filter(Boolean).map(Number); let tm = null;
    if (myTs.length > 1) {
      const ch = await modal(`<div class="sw"><h4>Leave ${esc(el.dataset.n)}</h4><p class="muted small">Choose which team to take out. Its entry comes back. Your other teams stay in.</p><div class="sw-l">${myTs.map(t => `<button type="button" class="sw-p" data-v="${t}"><span class="tno big">T${t}</span><span><b>Take out Team ${t}</b></span></button>`).join('')}<button type="button" class="sw-p" data-v="all"><span class="tno big">All</span><span><b>Take out all my teams (${myTs.length})</b></span></button></div><div class="row" style="margin-top:12px"><button class="btn" data-v="">Cancel</button></div></div>`);
      if (!ch) return true; tm = ch === 'all' ? null : +ch;
    } else if (!await confirmBox(`Leave ${el.dataset.n}?`, 'You can leave because this contest isn’t full yet. Your coin comes back if you paid one. You can join again later.', 'Leave', 'red')) return true;
    busy(el, true);
    try { const back = await api.leaveContest(+v, tm); toast(`${tm ? `Team ${tm} left` : 'You left'} ${el.dataset.n}${back ? ` · ${back} coin${back === 1 ? '' : 's'} back` : ''}`, 'ok'); await refreshWallet(false); }
    catch (e) { toast(e.message, 'err'); }
    finally { $('#fxct').innerHTML = ''; drawContests(); }
    return true;
  }
  if (act === 'ctneed') {
    const miss = fxMissing(); toast('⚠️ Save your team first: ' + miss.map(x => x.replace(/<[^>]+>/g, '')).join(' → '), 'err');
    const m = G.ms.find(x => x.match_id === FX.mid), R = fxRule(m);
    const go = FX.players.length < R.size || (FX.subs || []).length < R.subs ? $('#fxm .fx-pool') : $('#fxm .xi')?.closest('section');
    (go || $('#fxm .fbar'))?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    if (go) { go.classList.remove('flash'); void go.offsetWidth; go.classList.add('flash'); }
    return true;
  }
  if (act === 'fxteam') {
    const TS = S.cache.fxTeam = S.cache.fxTeam || {}, mine = G.FMS[FX.mid] || [];
    let n = v === 'new' ? [1, 2, 3, 4].find(k => !mine.some(t => t.team_no === k)) : +v; if (!n) { toast('You already have 4 teams for this match.', 'err'); return true; }
    const sv = mine.find(t => t.team_no === n) || null, copy = v === 'new' && FX.players.length ? FX : null;
    TS[FX.mid] = n;
    FX = { mid: FX.mid, team: n, pt: FX.pt, players: [...(sv ? sv.players : copy ? copy.players : [])], subs: [...(sv ? sv.subs || [] : copy ? copy.subs || [] : [])], c: sv ? sv.captain : copy ? copy.c : '', vc: sv ? sv.vice : copy ? copy.vc : '', saved: sv };
    if (v === 'new') toast(`Team ${n}: ${copy ? 'started as a copy of your current team — change players, C or VC, then Save team' : 'pick your players, then Save team'}`, 'ok');
    drawFX(); return true;
  }
  if (act === 'fxdelteam') {
    if (!await confirmBox(`Delete Team ${v}?`, 'This removes this team for this match. A team playing in a contest can’t be deleted — switch that contest to another team first.', 'Delete', 'red')) return true;
    busy(el, true); try { await api.deleteTeam(FX.mid, +v); toast(`Team ${v} deleted`, 'ok'); delete (S.cache.fxTeam || {})[FX.mid]; } catch (e) { toast(e.message, 'err'); } finally { showTab(); } return true;
  }
  if (act === 'fxpt') { FX.pt = +v; drawFX(); return true; }
  if (act === 'fxsubup') { FX.subs = [v, ...FX.subs.filter(x => x !== v)]; drawFX(); return true; }
  if (act === 'fxtostart') {
    const out = await modal(`<div class="sw"><h4>Bring ${esc(pname(v))} into your playing ${FX.players.length}</h4><p class="muted small">Who goes to the bench? Only ${esc(tcode(G.ix.player[v]?.team))} players can swap, so you keep 1 sub from each team.</p><div class="sw-l">${FX.players.filter(id => G.ix.player[id]?.team === G.ix.player[v]?.team).map(id => `<button type="button" class="sw-p" data-v="${esc(id)}"><span><b>${esc(pname(id))}</b><small>${id === FX.c ? 'Captain — you’ll need a new C' : id === FX.vc ? 'Vice-captain — you’ll need a new VC' : esc(G.ix.player[id]?.code || '')}</small></span></button>`).join('')}</div><div class="row" style="margin-top:12px"><button class="btn" data-v="">Cancel</button></div></div>`);
    if (!out) return true;
    FX.players[FX.players.indexOf(out)] = v; FX.subs[FX.subs.indexOf(v)] = out; if (FX.c === out) FX.c = ''; if (FX.vc === out) FX.vc = '';
    drawFX(); toast(`${pname(v)} is in your playing ${FX.players.length} · ${pname(out)} is now a sub`, 'ok'); return true;
  }
  if (act === 'fxswap') {
    const m = G.ms.find(x => x.match_id === FX.mid), R0 = fxRule(m), R = { max_one_team: R0.maxOne }, out = v, isSub = (FX.subs || []).includes(out), all = [...FX.players, ...(FX.subs || [])];
    const role = FX.c === out ? ' (C)' : FX.vc === out ? ' (VC)' : '';
    const recent = id => { const p = G.ix.player[id]; let last = null; G.feed.results.forEach(r => { if (r.points[id] != null && (r.a === p.team || r.b === p.team)) last = r.points[id]; }); return last; };
    const subOther = isSub ? FX.subs.filter(x => x !== out).map(x => G.ix.player[x]?.team)[0] : null;
    const teams = squadOf(m).filter(t => !isSub || t.name !== subOther).map(t => { const n = all.filter(id => id !== out && G.ix.player[id]?.team === t.name).length, full = n >= R.max_one_team;
      const opts = t.players.filter(p => !all.includes(p.id));
      return `<div class="sw-t"><b>${esc(tcase(t.name))}</b>${full ? `<span class="faint small">${R0.subs ? `need ${R0.minEach} from the other team` : `max ${R.max_one_team} from one team`}</span>` : ''}</div><div class="sw-l">${opts.map(p => { const lp = recent(p.id);
        return `<button type="button" class="sw-p" data-v="${esc(p.id)}" ${full ? 'disabled' : ''}>${p.photo ? `<img src="${esc(p.photo)}" alt="" loading="lazy">` : `<span class="sw-i">${esc(initials(p.name))}</span>`}<span><b>${esc(p.name)}</b><small>${p.src === 'auction' ? 'Yet to play in S09' : lp != null ? `Last match: ${lp} pts` : ''}</small></span></button>`; }).join('') || '<p class="faint small">Everyone from this team is already in your 6.</p>'}</div>`; }).join('');
    const pick = await modal(`<div class="sw"><h4>Swap ${esc(pname(out))}${role}</h4><p class="muted small">Tap the player who comes in.${role ? ` They become your ${role.includes('VC') ? 'vice-captain' : 'captain'}.` : ''}</p>${teams}
      <div class="row" style="justify-content:space-between;margin-top:12px"><button class="btn" data-v="">Cancel</button><button class="btn sm" data-v="__rm">Just remove ${esc(pname(out))}</button></div></div>`, { check: b => !b.disabled });
    if (!pick) return true;
    if (isSub) { const k = FX.subs.indexOf(out); if (pick === '__rm') FX.subs.splice(k, 1); else FX.subs[k] = pick; drawFX(); if (pick !== '__rm') toast(`${pname(out)} ⇄ ${pname(pick)} · tap Update team to save`, 'ok'); return true; }
    const i = FX.players.indexOf(out);
    if (pick === '__rm') { FX.players.splice(i, 1); if (FX.c === out) FX.c = ''; if (FX.vc === out) FX.vc = ''; toast('Removed. Pick a new player from the lists below.', 'ok'); drawFX(); setTimeout(() => $('#fxm .fx-pool')?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 60); return true; }
    FX.players[i] = pick; if (FX.c === out) FX.c = pick; if (FX.vc === out) FX.vc = pick;
    drawFX(); toast(`${pname(out)} ⇄ ${pname(pick)} · tap Update team to save`, 'ok'); return true;
  }
  if (act === 'fxpick') {
    const R = fxRule(G.ms.find(x => x.match_id === FX.mid)), i = FX.players.indexOf(v), j = (FX.subs || []).indexOf(v);
    const all = [...FX.players, ...(FX.subs || [])], tm = G.ix.player[v]?.team;
    if (i >= 0) { FX.players.splice(i, 1); if (FX.c === v) FX.c = ''; if (FX.vc === v) FX.vc = ''; }
    else if (j >= 0) FX.subs.splice(j, 1);
    else if (all.length >= R.total) toast(`Your ${R.subs ? `${R.size} + ${R.subs} subs are` : `${R.size} players are`} full — tap ⇄ Swap to change someone.`, 'err');
    else if (all.filter(id => G.ix.player[id]?.team === tm).length >= R.maxOne) toast(R.subs ? `At least ${R.minEach} players must come from each team (max ${R.maxOne} from one team).` : `At most ${R.maxOne} players from one team.`, 'err');
    else if (FX.players.length < R.size && R.subs && FX.players.filter(id => G.ix.player[id]?.team === tm).length >= R.maxOne - 1) toast(`At most ${R.maxOne - 1} of your playing ${R.size} from one team — each team also gets 1 sub (max ${R.maxOne} in all).`, 'err');
    else if (FX.players.length < R.size) FX.players.push(v);
    else if ((FX.subs || []).some(id => G.ix.player[id]?.team === tm)) toast(`Your 2 subs must be from different teams — Sub 2 must be from the other team.`, 'err');
    else { FX.subs = FX.subs || []; FX.subs.push(v); }
    drawFX(); if (FX.players.length + (FX.subs || []).length === R.total && i < 0 && j < 0) setTimeout(() => $('#fxm .xi')?.closest('section')?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 60); return true;
  }
  if (act === 'ctjoin') { const ex = (el.dataset.x || '').split(',').filter(Boolean); const tm = await pickTeam(FX.mid, ex.length ? `Add another team to this ${v}-player battle` : `Join the ${v}-player battle`, 0, ex); if (!tm) return true; busy(el, true); try { await api.joinContest(FX.mid, +v, tm, el.dataset.f !== '' && el.dataset.f != null ? +el.dataset.f : null); toast(ex.length ? `Team ${tm} added to the ${v}-player battle ✓` : `You joined a ${v}-player contest ✓ You can be in up to 4 per match.`, 'ok'); refreshWallet(false); } catch (e) { toast(e.message, 'err'); } $('#fxct').innerHTML = ''; drawContests(); return true; }
  if (act === 'ctnew') { const m0 = G.ms.find(x => x.match_id === FX.mid); let fee = null;
    if (feeFor(m0)) { const coinsNow = S.wallet ? S.wallet.coins : 0; const pick = await modal(`<div class="sw"><h4>${v}-player challenge · entry</h4><p class="muted small">Everyone who joins pays the same. The winner gets ${({ 2: '1.5×', 3: '2×', 5: '3×', 10: '5×' })[v]} the entry${+v === 2 ? ' (a tie gives both their entry back)' : ''}.</p><div class="sw-l">${tiersOf(v).map(t => `<button type="button" class="sw-p" data-v="${t}" ${coinsNow >= t ? '' : 'disabled'}><span class="tno big">🪙${t}</span><span><b>${t} coin${t === 1 ? '' : 's'} entry</b><small>Winner gets 🏆 ${prizeOf(+v, t)} coins${coinsNow >= t ? '' : ' · not enough coins'}</small></span></button>`).join('')}</div><div class="row" style="margin-top:12px"><button class="btn" data-v="">Cancel</button></div></div>`, { check: b => !b.disabled }); if (!pick) return true; fee = +pick; }
    const tm = await pickTeam(FX.mid, `Create a ${v}-player challenge`); if (!tm) return true; busy(el, true); try { const code = await api.createChallenge(FX.mid, +v, tm, fee); toast(`Challenge created: code ${code}. Send it to your friends!`, 'ok'); refreshWallet(false); } catch (e) { toast(e.message, 'err'); } $('#fxct').innerHTML = ''; drawContests(); return true; }
  if (act === 'ctcode') { const i = $('[name=ctcode]'); busy(el, true); await joinByCode(i && i.value); return true; }
  if (act === 'fxopen') { S.cache.fxMid = v; S.cache.fxView = 'build'; S.tab = 'fantasy'; window.scrollTo({ top: 0, behavior: 'smooth' }); showTab(); return true; }
  if (act === 'fxlist') { S.cache.fxView = 'list'; window.scrollTo({ top: 0, behavior: 'smooth' }); showTab(); return true; }
  if (act === 'fxc') { FX.c = v; if (FX.vc === v) FX.vc = ''; drawFX(); return true; }
  if (act === 'fxvc') { FX.vc = v; if (FX.c === v) FX.c = ''; drawFX(); return true; }
  if (act === 'fxsave' && el.dataset.ready !== '1') {
    const m = G.ms.find(x => x.match_id === FX.mid), R = fxRule(m), all = [...FX.players, ...(FX.subs || [])];
    const msg = FX.players.length < R.size ? `Pick ${R.size - FX.players.length} more player${R.size - FX.players.length === 1 ? '' : 's'} from the team lists below.`
      : (FX.subs || []).length < R.subs ? `Pick ${R.subs - FX.subs.length} sub${R.subs - FX.subs.length === 1 ? '' : 's'} (1 from each team) from the lists below.`
      : !FX.c || !FX.vc ? `Almost done! Tap ${!FX.c && !FX.vc ? 'C next to your captain and VC next to your vice-captain' : !FX.c ? 'C next to your captain' : 'VC next to your vice-captain'}, then Save team.`
      : 'Check your team: at least 3 players from each team, and subs from different teams.';
    toast(msg, 'err');
    const go = FX.players.length < R.size || (FX.subs || []).length < R.subs ? $('#fxm .fx-pool') : $('#fxm .xi')?.closest('section');
    go?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    if (go && !(FX.players.length < R.size)) { go.classList.remove('flash'); void go.offsetWidth; go.classList.add('flash'); }
    return true;
  }
  if (act === 'fxsave') { busy(el, true); await api.saveFantasyMatch({ match_id: FX.mid, team_no: FX.team || 1, players: FX.players, ...(FX.subs && FX.subs.length ? { subs: FX.subs } : {}), captain: FX.c, vice: FX.vc }); PSTATS[FX.mid] = null; toast(`Team ${FX.team || 1} saved ✓ You can change it any time until ${lockTxt(G.ms.find(x => x.match_id === FX.mid) || { starts_at: new Date().toISOString() })}`, 'ok'); const pend = ls.get('lcl.join'); if (pend) return joinByCode(pend), true; showTab(); return true; }
  if (act === 'fsync') { busy(el, true); await syncFixtures(false); showTab(); return true; }
  return false;
}

// ---- Top 4 prediction league (everyone)
let T4 = null;
const tcase = t => String(t || '').toLowerCase().replace(/\b\w/g, c => c.toUpperCase());
VIEWS.top4 = async () => {
  const st = await api.top4Settings().catch(() => ({ open: false }));
  if (!st || !st.season || !(st.teams || []).length) return hero('Top 4 pick', 'The top-4 prediction league isn’t open yet.') + `<div class="sec glass empty"><b>Coming soon</b>Pick the four teams that will finish in the S09 top 4.</div>`;
  const [mine, board, tally] = await Promise.all([api.myTop4(st.season).catch(() => null), api.top4Board(st.season).catch(() => []), api.top4Tally(st.season).catch(() => [])]);
  const lockT = Date.parse(st.lock_at), locked = !st.open || !(Date.now() < lockT), res = st.result || [];
  T4 = { st, picks: mine ? [...mine.picks] : ['', '', '', ''], saved: mine ? [...mine.picks] : null, locked };
  const lockTxt = isFinite(lockT) ? new Date(lockT).toLocaleString([], { weekday: 'short', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' }) : '';
  const members = tally[0]?.members || board.length || 0;
  const tallyHtml = tally.length ? `<div class="t4-tally">${tally.map(r => `<div><span>${esc(tcase(r.team))}</span><i style="--w:${Math.round(r.n / Math.max(1, r.members) * 100)}%"></i><b>${Math.round(r.n / Math.max(1, r.members) * 100)}%</b></div>`).join('')}</div>` : '<p class="faint">No picks yet — be the first.</p>';
  const boardHtml = board.length ? `<table class="t4-board"><thead><tr><th>#</th><th>Member</th>${locked ? '<th>Top 4</th>' : ''}${res.length ? '<th>Correct</th><th>Exact</th><th>Score</th>' : ''}</tr></thead><tbody>${board.map((r, i) => `<tr class="${r.is_me ? 'me' : ''}"><td>${i + 1}</td><td class="nmc">${mq(r.name)}${r.is_me ? ' <span class="chip">You</span>' : ''}</td>${locked ? `<td class="small">${(r.picks || []).map((x, k) => `${k + 1}. ${esc(tcase(x))}`).join(' · ')}</td>` : ''}${res.length ? `<td>${r.correct}/4</td><td>${r.exact}</td><td><b>${r.score}</b></td>` : ''}</tr>`).join('')}</tbody></table>` : '<p class="faint">The leaderboard appears once members start picking.</p>';
  return hero('Top 4 pick · ' + esc(st.season), res.length ? `Final top 4: <b style="color:var(--gold)">${res.map(tcase).map(esc).join(', ')}</b>` : locked ? 'Picks are locked. Scores appear when the league stage ends.' : `Pick the four teams that finish in the top 4, in order. Picks lock <b style="color:var(--gold)">${esc(lockTxt)}</b>.`) +
    `<div class="grid t4"><section class="sec glass"><h3>${locked ? 'Your top 4' : mine ? 'Your top 4 (you can change it until the lock)' : 'Make your pick'}</h3><div id="t4-form"></div>
      <p class="faint small" style="margin-top:10px">Scoring: 3 points for each team that finishes in the top 4, +2 more if it’s in the exact position (max 20). Ties go to whoever picked first.</p></section>
     <section class="sec glass"><h3>${locked ? 'Leaderboard' : `Most-picked teams <span class="faint small">(${members} member${members === 1 ? '' : 's'})</span>`}</h3>${locked ? boardHtml : tallyHtml}
      ${!locked && board.length ? `<p class="faint small" style="margin-top:10px">Everyone’s picks are revealed when picks lock.</p>` : ''}</section></div>`;
};
AFTER.top4 = () => drawTop4();
function drawTop4() {
  const el = $('#t4-form'); if (!el || !T4) return;
  const teams = T4.st.teams || [], ch = T4.picks, dirty = JSON.stringify(ch) !== JSON.stringify(T4.saved), full = ch.every(Boolean) && new Set(ch).size === 4;
  el.innerHTML = `<ol class="t4-picks">${ch.map((v, i) => `<li><label><span>${['1st', '2nd', '3rd', '4th'][i]}</span><select data-t4="${i}" ${T4.locked ? 'disabled' : ''}><option value="">Choose a team</option>${teams.map(t => `<option value="${esc(t)}" ${v === t ? 'selected' : ''} ${v !== t && ch.includes(t) ? 'disabled' : ''}>${esc(tcase(t))}</option>`).join('')}</select></label></li>`).join('')}</ol>
    ${T4.locked ? '' : `<button class="btn gold" data-act="t4save" ${full && dirty ? '' : 'disabled'}>${T4.saved ? 'Update my pick' : 'Lock in my top 4'}</button>${T4.saved && !dirty ? ' <span class="faint small">Saved ✓</span>' : ''}`}`;
}
document.addEventListener('change', e => { const s = e.target.closest && e.target.closest('[data-t4]'); if (!s || !T4) return; T4.picks[+s.dataset.t4] = s.value; drawTop4(); });

// ---- Fantasy XI (everyone)
let F = null;
VIEWS._fantasyOld = async () => {
  const st = await api.fantasySettings();
  const mine = st.season ? await api.myFantasy(st.season) : null;
  F = { st, team_name: mine?.team_name || '', players: [...(mine?.players || [])], c: mine?.captain || '', vc: mine?.vice_captain || '', filter: 'All', q: '', saved: mine };
  if (!st.open) {
    const byId = Object.fromEntries((st.pool || []).map(p => [p.id, p]));
    return hero(esc(st.title || 'LCL Fantasy'), 'Team selection is closed right now.') + `<div class="sec glass empty"><b>${mine ? 'Your XI is locked in' : 'Fantasy opens soon'}</b>${mine ? '' : 'You’ll be able to pick your XI here as soon as the league opens team selection.'}</div>` +
      (mine ? `<div class="sec glass"><h3>${esc(mine.team_name)}</h3><p>Captain ${esc(byId[mine.captain]?.name || mine.captain)} · Vice-captain ${esc(byId[mine.vice_captain]?.name || mine.vice_captain)}</p><div class="xi">${mine.players.map(id => `<span class="p">${esc(byId[id]?.name || id)}</span>`).join('')}</div></div>` : '');
  }
  return hero(esc(st.title || 'LCL Fantasy'), `Pick ${st.size || 11} players, then choose your captain (2× points) and vice-captain (1.5×).`) + `<div id="fx"></div>`;
};

function drawFantasy() {
  const st = F.st, size = st.size || 11, pool = st.pool || [], byId = Object.fromEntries(pool.map(p => [p.id, p]));
  const cats = ['All', ...new Set(pool.map(p => p.cat).filter(Boolean))];
  const shown = pool.filter(p => (F.filter === 'All' || p.cat === F.filter) && (!F.q || p.name.toLowerCase().includes(F.q.toLowerCase())));
  const ready = F.players.length === size && F.c && F.vc && F.c !== F.vc && F.team_name.trim().length >= 2;
  $('#fx').innerHTML = `<div class="fbar glass"><span class="count">${F.players.length}<small>/${size}</small></span><span class="muted small">${F.c ? 'C: ' + esc(byId[F.c]?.name) : 'Choose a captain'} · ${F.vc ? 'VC: ' + esc(byId[F.vc]?.name) : 'and vice-captain'}</span><span class="sp"></span><button class="btn gold" data-act="fsave" ${ready ? '' : 'disabled'}>${F.saved ? 'Update team' : 'Save team'}</button></div>
    <section class="sec glass"><h3>Your XI</h3><p>Tap C or VC to set your captain and vice-captain.</p>
      <label class="fld" style="max-width:360px"><span>Team name</span><input name="fteam" maxlength="30" value="${esc(F.team_name)}" placeholder="e.g. Desert Strikers"></label>
      <div class="xi">${F.players.length ? F.players.map(id => `<span class="p">${esc(byId[id]?.name || id)}<button class="cv${F.c === id ? ' on' : ''}" data-act="fc" data-v="${esc(id)}" aria-label="Captain">C</button><button class="cv vc${F.vc === id ? ' on' : ''}" data-act="fvc" data-v="${esc(id)}" aria-label="Vice-captain">VC</button><button class="cv" data-act="fpick" data-v="${esc(id)}" aria-label="Remove">✕</button></span>`).join('') : '<span class="faint">No players picked yet.</span>'}</div></section>
    <section class="sec glass"><h3>Player pool</h3><p>${pool.length} players</p>
      <div class="search"><input class="inp" name="fq" placeholder="Search players…" value="${esc(F.q)}"></div>
      <div class="filters">${cats.map(c => `<button data-act="ffilter" data-v="${esc(c)}" class="${F.filter === c ? 'on' : ''}">${esc(c)}</button>`).join('')}</div>
      <div class="pool">${shown.map(p => `<button class="pl${F.players.includes(p.id) ? ' on' : ''}" data-act="fpick" data-v="${esc(p.id)}" aria-pressed="${F.players.includes(p.id)}"><b>${esc(p.name)}</b><span class="row" style="gap:6px">${p.cat ? `<span class="cat ${esc(p.cat)}">${esc(p.cat)}</span>` : ''}<span class="faint small">${esc(p.nat || '')}</span></span></button>`).join('') || '<p class="faint">No players match.</p>'}</div></section>`;
}

// ---- Profile (everyone)
VIEWS.profile = async () => {
  const p = S.profile;
  return `<section class="sec glass"><h3>Your profile</h3><p>Only you and LCL admins can see your mobile number and email.</p>
    <div class="photo">${avatar(S.photo, p.full_name)}<div><label class="btn sm blue" style="cursor:pointer">Upload photo<input type="file" accept="image/jpeg,image/png,image/webp" data-act="photo" hidden></label>
      <p class="faint small" style="margin:8px 0 0">Square crop, up to 512 px. JPG, PNG or WebP.</p></div></div>
    <form data-form="profile" novalidate style="max-width:520px"><p class="err" role="alert"></p>
      <label class="fld"><span>Full name</span><input name="full_name" required minlength="2" maxlength="80" value="${esc(p.full_name)}" autocomplete="name"></label>
      ${mobileField('mobile', p.mobile)}
      <label class="fld"><span>Email</span><input value="${esc(realEmail(p.email) || 'Not added')}" readonly></label>
      <dl class="kv" style="margin:0 0 18px"><dt>Role</dt><dd><span class="chip ${p.role}">${esc(roleName(p.role))}</span>${p.team ? ` <span class="muted">· ${esc(p.team)}</span>` : ''}</dd><dt>Member since</dt><dd>${new Date(p.created_at).toLocaleDateString('en-GB', { month: 'long', year: 'numeric' })}</dd></dl>
      <button class="btn gold">Save changes</button></form></section>`;
};

// ---- Security (everyone)
VIEWS.security = async () => {
  const has = await api.hasPassword();
  return `<section class="sec glass"><h3>${has ? 'Change password' : 'Set a password'}</h3><p>${has ? 'Use at least 8 characters with uppercase, lowercase, a number and a symbol.' : 'You sign in with Google. Set a password to also sign in with your mobile number.'}</p>
    <form data-form="password" novalidate style="max-width:440px"><p class="err" role="alert"></p>${has ? pwField('current', 'Current password') : ''}${pwField('password', 'New password', { meter: true, auto: 'new-password' })}${pwField('confirm', 'Confirm new password', { auto: 'new-password' })}
    <button class="btn gold">${has ? 'Update password' : 'Set password'}</button></form></section>
    <section class="sec glass"><h3>Sessions</h3><p>${REM.on() ? '“Remember me” is on: you stay signed in on this device until you sign out.' : `“Remember me” is off: you’re signed out when the browser closes or after ${esc(CFG.idleMinutes)} minutes without activity.`}</p>
    <div class="row"><button class="btn" data-act="logout">Sign out of this device</button><button class="btn red" data-act="logoutall">Sign out of all devices</button></div></section>`;
};

// ---- Team (owner: own team; admin: any team)
VIEWS.team = async () => {
  const p = S.profile, admin = p.role === 'admin';
  const team = admin ? (S.cache.adminTeam || '') : p.team;
  if (!admin && !team) return `<div class="sec glass empty"><b>No team assigned yet</b>An LCL admin will link your account to your team.</div>`;
  const rows = admin && !team ? [] : await api.players(team || undefined);
  const teams = admin ? await teamNames() : [];
  const ap = rows.filter(r => r.status === 'approved').length, pe = rows.filter(r => r.status === 'pending').length;
  const pick = admin ? `<section class="sec glass"><h3>Choose a team</h3><p>Manage any team’s roster as admin.</p><div class="search"><input class="inp" list="teamlist" name="adminteam" value="${esc(team)}" placeholder="Team name, e.g. INDIAA"><button class="btn blue" data-act="adminteam">Open</button></div><datalist id="teamlist">${teams.map(t => `<option value="${esc(t)}">`).join('')}</datalist></section>` : '';
  if (!team) return pick;
  return pick + `<section class="hero glass"><span class="av" style="width:64px;height:64px;font-size:22px">${esc(initials(team))}</span><div><h2>${esc(team)}</h2><p>${ap} approved player${ap === 1 ? '' : 's'}${pe ? ` · <span style="color:var(--amber)">${pe} waiting for admin approval</span>` : ''}</p></div></section>
    <section class="sec glass"><h3>Add a player</h3><p>${admin ? 'Players you add are approved straight away.' : 'New players and changes go to the LCL admin for approval before they count.'}</p>
      <form data-form="addplayer" class="form2" novalidate><p class="err" role="alert" style="grid-column:1/-1"></p>
        <label class="fld"><span>Player name</span><input name="player_name" required minlength="2" maxlength="60"></label>
        <label class="fld"><span>Role</span><select name="role"><option>Batter</option><option>Bowler</option><option>All-rounder</option><option>Wicketkeeper</option></select></label>
        <label class="fld"><span>Jersey no.</span><input name="jersey" type="number" min="0" max="999" inputmode="numeric"></label>
        <label class="check"><input type="checkbox" name="is_captain"> Captain</label>
        <div class="fld"><button class="btn gold wide">Add player</button></div></form></section>
    <section class="sec glass"><h3>Squad</h3><p>${rows.length} player${rows.length === 1 ? '' : 's'}</p><div class="list">${rows.map(r => playerRow(r, admin)).join('') || '<p class="faint">No players yet.</p>'}</div></section>`;
};
const playerRow = (r, admin) => `<div class="item" data-pid="${r.id}"><div class="main"><b>${esc(r.player_name)} ${r.is_captain ? '<span class="chip admin" style="font-size:10px">C</span>' : ''}</b><span class="faint small">${esc(r.role || '—')}${r.jersey != null ? ' · #' + esc(r.jersey) : ''}${admin && !S.cache.adminTeam ? ' · ' + esc(r.team) : ''}</span></div>
  <span class="chip ${r.status}">${r.status}</span><div class="acts">${admin && r.status !== 'approved' ? `<button class="btn sm" data-act="papprove" data-v="${r.id}">Approve</button>` : ''}${admin && r.status === 'pending' ? `<button class="btn sm red" data-act="preject" data-v="${r.id}">Reject</button>` : ''}<button class="btn sm" data-act="pedit" data-v="${r.id}">Edit</button><button class="btn sm red" data-act="pdel" data-v="${r.id}" aria-label="Remove ${esc(r.player_name)}">Remove</button></div></div>`;
async function teamNames() {
  const ms = await api.allMatches().catch(() => []);
  const us = S.profile.role === 'admin' ? (S.cache.users || await api.users().catch(() => [])) : [];
  return [...new Set([...ms.flatMap(m => [m.team_a, m.team_b]), ...us.map(u => u.team).filter(Boolean)])].sort();
}

// ---- Votes (owner: own team's matches; admin: all)
VIEWS.votes = async () => {
  const p = S.profile, [ms, tl] = await Promise.all([api.allMatches(), api.tally()]);
  const T = {}; tl.forEach(r => { (T[r.match_id] = T[r.match_id] || {})[r.pick] = +r.votes; });
  const now = Date.now(), soon = m => Date.parse(m.starts_at) > now - 3 * 3600e3;
  const mine = ms.filter(m => realMatch(m) && (p.role === 'admin' || m.team_a === p.team || m.team_b === p.team));
  const list = mine.filter(soon).sort((a, b) => a.starts_at.localeCompare(b.starts_at)).concat(mine.filter(m => !soon(m)).sort((a, b) => b.starts_at.localeCompare(a.starts_at)));
  const totalVotes = list.reduce((s, m) => s + Object.values(T[m.match_id] || {}).reduce((a, b) => a + b, 0), 0);
  const backing = p.team ? list.reduce((s, m) => s + ((T[m.match_id] || {})[p.team] || 0), 0) : 0;
  return hero('Fan votes', p.team ? `<b style="color:var(--gold)">${backing}</b> of ${totalVotes} votes backed ${esc(p.team)}` : `${totalVotes} votes across ${list.length} matches`) +
    `<div class="list">${list.map(m => {
      const t = T[m.match_id] || {}, a = t[m.team_a] || 0, b = t[m.team_b] || 0, n = a + b;
      return `<div class="item"><div class="main"><b>${m === list[0] && soon(m) ? '<span class="chip admin" style="font-size:10px">NEXT</span> ' : ''}${esc(m.team_a)} vs ${esc(m.team_b)}</b><span class="faint small">${esc(m.title || '')} · ${fmtDT(m.starts_at)}${m.result ? ' · ' + esc(m.result) + ' won' : ''}</span>
        <div class="tally" style="margin-top:8px" title="${a} vs ${b}"><i style="width:${n ? a / n * 100 : 50}%"></i><i style="width:${n ? b / n * 100 : 50}%"></i></div>
        <span class="small"><span style="color:var(--gold)">${esc(m.team_a)} ${n ? Math.round(a / n * 100) : 0}%</span> · <span style="color:var(--sky)">${esc(m.team_b)} ${n ? Math.round(b / n * 100) : 0}%</span> · ${n} vote${n === 1 ? '' : 's'}</span></div></div>`;
    }).join('') || '<div class="sec glass empty"><b>No votes yet</b>Votes appear here once fans start predicting your matches.</div>'}</div>`;
};

// ---- Admin: users
VIEWS.users = async () => {
  const us = S.cache.users = await api.users();
  const teams = await teamNames();
  const n = r => us.filter(u => u.role === r).length;
  const cel = await celebrationsToday();
  const celBox = cel.length ? `<section class="sec glass cel-adm"><h3>🎉 Today’s celebrations</h3>${cel.map(c => { const hits = us.filter(u => nameMatch(c.n, u.full_name));
    return `<div class="cel-row"><span>${c.t === 'anniv' ? '💍 Anniversary' : '🎂 Birthday'} · <b>${esc(c.n)}</b></span>${hits.length ? hits.map(u => `<button class="btn sm gold" data-act="celgift" data-v="${esc(u.id)}">🎁 Gift ${esc(u.full_name.split(' ')[0])}</button>`).join('') : `<span class="faint small">No account found — search below</span>`}</div>`; }).join('')}<p class="faint small">🎁 Every fan who signs in today gets a random <b>2–7 gold coin</b> celebration gift automatically, with these wishes. You can also send an extra gift by hand.</p></section>` : '';
  return hero('Members', `${us.length} accounts · ${n('admin')} admin · ${n('team_owner')} team owners · ${us.filter(u => u.blocked).length} blocked`) +
    celBox + `<section class="sec glass"><div class="search"><input class="inp" name="uq" placeholder="Search name, mobile or email…" value="${esc(S.cache.uq || '')}"><select class="inp" name="ur" style="flex:0 0 auto;width:auto"><option value="">All roles</option><option value="admin">Admins</option><option value="team_owner">Team owners</option><option value="user">Members</option><option value="blocked">Blocked</option></select></div>
    <datalist id="teamlist">${teams.map(t => `<option value="${esc(t)}">`).join('')}</datalist><div class="list" id="ulist"></div></section>`;
};
AFTER.users = () => { const r = $('[name=ur]'); if (r) r.value = S.cache.ur || ''; drawUsers(); };
function drawUsers() {
  const q = (S.cache.uq || '').toLowerCase().replace(/\s/g, ''), r = S.cache.ur || '';
  const list = (S.cache.users || []).filter(u => (!r || (r === 'blocked' ? u.blocked : u.role === r)) && (!q || [u.full_name, u.mobile, u.email].some(x => String(x || '').toLowerCase().replace(/\s/g, '').includes(q))));
  const self = S.profile.id;
  $('#ulist').innerHTML = list.slice(0, 200).map(u => `<div class="item" data-uid="${esc(u.id)}"><span class="av" style="width:42px;height:42px">${esc(initials(u.full_name))}</span>
    <div class="main"><b>${esc(u.full_name)} ${u.blocked ? '<span class="chip blocked">Blocked</span>' : ''}${u.id === self ? ' <span class="faint small">(you)</span>' : ''}</b><span class="faint small">${esc(fmtMobile(u.mobile))} · ${esc(realEmail(u.email) || 'no email')}</span></div>
    <div class="acts">${u.id === self ? `<span class="chip ${u.role}">${esc(roleName(u.role))}</span>` : `<select class="inp" data-role aria-label="Role"><option value="user"${u.role === 'user' ? ' selected' : ''}>Member</option><option value="team_owner"${u.role === 'team_owner' ? ' selected' : ''}>Team owner</option><option value="admin"${u.role === 'admin' ? ' selected' : ''}>Admin</option></select>
      <input class="inp" data-team list="teamlist" placeholder="Team" value="${esc(u.team || '')}" style="width:120px;${u.role === 'team_owner' ? '' : 'display:none'}" aria-label="Team">
      <button class="btn sm blue" data-act="urole">Save role</button><button class="btn sm${u.blocked ? '' : ' red'}" data-act="ublock">${u.blocked ? 'Unblock' : 'Block'}</button>`}<button class="btn sm gold" data-act="ugift">🎁 Gift coins</button><button class="btn sm" data-act="ureset">Reset password</button>${u.id === self ? '' : '<button class="btn sm red" data-act="udel">Delete</button>'}</div></div>`).join('') || '<p class="faint">No matching accounts.</p>';
}

// ---- Admin: approvals
VIEWS.approvals = async () => {
  const rows = await api.players();
  const pend = rows.filter(r => r.status === 'pending');
  const by = {}; pend.forEach(r => (by[r.team] = by[r.team] || []).push(r));
  return hero('Roster approvals', pend.length ? `${pend.length} player change${pend.length === 1 ? '' : 's'} waiting` : 'All caught up') +
    (pend.length ? Object.entries(by).map(([t, rs]) => `<section class="sec glass"><h3>${esc(t)}</h3><p>${rs.length} waiting</p><div class="list">${rs.map(r => playerRow(r, true)).join('')}</div></section>`).join('')
      : `<div class="sec glass empty"><b>Nothing to approve</b>When team owners add or change players, they’ll show up here.</div>`);
};

// ---- Admin: matches for voting
VIEWS.matches = async () => {
  const ms0 = await api.allMatches(), now = Date.now(), soon = m => Date.parse(m.starts_at) > now - 3 * 3600e3;
  const ms = ms0.filter(soon).sort((a, b) => a.starts_at.localeCompare(b.starts_at)).concat(ms0.filter(m => !soon(m)).sort((a, b) => b.starts_at.localeCompare(a.starts_at))); S.cache.allms = ms;
  return hero('Prediction matches', 'Voting closes automatically at the start time (Dubai time).') +
    `<section class="sec glass"><h3>Website schedule</h3><p>S09 fixtures are copied from the website automatically each time an admin signs in (new matches open for predictions and fantasy; changed times are updated). Playoff matches appear once both teams are known on the website.</p><button class="btn blue" data-act="fsync">Sync from the website now</button></section>
    <section class="sec glass"><h3>Add a match</h3><form data-form="addmatch" class="form2" novalidate><p class="err" role="alert" style="grid-column:1/-1"></p>
      <label class="fld"><span>Title</span><input name="title" maxlength="80" placeholder="e.g. Tri Series · Match 4"></label>
      <label class="fld"><span>Team A</span><input name="team_a" required maxlength="60"></label><label class="fld"><span>Team B</span><input name="team_b" required maxlength="60"></label>
      <label class="fld"><span>Starts (Dubai)</span><input name="starts_at" type="datetime-local" required></label><div class="fld"><button class="btn gold wide">Add match</button></div></form></section>
    <section class="sec glass"><h3>All matches</h3><p>${ms.length} total</p><div class="list">${ms.map(m => `<div class="item" data-mid="${esc(m.match_id)}"><div class="main"><b>${esc(m.team_a)} vs ${esc(m.team_b)}</b><span class="faint small">${esc(m.title || m.match_id)}</span></div>
      <div class="acts"><input class="inp" type="datetime-local" data-start value="${toLocalInput(m.starts_at)}" aria-label="Start time">
      <select class="inp" data-result aria-label="Result"><option value="">No result</option><option${m.result === m.team_a ? ' selected' : ''}>${esc(m.team_a)}</option><option${m.result === m.team_b ? ' selected' : ''}>${esc(m.team_b)}</option></select>
      <button class="switch${m.open ? ' on' : ''}" data-act="mopen" role="switch" aria-checked="${m.open}" aria-label="Voting open"></button>
      <button class="btn sm blue" data-act="msave">Save</button><button class="btn sm red" data-act="mdel">Delete</button></div></div>`).join('') || '<p class="faint">No matches yet — import or add one.</p>'}</div></section>`;
};

// ---- Admin: fantasy settings
VIEWS.fset = async () => {
  const st = S.cache.fset = await api.fantasySettings();
  return hero('Fantasy setup', st.open ? '<span style="color:var(--green)">● Team selection is OPEN</span>' : 'Team selection is closed') +
    `<section class="sec glass"><form data-form="fset" novalidate style="max-width:520px"><p class="err" role="alert"></p>
      <div class="row" style="margin:0 0 16px"><button type="button" class="switch${st.open ? ' on' : ''}" data-act="fopen" role="switch" aria-checked="${!!st.open}" aria-label="Open team selection"></button><span>Allow members to pick and change teams</span></div>
      <label class="fld"><span>Title</span><input name="title" maxlength="60" value="${esc(st.title || '')}"></label>
      <div class="form2"><label class="fld"><span>Season</span><input name="season" maxlength="10" value="${esc(st.season || 'S09')}"></label><label class="fld"><span>Players per team</span><input name="size" type="number" min="5" max="15" value="${esc(st.size || 11)}"></label></div>
      <p class="muted small">Player pool: <b>${(st.pool || []).length}</b> players. <button type="button" class="lnk" data-act="syncpool">Copy the pool from the site’s fantasy list</button></p>
      <button class="btn gold">Save settings</button></form></section>`;
};

// ---- Admin: registration statistics
VIEWS.stats = async () => {
  const us = S.cache.users = await api.users();
  const now = Date.now(), D = 864e5, dkey = t => new Date(t).toLocaleDateString('en-CA', { timeZone: 'Asia/Dubai' });
  const age = u => now - Date.parse(u.created_at), seen = u => u.last_seen ? now - Date.parse(u.last_seen) : Infinity;
  const cnt = f => us.filter(f).length;
  const kpi = [['Total accounts', us.length], ['New in last 7 days', cnt(u => age(u) < 7 * D)], ['New in last 30 days', cnt(u => age(u) < 30 * D)], ['Active in last 7 days', cnt(u => seen(u) < 7 * D)], ['Never signed in again', cnt(u => !u.last_seen)], ['Blocked', cnt(u => u.blocked)]];
  const days = Array.from({ length: 30 }, (_, i) => dkey(now - (29 - i) * D)), per = Object.fromEntries(days.map(d => [d, 0]));
  us.forEach(u => { const k = dkey(u.created_at); if (k in per) per[k]++; });
  const mx = Math.max(1, ...Object.values(per));
  const bars = days.map(d => { const n = per[d], lbl = new Date(d + 'T12:00:00').toLocaleDateString('en-GB', { day: 'numeric', month: 'short' }); return `<div title="${lbl}: ${n} new account${n === 1 ? '' : 's'}" style="flex:1;display:flex;flex-direction:column;justify-content:flex-end;align-items:center;gap:4px;min-width:0"><small class="faint" style="font-size:10px">${n || ''}</small><i style="display:block;width:100%;max-width:18px;height:${n ? Math.max(4, n / mx * 120) : 2}px;border-radius:4px 4px 0 0;background:${n ? 'var(--gold)' : 'rgba(255,255,255,.12)'}"></i></div>`; }).join('');
  const grp = (f) => { const m = {}; us.forEach(u => { const k = f(u); m[k] = (m[k] || 0) + 1; }); return Object.entries(m).sort((a, b) => b[1] - a[1]); };
  const ctry = grp(u => { const cc = splitMobile(u.mobile)[0]; return `${FLAG[cc] || '🏳️'} ${(COUNTRIES.find(c => c[0] === cc) || [])[1] || 'Other / not set'}`; });
  const roles = grp(u => roleName(u.role));
  const months = Array.from({ length: 6 }, (_, i) => { const d = new Date(); d.setDate(1); d.setMonth(d.getMonth() - (5 - i)); return d.toISOString().slice(0, 7); });
  const pm = Object.fromEntries(months.map(m => [m, 0])); us.forEach(u => { const k = String(u.created_at).slice(0, 7); if (k in pm) pm[k]++; });
  const table = (rows, head) => `<div class="list">${rows.map(([k, n]) => `<div class="item" style="padding:10px 12px"><div class="main"><b style="font-weight:600">${esc(k)}</b><i style="display:block;height:6px;border-radius:3px;margin-top:6px;background:var(--gold);opacity:.75;width:${us.length && n ? Math.max(2, n / us.length * 100) : 0}%"></i></div><span style="font-variant-numeric:tabular-nums"><b>${n}</b> <span class="faint small">${us.length ? Math.round(n / us.length * 100) : 0}%</span></span></div>`).join('') || `<p class="faint">No ${head} yet.</p>`}</div>`;
  return hero('Registration statistics', `${us.length} accounts · updated ${fmtDT(new Date().toISOString())}`) +
    `<section class="sec glass"><div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:12px">${kpi.map(([l, v]) => `<div class="stat glass" style="padding:14px 16px;border-radius:14px"><div class="v">${v}</div><div class="l">${l}</div></div>`).join('')}</div></section>
    <section class="sec glass"><h3>New accounts per day</h3><p>Last 30 days (Dubai time) · ${Object.values(per).reduce((a, b) => a + b, 0)} in total. Hover a bar for the date.</p><div style="display:flex;align-items:flex-end;gap:3px;height:150px;padding-top:6px;border-bottom:1px solid rgba(255,255,255,.15)">${bars}</div><div class="faint small" style="display:flex;justify-content:space-between;margin-top:6px"><span>${new Date(days[0] + 'T12:00:00').toLocaleDateString('en-GB', { day: 'numeric', month: 'short' })}</span><span>Today</span></div></section>
    <section class="sec glass"><h3>By month</h3><p>Last 6 months</p>${table(months.map(m => [new Date(m + '-15').toLocaleDateString('en-GB', { month: 'long', year: 'numeric' }), pm[m]]), 'sign-ups')}</section>
    <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(280px,1fr));gap:16px"><section class="sec glass"><h3>By country</h3><p>From the mobile number’s country code</p>${table(ctry, 'accounts')}</section>
    <section class="sec glass"><h3>By role</h3><p>Admins, team owners and members</p>${table(roles, 'accounts')}</section></div>`;
};

// ---- Admin: activity log
VIEWS.log = async () => {
  const [lg, us] = await Promise.all([api.adminLog(), S.cache.users ? S.cache.users : api.users()]);
  const nm = Object.fromEntries(us.map(u => [u.id, u.full_name]));
  const label = { set_role: 'changed role', block: 'blocked', unblock: 'unblocked', reset_password_email: 'sent a reset email to', reset_password_temp: 'set a temporary password for', delete_user: 'deleted the account of' };
  return hero('Activity log', 'Every admin action on accounts') + `<section class="sec glass"><div class="list">${lg.map(l => `<div class="item"><div class="main"><b>${esc(nm[l.admin_id] || 'Admin')} ${esc(label[l.action] || l.action)} ${esc(nm[l.target_id] || l.detail?.name || 'a user')}</b><span class="faint small">${fmtDT(l.at)}${l.detail?.to ? ' · now ' + esc(roleName(l.detail.to)) + (l.detail.team ? ' (' + esc(l.detail.team) + ')' : '') : ''}</span></div></div>`).join('') || '<p class="faint">No admin actions yet.</p>'}</div></section>`;
};

// ================================================================ events
app.addEventListener('input', e => {
  const t = e.target;
  if (t.type === 'password') meter(t);
  if (t.name === 'fteam' && F) { F.team_name = t.value; const b = $('[data-act=fsave]'); if (b) b.disabled = !(F.players.length === (F.st.size || 11) && F.c && F.vc && F.c !== F.vc && F.team_name.trim().length >= 2); }
  if (t.name === 'fq' && F) { F.q = t.value; const pos = t.selectionStart; drawFantasy(); const n = $('[name=fq]'); n.focus(); n.setSelectionRange(pos, pos); }
  if (t.name === 'uq') { S.cache.uq = t.value; drawUsers(); }
});
app.addEventListener('change', async e => {
  const t = e.target;
  if (t.name === 'ur') { S.cache.ur = t.value; drawUsers(); }
  if (t.matches('[data-role]')) { const team = t.closest('.item').querySelector('[data-team]'); team.style.display = t.value === 'team_owner' ? '' : 'none'; if (t.value === 'team_owner') team.focus(); }
  if (t.matches('[data-act=photo]') && t.files[0]) {
    const lab = t.closest('label'); lab.classList.add('busy');
    try { const blob = await shrink(t.files[0]); const path = await api.uploadPhoto(blob); S.profile.photo_path = path; S.photo = await api.photoUrl(path); toast('Photo updated', 'ok'); renderDash(); }
    catch (err) { toast(err.message || 'Upload failed', 'err'); } finally { t.value = ''; }
  }
});
app.addEventListener('submit', async e => {
  e.preventDefault();
  const form = e.target, name = form.dataset.form, btn = $('button:not([type=button])', form) || e.submitter;
  if (['login', 'register', 'forgot', 'reset', 'complete'].includes(name)) return onAuthForm(name, form, btn);
  const v = n => (form[n]?.value || '').trim();
  try {
    if (name === 'profile') {
      const full = v('full_name'), m = normMobile(form.mobile_cc.value, form.mobile.value);
      if (full.length < 2) return showErr(form, 'Please enter your full name.');
      if (!m) return showErr(form, 'Please enter a valid mobile number (pick the right country).');
      busy(btn, true); S.profile = await api.updateProfile({ full_name: full, mobile: m }); toast('Profile saved', 'ok'); renderDash(); return;
    }
    if (name === 'password') {
      const p = form.password.value, c = pwCheck(p, { mobile: S.profile.mobile });
      if (form.current && !form.current.value) return showErr(form, 'Enter your current password.');
      if (!c.ok) return showErr(form, c.bad || 'Password needs 8+ characters with uppercase, lowercase, a number and a symbol.');
      if (p !== form.confirm.value) return showErr(form, 'The two new passwords don’t match.');
      busy(btn, true); await api.changePassword(form.current?.value || '', p); form.reset(); meter(form.password); toast('Password updated', 'ok'); return;
    }
    if (name === 'addplayer') {
      const nm = v('player_name'); if (nm.length < 2) return showErr(form, 'Enter the player’s name.');
      const team = S.profile.role === 'admin' ? S.cache.adminTeam : S.profile.team, j = v('jersey');
      busy(btn, true); await api.addPlayer({ team, player_name: nm, role: form.role.value, jersey: j === '' ? null : +j, is_captain: form.is_captain.checked, ...(S.profile.role === 'admin' ? { status: 'approved' } : {}) });
      toast(S.profile.role === 'admin' ? 'Player added' : 'Player sent for approval', 'ok'); showTab(); return;
    }
    if (name === 'addmatch') {
      const a = v('team_a'), b = v('team_b'), s = v('starts_at');
      if (!a || !b || a === b) return showErr(form, 'Enter two different teams.');
      if (!s) return showErr(form, 'Choose the start time.');
      busy(btn, true); await api.saveMatches([{ match_id: 'm-' + Date.now().toString(36), title: v('title') || null, team_a: a, team_b: b, starts_at: fromLocalInput(s), open: true }]);
      toast('Match added', 'ok'); showTab(); return;
    }
    if (name === 'fset') {
      const st = { ...S.cache.fset, title: v('title'), season: v('season') || 'S09', size: Math.min(15, Math.max(5, +v('size') || 11)) };
      busy(btn, true); await api.saveFantasySettings(st); toast('Fantasy settings saved', 'ok'); showTab(); return;
    }
  } catch (err) { showErr(form, err.message); } finally { busy(btn, false); }
});

app.addEventListener('click', async e => {
  const el = e.target.closest('[data-act]'); if (!el || el.matches('input[type=file]')) return;
  const act = el.dataset.act, v = el.dataset.v;
  if (act === 'eye') { const i = el.previousElementSibling; const show = i.type === 'password'; i.type = show ? 'text' : 'password'; el.setAttribute('aria-label', show ? 'Hide password' : 'Show password'); el.style.color = show ? 'var(--gold)' : ''; return; }
  if (act === 'go') { history.replaceState(null, '', v === 'register' ? '#register' : location.pathname); return renderAuth(v); }
  if (act === 'demo') { renderAuth('login'); const f = $('[data-form=login]'); f.mobile_cc.value = '+971'; f.mobile.value = v.slice(4); f.password.value = api.PW; return; }
  if (act === 'google') { const rb = $('[name=remember]'); if (rb) REM.set(rb.checked); busy(el, true); try { await api.loginGoogle(); } catch (err) { toast(err.message, 'err'); busy(el, false); } return; }
  if (act === 'logout') return signOut(false);
  if (act === 'logoutall') { if (await confirmBox('Sign out everywhere?', 'You’ll be signed out on every phone and computer, including this one.', 'Sign out all', 'red')) signOut(true, 'You’ve been signed out of all devices.'); return; }
  if (S.profile && notifyClick(act, el, v)) return;
  if (act === 'tab') { S.tab = v; window.scrollTo({ top: 0, behavior: 'smooth' }); return showTab(); }
  if (act === 'follow') {
    const f = followed(), i = f.indexOf(v);
    if (i >= 0) f.splice(i, 1); else f.push(v);
    ls.set('lcl.follow', JSON.stringify(f)); toast(i >= 0 ? `Unfollowed ${v}` : `Following ${v}`, 'ok'); return showTab();
  }
  if (act === 'notif') { const np = notifPrefs(); np[v] = el.checked; ls.set('lcl.notif', JSON.stringify(np)); return; }
  if (act === 'delinfo') { return modal(`<h4>Delete your account?</h4><p class="muted">Deleting your LCL account is permanent and removes your votes and fantasy entries. To start it, contact the LCL admin. Nothing is deleted from here.</p><div class="row"><button class="btn gold" data-v="">Close</button></div>`); }

  try {
    if (await gamesClick(act, el, v)) return;
    // predictions
    if (act === 'vote') {
      $$(`[data-m="${CSS.escape(el.dataset.m)}"]`).forEach(b => b.disabled = true);
      await api.vote(el.dataset.m, v); toast(`You picked ${v}`, 'ok'); return showTab();
    }
    if (act === 't4save') { busy(el, true); await api.saveTop4(T4.st.season, T4.picks); toast('Your top 4 is saved!', 'ok'); return showTab(); }
    // fantasy
    if (act === 'fpick') { const i = F.players.indexOf(v); if (i >= 0) { F.players.splice(i, 1); if (F.c === v) F.c = ''; if (F.vc === v) F.vc = ''; } else if (F.players.length < (F.st.size || 11)) F.players.push(v); else toast(`You already have ${F.st.size || 11} players — remove one first.`, 'err'); return drawFantasy(); }
    if (act === 'fc') { F.c = v; if (F.vc === v) F.vc = ''; return drawFantasy(); }
    if (act === 'fvc') { F.vc = v; if (F.c === v) F.c = ''; return drawFantasy(); }
    if (act === 'ffilter') { F.filter = v; return drawFantasy(); }
    if (act === 'fsave') { busy(el, true); await api.saveFantasy({ season: F.st.season, team_name: F.team_name.trim(), players: F.players, captain: F.c, vice_captain: F.vc }); toast('Your XI is saved!', 'ok'); return showTab(); }
    // team / players
    if (act === 'adminteam') { S.cache.adminTeam = ($('[name=adminteam]').value || '').trim(); return showTab(); }
    if (act === 'papprove' || act === 'preject') { busy(el, true); await api.updatePlayer(+v, { status: act === 'papprove' ? 'approved' : 'rejected' }); toast(act === 'papprove' ? 'Approved' : 'Rejected', 'ok'); return showTab(); }
    if (act === 'pdel') { if (!await confirmBox('Remove player?', 'This removes the player from the squad list.', 'Remove', 'red')) return; await api.removePlayer(+v); toast('Player removed', 'ok'); return showTab(); }
    if (act === 'pedit') {
      const item = el.closest('.item'), name = $('b', item).firstChild.textContent.trim();
      const r = await modal(`<h4>Edit player</h4><form data-x><label class="fld"><span>Name</span><input name="n" value="${esc(name)}" maxlength="60"></label><label class="fld"><span>Role</span><select name="r"><option>Batter</option><option>Bowler</option><option>All-rounder</option><option>Wicketkeeper</option></select></label><label class="fld"><span>Jersey</span><input name="j" type="number" min="0" max="999"></label><label class="check"><input type="checkbox" name="c"> Captain</label></form><div class="row"><button class="btn" data-v="">Cancel</button><button class="btn gold" data-v="save">Save</button></div>`);
      return r; // handled by modal hook below
    }
    // admin users
    if (act === 'ugift' || act === 'celgift') {
      const id = act === 'celgift' ? el.dataset.v : el.closest('.item').dataset.uid, u = S.cache.users.find(x => x.id === id), nm = (u.full_name || '').split(' ')[0];
      const today = (await celebrationsToday()).find(c => nameMatch(c.n, u.full_name));
      const kind0 = today ? (today.t === 'anniv' ? 'anniversary' : 'birthday') : 'birthday';
      const msgOf = k => k === 'birthday' ? `Happy Birthday ${nm}! 🎂🎉 Wishing you a fantastic year ahead — big runs, sharp wickets and lots of happy moments. Here’s a little gift from the LCL family!`
        : k === 'anniversary' ? `Happy Wedding Anniversary ${nm}! 💍❤️ Wishing you both love, laughter and the best partnership — just like a perfect batting pair. A small gift from the LCL family!`
        : `A special gift for you, ${nm}, from the Legendary Cricket League! 🏏`;
      const out = await modal(`<div class="gift-f"><h4>🎁 Gift gold coins to ${esc(u.full_name)}</h4>${today ? `<p class="ok-note">${today.t === 'anniv' ? '💍 Anniversary' : '🎂 Birthday'} today!</p>` : ''}
        <label>Occasion<select class="inp" name="gk"><option value="birthday">🎂 Birthday</option><option value="anniversary">💍 Wedding anniversary</option><option value="gift">🎁 Other gift</option></select></label>
        <label>Coins<div class="gift-n">${[1, 2, 3, 4, 5, 6, 7].map(n => `<label><input type="radio" name="gn" value="${n}" ${n === 5 ? 'checked' : ''}><span>${n}</span></label>`).join('')}</div></label>
        <label>Wishes (shown to ${esc(nm)} with the coins)<textarea class="inp" name="gm" rows="4" maxlength="500"></textarea></label>
        <div class="row" style="justify-content:flex-end;gap:8px"><button class="btn" data-v="">Cancel</button><button class="btn gold" data-v="send">Send gift</button></div></div>`,
        { onOpen: box => { const k = $('[name=gk]', box), m = $('[name=gm]', box); k.value = kind0; m.value = msgOf(kind0); k.onchange = () => { m.value = msgOf(k.value); }; },
          collect: box => ({ k: $('[name=gk]', box).value, n: +$('[name=gn]:checked', box).value, m: $('[name=gm]', box).value.trim() }) });
      if (!out || out.v !== 'send') return;
      busy(el, true);
      try { await api.gift(id, out.n, out.k, out.m); toast(`🎁 ${out.n} gold coin${out.n === 1 ? '' : 's'} sent to ${nm} with your wishes`, 'ok'); }
      catch (e) { toast(e.message, 'err'); } finally { busy(el, false); }
      return;
    }
    if (act === 'urole' || act === 'ublock' || act === 'ureset' || act === 'udel') {
      const item = el.closest('.item'), id = item.dataset.uid, u = S.cache.users.find(x => x.id === id);
      if (act === 'urole') {
        const role = $('[data-role]', item).value, team = ($('[data-team]', item).value || '').trim();
        if (role === 'team_owner' && !team) { toast('Type the team this owner manages.', 'err'); $('[data-team]', item).focus(); return; }
        if (role === 'admin' && u.role !== 'admin' && !await confirmBox('Make admin?', `${u.full_name} will be able to manage every account, block users and reset passwords.`, 'Make admin')) return;
        busy(el, true); await api.admin({ action: 'set_role', user_id: id, role, team }); toast('Role saved', 'ok');
      }
      if (act === 'ublock') {
        const block = !u.blocked;
        if (block && !await confirmBox('Block this account?', `${u.full_name} will be signed out everywhere and can’t sign in until unblocked.`, 'Block', 'red')) return;
        busy(el, true); await api.admin({ action: block ? 'block' : 'unblock', user_id: id }); toast(block ? 'Account blocked' : 'Account unblocked', 'ok');
      }
      if (act === 'udel') {
        const ok = await modal(`<h4>Delete this account?</h4><p class="muted"><b>${esc(u.full_name)}</b> (${esc(realEmail(u.email) || fmtMobile(u.mobile))}) will be removed for good, with their profile, photo, votes, Top 4 pick and fantasy team. This can’t be undone. If you only want to stop them signing in, use <b>Block</b> instead.</p><label class="fld"><span>Type DELETE to confirm</span><input data-delok autocomplete="off" placeholder="DELETE"></label><div class="row"><button class="btn" data-v="">Cancel</button><button class="btn red" data-v="go">Delete account</button></div>`, { check: b => b.dataset.v !== 'go' || ($('[data-delok]')?.value || '').trim() === 'DELETE' });
        if (ok !== 'go') return;
        busy(el, true); await api.admin({ action: 'delete', user_id: id });
        S.cache.users = S.cache.users.filter(x => x.id !== id); toast('Account deleted', 'ok'); return drawUsers();
      }
      if (act === 'ureset') {
        const mode = await modal(`<h4>Reset password</h4><p class="muted">For ${esc(u.full_name)}</p><div class="list">${realEmail(u.email) ? '<button class="btn wide" data-v="email">Email them a reset link</button>' : '<p class="faint small">No email on this account — use a temporary password.</p>'}<button class="btn wide" data-v="temp">Create a temporary password</button></div><div class="row"><button class="btn" data-v="">Cancel</button></div>`);
        if (!mode) return;
        const r = await api.admin({ action: 'reset_password', user_id: id, mode });
        if (r.temp_password) { const c = await modal(`<h4>Temporary password</h4><p class="muted">Share it with ${esc(u.full_name)} privately. It won’t be shown again — ask them to change it after signing in.</p><div class="code">${esc(r.temp_password)}</div><div class="row"><button class="btn" data-v="">Close</button><button class="btn gold" data-v="copy">Copy &amp; close</button></div>`); if (c === 'copy') navigator.clipboard?.writeText(r.temp_password).then(() => toast('Copied', 'ok'), () => { }); }
        else toast('Reset link sent to their email', 'ok');
        return;
      }
      return showTab();
    }
    // admin matches
    if (act === 'mopen') { el.classList.toggle('on'); el.setAttribute('aria-checked', el.classList.contains('on')); return; }
    if (act === 'msave') {
      const item = el.closest('.item'), m = S.cache.allms.find(x => x.match_id === item.dataset.mid), s = $('[data-start]', item).value;
      busy(el, true); await api.saveMatches([{ ...m, starts_at: s ? fromLocalInput(s) : m.starts_at, result: $('[data-result]', item).value || null, open: $('[data-act=mopen]', item).classList.contains('on') }]);
      toast('Match saved', 'ok'); return showTab();
    }
    if (act === 'mdel') { if (!await confirmBox('Delete match?', 'This also deletes every vote on it.', 'Delete', 'red')) return; await api.deleteMatch(el.closest('.item').dataset.mid); toast('Match deleted', 'ok'); return showTab(); }
    if (act === 'import') {
      busy(el, true); const d = await api.siteData();
      const rows = (d.fixtures || []).map(f => {
        const t = /^(\d{1,2}):(\d{2})\s*([AP]M)$/i.exec(String(f.time || '').trim()); if (!t || !f.date || !f.a || !f.b) return null;
        let h = +t[1] % 12; if (/pm/i.test(t[3])) h += 12;
        return { match_id: f.id, title: [f.tournament, f.title].filter(Boolean).join(' · '), team_a: f.a, team_b: f.b, starts_at: new Date(`${f.date}T${String(h).padStart(2, '0')}:${t[2]}:00+05:30`).toISOString() };
      }).filter(r => r && Date.parse(r.starts_at) > Date.now());
      const known = new Set((S.cache.allms || []).map(m => m.match_id));
      const fresh = rows.filter(r => !known.has(r.match_id)).map(r => ({ ...r, open: true }));
      const upd = rows.filter(r => known.has(r.match_id));
      if (rows.length) await api.saveMatches([...fresh, ...upd]);
      toast(rows.length ? `${fresh.length} new, ${upd.length} updated` : 'No upcoming fixtures found in the site schedule', rows.length ? 'ok' : 'err'); return showTab();
    }
    // admin fantasy
    if (act === 'fopen') { el.classList.toggle('on'); S.cache.fset.open = el.classList.contains('on'); el.setAttribute('aria-checked', S.cache.fset.open); return; }
    if (act === 'syncpool') {
      const d = await api.siteData(), pool = (d.config?.fantasy?.pool || []).map(p => ({ id: p.id, name: p.name, cat: p.cat || '', nat: p.nat || '' }));
      if (!pool.length) return toast('The site has no fantasy player list yet.', 'err');
      S.cache.fset.pool = pool; await api.saveFantasySettings(S.cache.fset); toast(`Player pool updated: ${pool.length} players`, 'ok'); return showTab();
    }
  } catch (err) { toast(err.message, 'err'); busy(el, false); }
});

// edit-player modal: prefill + save (kept separate so the modal can read the row it came from)
document.addEventListener('click', async e => {
  const b = e.target.closest('[data-act=pedit]'); if (!b) return;
  await new Promise(r => setTimeout(r, 0));
  const m = $('.modal form[data-x]'); if (!m) return;
  const rows = await api.players(S.profile.role === 'admin' ? undefined : S.profile.team).catch(() => []);
  const r = rows.find(x => x.id === +b.dataset.v); if (!r) return;
  m.n.value = r.player_name; m.r.value = r.role || 'Batter'; m.j.value = r.jersey ?? ''; m.c.checked = !!r.is_captain;
  const saveBtn = $('.modal [data-v=save]');
  saveBtn.addEventListener('click', async () => {
    const nm = m.n.value.trim(); if (nm.length < 2) return toast('Enter the player’s name.', 'err');
    try { await api.updatePlayer(r.id, { player_name: nm, role: m.r.value, jersey: m.j.value === '' ? null : +m.j.value, is_captain: m.c.checked }); toast(S.profile.role === 'admin' ? 'Player updated' : 'Change sent for approval', 'ok'); showTab(); }
    catch (err) { toast(err.message, 'err'); }
  }, { capture: true, once: true });
}, true);


// ================================================================ notifications: bell, inbox, phone push, settings, admin
const NCAT = { match: ['🏏', 'Matches'], fantasy: ['🏆', 'Fantasy'], prediction: ['🎯', 'Predictions'], gold: ['🪙', 'Gold mining'], birthday: ['🎂', 'Birthday rewards'], festival: ['🎄', 'Festival rewards'], leaderboard: ['📊', 'Leaderboard'], tournament: ['📢', 'Announcements'], website: ['🌐', 'Website updates'] };
const NFILTER = [['all', 'All'], ['match', 'Matches'], ['fantasy', 'Fantasy'], ['prediction', 'Predictions'], ['reward', 'Rewards'], ['news', 'Announcements']];
const nIn = (c, f) => f === 'all' || f === c || (f === 'reward' && ['gold', 'birthday', 'festival', 'leaderboard'].includes(c)) || (f === 'news' && ['tournament', 'website'].includes(c));
const NPREF = [['match', '🏏 Match alerts', 'Match starting soon, started, results'], ['fantasy', '🏆 Fantasy alerts', 'Contest ready, locked, adjusted, substitutes, prizes'], ['prediction', '🎯 Prediction alerts', 'Opening, closing soon, unlocked, your points'], ['gold', '🪙 Gold mining alerts', 'When your mine is full'], ['birthday', '🎂 Birthday rewards', 'Birthday & anniversary pools'], ['festival', '🎄 Festival rewards', 'Christmas, New Year and event pools'], ['leaderboard', '📊 Leaderboard updates', 'Rank changes and projected prize'], ['tournament', '📢 Tournament announcements', 'News from the LCL admin'], ['website', '🌐 Website updates', 'New features, maintenance, survey']];
const NPAGES = [['index.html', '🏠 LCL website'], ['account.html?tab=alerts', '🔔 Notifications'], ['account.html?tab=fantasy', '🏆 Fantasy'], ['account.html?tab=predict', '🎯 Predictions'], ['account.html?tab=rewards', '🎁 Rewards'], ['account.html?tab=board', '📊 Leaderboard'], ['account.html?tab=top4', '🏅 Top 4 pick'], ['account.html?survey=1', '⭐ Survey']];
const NAUD = [['all', 'All registered fans'], ['selected', 'Selected fans'], ['fantasy', 'Fantasy participants (30 days)'], ['prediction', 'Prediction participants (30 days)'], ['contest', 'Contest participants (30 days)'], ['reward', 'Fans eligible for current rewards'], ['push', 'Fans who enabled phone notifications']];
const PUSH = {
  inClaude: !!(window.claude && window.claude.use) || /claudeusercontent|claude\.ai/.test(location.host),
  ios: /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1),
  standalone: () => matchMedia('(display-mode: standalone)').matches || navigator.standalone === true,
  supported() { return !this.inClaude && 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window && (location.protocol === 'https:' || /^(localhost|127\.0\.0\.1)$/.test(location.hostname)); },
  perm: () => ('Notification' in window ? Notification.permission : 'unsupported')
};
const ago = t => { const s = (Date.now() - Date.parse(t)) / 1000; return s < 60 ? 'just now' : s < 3600 ? Math.floor(s / 60) + ' min ago' : s < 86400 ? Math.floor(s / 3600) + ' h ago' : new Date(t).toLocaleString([], { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' }); };
const u8 = b => { const p = '='.repeat((4 - b.length % 4) % 4), s = atob((b + p).replace(/-/g, '+').replace(/_/g, '/')); return Uint8Array.from(s, c => c.charCodeAt(0)); };
function devName() {
  const u = navigator.userAgent, br = /Edg\//.test(u) ? 'Edge' : /SamsungBrowser/.test(u) ? 'Samsung Internet' : /Firefox\//.test(u) ? 'Firefox' : /Chrome\//.test(u) ? 'Chrome' : /Safari\//.test(u) ? 'Safari' : 'Browser';
  const os = /iPhone/.test(u) ? 'iPhone' : /iPad/.test(u) || (PUSH.ios && !/iPhone/.test(u)) ? 'iPad' : /Android/.test(u) ? (/Mobile/.test(u) ? 'Android phone' : 'Android tablet') : /Windows/.test(u) ? 'Windows PC' : /Mac OS X/.test(u) ? 'Mac' : /Linux/.test(u) ? 'Linux PC' : 'Device';
  return os + ' · ' + (PUSH.standalone() ? 'LCL app' : br);
}
const devPlat = () => PUSH.ios ? 'ios' : /Android/.test(navigator.userAgent) ? 'android' : 'desktop';
async function pushSub(create) {
  const reg = (await navigator.serviceWorker.getRegistration('./')) || (await navigator.serviceWorker.register('sw.js', { scope: './' }));
  await navigator.serviceWorker.ready;
  let sub = await reg.pushManager.getSubscription();
  if (!sub && create) { const key = await api.pushKey(); if (!key) throw new Error('Notifications are being set up — please try again in a few minutes.'); sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: u8(key) }); }
  return sub;
}
async function pushSave(sub) { const j = sub.toJSON(); await api.pushSubscribe(j.endpoint, j.keys.p256dh, j.keys.auth, devName(), devPlat()); ls.set('lcl.pushEp', j.endpoint); }
// must start inside the tap: the permission request is the first thing that happens
function pushEnable(btn, permP) {
  if (!PUSH.supported()) { pushHelp(); return Promise.resolve(false); }
  const perm = permP || Notification.requestPermission();
  busy(btn, true);
  return (async () => {
    try {
      const p = await perm;
      if (p !== 'granted') { toast(p === 'denied' ? 'Notifications are blocked for this site. Allow them in your browser or phone settings, then try again.' : 'Notifications were not allowed.', 'err'); return false; }
      await pushSave(await pushSub(true));
      await api.setNotifPrefs({ push: true }).catch(() => { });
      toast('🔔 Notifications are on for this device!', 'ok'); return true;
    } catch (e) { toast('Could not turn on notifications: ' + (e.message || e), 'err'); return false; }
    finally { busy(btn, false); }
  })();
}
// every visit: keep this device linked to whoever is signed in (only where the fan turned it on)
async function pushSync() {
  if (!PUSH.supported() || PUSH.perm() !== 'granted' || !ls.get('lcl.pushEp')) return;
  try { const sub = await pushSub(true); if (sub) await pushSave(sub); } catch (_) { }
}
async function pushOff() {
  const sub = PUSH.supported() ? await pushSub(false).catch(() => null) : null;
  if (sub) { await api.pushUnsubscribe(sub.endpoint).catch(() => { }); await sub.unsubscribe().catch(() => { }); }
  ls.set('lcl.pushEp', ''); toast('Notifications turned off on this device.', 'ok');
}
async function pushHere() { if (!PUSH.supported() || PUSH.perm() !== 'granted') return false; const s = await pushSub(false).catch(() => null); return !!s && s.endpoint === ls.get('lcl.pushEp'); }
function iosGuide() {
  const st = (n, t) => `<li><span class="ig-n">${n}</span><span>${t}</span></li>`;
  return modal(`<div class="ig"><div class="ig-top"><img src="data/app/icon-180.png" alt=""><div><h4>📱 Install LCL on your iPhone</h4><p class="faint small">Enjoy the complete LCL experience with instant notifications about matches, fantasy contests, predictions, gold rewards and announcements.</p></div></div>
    <ol class="ig-s">${st(1, 'Open <b>lcl-league.github.io/lcl-league</b> in <b>Safari</b>.')}${st(2, 'Tap the <b>Share</b> button <span class="ig-ic">⬆︎</span> at the bottom of the screen.')}${st(3, 'Scroll and choose <b>Add to Home Screen</b> ➕.')}${st(4, 'Tap <b>Add</b> to install the LCL app.')}${st(5, 'Open <b>LCL</b> from your Home Screen.')}${st(6, 'Sign in (the app has its own sign-in).')}${st(7, 'Open <b>🔔 Alerts</b> and tap <b>Enable notifications</b>.')}${st(8, 'Tap <b>Allow</b>.')}</ol>
    <p class="faint small">Needs iOS 16.4 or later. Notifications then appear on your lock screen and in Notification Centre, even when LCL is closed.</p>
    <div class="row"><button class="btn" data-v="later">Maybe later</button><button class="btn gold" data-v="ok">Got it</button></div></div>`);
}
function pushHelp() {
  if (PUSH.inClaude) return modal(`<h4>🔔 Phone notifications</h4><p class="muted">Open the LCL website to turn on notifications:<br><b>https://lcl-league.github.io/lcl-league/account.html?tab=alerts</b></p><div class="row"><button class="btn gold" data-v="ok">OK</button></div>`);
  if (PUSH.ios && !PUSH.standalone()) return iosGuide();
  return modal(`<h4>🔔 This browser can’t show notifications</h4><p class="muted">Open LCL in <b>Chrome</b>, <b>Edge</b>, <b>Samsung Internet</b>, <b>Firefox</b> or <b>Safari</b> (not inside WhatsApp or another app) and try again:<br><b>https://lcl-league.github.io/lcl-league/account.html?tab=alerts</b></p><div class="row"><button class="btn gold" data-v="ok">OK</button></div>`);
}
// after sign-in: invite once every 3 days until the fan decides (never asks the browser without a tap)
async function pushPrompt() {
  if (PUSH.inClaude || api.mode === 'demo') return;
  if (Date.now() - +(ls.get('lcl.pushLater') || 0) < 3 * 864e5) return;
  const guide = PUSH.ios && !PUSH.standalone();
  if (!guide && (!PUSH.supported() || PUSH.perm() !== 'default')) return;
  await new Promise(r => setTimeout(r, 8000));
  for (let i = 0; i < 90 && document.querySelector('.modal'); i++) await new Promise(r => setTimeout(r, 1000));
  if (document.querySelector('.modal') || !S.session) return;
  ls.set('lcl.pushLater', String(Date.now()));
  if (guide) return iosGuide();
  let permP = null;
  const r = await modal(`<div class="np-ask"><div class="np-bell">🔔</div><h4>NEVER MISS AN LCL MOMENT!</h4><p class="muted">Stay connected with Legendary Cricket League. Receive instant updates about:</p>
    <ul class="np-list"><li>🏏 Upcoming matches</li><li>🏆 Fantasy results</li><li>🪙 Gold rewards</li><li>🎁 Birthday gifts</li><li>📢 Important announcements</li><li>🔥 Prediction results</li></ul>
    <div class="row"><button class="btn" data-v="later">Maybe later</button><button class="btn gold" data-v="on" data-np>Enable notifications</button></div></div>`,
    { onOpen: m => $('[data-np]', m).addEventListener('click', () => { permP = Notification.requestPermission(); }) });
  if (r === 'on') { await pushEnable(null, permP); }
}
// bell + app badge
async function bellRing() { $$('.bell').forEach(b => { b.classList.remove('ring'); void b.offsetWidth; b.classList.add('ring'); }); }
function nGo(url) {
  const u = String(url || '');
  const t = /account\.html\?tab=([a-z0-9]+)/.exec(u);
  if (/survey=1/.test(u)) { if (typeof openSurvey === 'function' && surveyOpen()) return openSurvey(); S.tab = 'rewards'; return showTab(); }
  if (t) { const tabs = tabsFor(S.profile.role).map(x => x[0]); S.tab = tabs.includes(t[1]) ? t[1] : 'alerts'; window.scrollTo({ top: 0, behavior: 'smooth' }); return showTab(); }
  if (u) location.href = u;
}
const nItem = (n, small) => { const [ic, cat] = NCAT[n.category] || ['🔔', 'Update'];
  return `<div class="nt-i${n.read ? '' : ' new'}${n.priority === 'high' ? ' hi' : ''}" data-nid="${n.id}"><button class="nt-main" data-act="nopen" data-v="${n.id}"><span class="nt-ic">${ic}</span><span class="nt-t"><b>${esc(n.title)}</b><span class="nt-b">${esc(n.body)}</span><span class="nt-m">${esc(cat)} · ${ago(n.created_at)}</span></span></button>
    ${small ? '' : `<span class="nt-a"><button class="lnk" data-act="nread" data-v="${n.id}" title="${n.read ? 'Mark as unread' : 'Mark as read'}">${n.read ? '◯ Unread' : '✓ Read'}</button><button class="lnk" data-act="ndel" data-v="${n.id}" title="Delete">🗑 Delete</button></span>`}</div>`; };
async function openBell() {
  const [list, ns] = await Promise.all([api.notifs(25).catch(() => []), api.notices().catch(() => [])]);
  S.cache.nlist = list; const ann = ns.filter(x => x.unread).length;
  const r = await modal(`<div class="nt-panel"><div class="nt-h"><h4>🔔 Notifications</h4><button class="lnk" data-v="all">Mark all as read</button></div>
    ${ann ? `<button class="nt-ann" data-v="ann">📢 ${ann} announcement${ann === 1 ? '' : 's'} from LCL · open</button>` : ''}
    <div class="nt-list">${list.length ? list.slice(0, 25).map(n => nItem(n, true).replace('data-act="nopen"', 'data-v="o' + n.id + '"')).join('') : '<p class="faint" style="text-align:center;padding:24px 0">You’re all caught up 🎉</p>'}</div>
    <div class="row"><button class="btn" data-v="set">⚙️ Settings & history</button><button class="btn gold" data-v="">Close</button></div></div>`);
  if (r === 'all') { await api.notifMark(null, 'read').catch(() => { }); noticeCount(); if (S.tab === 'alerts') showTab(); return; }
  if (r === 'ann') return openNotices(true);
  if (r === 'set') { S.tab = 'alerts'; return showTab(); }
  if (r && r[0] === 'o') { const n = list.find(x => String(x.id) === r.slice(1)); await api.notifMark([+r.slice(1)], 'read').catch(() => { }); noticeCount(); if (n) nGo(n.url); }
}
function rtStart() {
  if (S.rt || !api.onNotif || !S.profile) return;
  S.rt = api.onNotif(S.profile.id, n => {
    noticeCount(); bellRing();
    if (!document.hidden) toast(`${(NCAT[n.category] || ['🔔'])[0]} ${n.title}`, 'ok');
    if (S.tab === 'alerts' && !document.querySelector('.modal')) showTab();
  });
}
if ('serviceWorker' in navigator) navigator.serviceWorker.addEventListener('message', e => { if (e.data && e.data.type === 'lcl-push' && S.profile) { noticeCount(); bellRing(); } });

// ---- 🔔 Alerts tab: phone notifications, settings, history
VIEWS.alerts = async () => {
  const [prefs, list, devs, here] = await Promise.all([api.notifPrefs().catch(() => null), api.notifs(200).catch(() => []), api.myDevices().catch(() => []), pushHere().catch(() => false)]);
  S.cache.nlist = list; const f = S.cache.nf || 'all', shown = list.filter(n => nIn(n.category, f)), unread = list.filter(n => !n.read).length;
  const perm = PUSH.perm(), canInstall = !!window.__lclInstall && !PUSH.standalone();
  let state;
  if (PUSH.inClaude) state = `<p class="muted">Turn on phone notifications on the LCL website: <b>https://lcl-league.github.io/lcl-league/account.html?tab=alerts</b></p>`;
  else if (PUSH.ios && !PUSH.standalone()) state = `<p class="muted">On iPhone, notifications work in the installed LCL app (iOS 16.4 or later).</p><button class="btn gold" data-act="nios">📱 How to install LCL on iPhone</button>`;
  else if (!PUSH.supported()) state = `<p class="muted">This browser can’t show notifications. Open LCL in Chrome, Edge, Samsung Internet, Firefox or Safari (not inside WhatsApp).</p><button class="btn" data-act="nhelp">Help</button>`;
  else if (perm === 'denied') state = `<p class="muted"><b>Notifications are blocked</b> for this site. ${PUSH.ios ? 'Open iPhone <b>Settings → Notifications → LCL</b> and allow them.' : 'Tap the 🔒 lock or ⓘ icon next to the address, choose <b>Notifications → Allow</b>, then reload.'}</p>`;
  else if (here && prefs && prefs.push !== false) state = `<p class="np-on">✅ Notifications are <b>ON</b> for this device</p><div class="row" style="justify-content:flex-start"><button class="btn gold" data-act="ntest">Send me a test</button><button class="btn" data-act="noff">Turn off on this device</button></div>`;
  else state = `<p class="muted">Get match, fantasy, prediction and reward alerts on this device, even when LCL is closed.</p><button class="btn gold" data-act="non">🔔 Enable notifications</button>`;
  const pushCard = `<section class="sec glass np-card"><h3>📲 Phone & computer notifications</h3>${state}
    ${canInstall ? `<button class="btn" data-act="ninstall" style="margin-top:10px">📲 Install the LCL app</button>` : ''}
    ${!PUSH.ios ? `<p class="faint small" style="margin-top:10px">iPhone user? <button class="lnk" data-act="nios">See the iPhone install guide</button></p>` : ''}
    ${devs.length ? `<details class="wal-h"><summary>Your devices (${devs.length})</summary><div class="list">${devs.map(d => `<div class="kvl"><span>${esc(d.device || 'Device')}</span><span class="faint small">${d.last_ok_at ? 'last alert ' + ago(d.last_ok_at) : 'added ' + ago(d.created_at)}</span></div>`).join('')}</div></details>` : ''}</section>`;
  const setCard = prefs ? `<section class="sec glass"><h3>⚙️ My notification settings</h3><p class="faint small">Choose which notifications you receive. Applies to the bell and your devices.</p>
    ${NPREF.map(([k, t, d]) => `<label class="srow"><span><b style="font-weight:600">${t}</b><br><span class="faint small">${d}</span></span><input type="checkbox" data-act="npref" data-v="${k}" ${prefs[k] !== false ? 'checked' : ''} aria-label="${esc(t)}"></label>`).join('')}
    <div class="row" style="justify-content:flex-start;margin-top:10px"><button class="btn" data-act="nall" data-v="1">✅ Enable all</button><button class="btn" data-act="nall" data-v="0">Disable all</button></div></section>` : '';
  const hist = `<section class="sec glass nt-hist"><div class="nt-h"><h3>🕘 Notification history</h3>${unread ? `<button class="lnk" data-act="nreadall">Mark all as read (${unread})</button>` : ''}</div>
    <div class="nt-f">${NFILTER.map(([k, t]) => `<button class="chip${k === f ? ' on' : ''}" data-act="nf" data-v="${k}">${t}</button>`).join('')}</div>
    <div class="nt-list">${shown.length ? shown.map(n => nItem(n)).join('') : '<p class="faint" style="padding:16px 0">Nothing here yet.</p>'}</div></section>`;
  return hero('🔔 Notifications', 'Matches, fantasy, predictions and rewards — straight to your phone.') + `<div class="grid">${pushCard}${setCard}</div>${hist}`;
};

// ---- 📣 admin: notification management
VIEWS.notify = async () => {
  const [o, tpl] = await Promise.all([api.notifyAdmin(), api.notifTemplates().catch(() => [])]);
  S.cache.nadm = o; S.cache.ntpl = tpl;
  const T = o.totals || {}, D = o.deliveries || {}, fans = o.fans || [], devN = fans.reduce((a, x) => a + (+x.devices || 0), 0), fanN = fans.filter(x => +x.devices > 0).length;
  const st = (ic, v, l) => `<div class="pcard stat"><span class="ic">${ic}</span><div class="v">${v}</div><div class="l">${l}</div></div>`;
  const today = new Date(Date.now() + 5.5 * 36e5).toISOString().slice(0, 10), mt = o.maintenance || {};
  const istD = t => t ? new Date(Date.parse(t) + 5.5 * 36e5).toISOString() : '';
  const form = `<section class="sec glass na-form"><h3>📣 Send a notification</h3>
    <label class="fld"><span>Start from a template</span><select class="inp" data-act="ntpl"><option value="">— none —</option>${tpl.map(t => `<option value="${esc(t.id)}">${esc(t.title)}</option>`).join('')}</select></label>
    <label class="fld"><span>Notification title</span><input class="inp" name="nt" maxlength="120" placeholder="🏏 MATCH STARTING SOON!"></label>
    <label class="fld"><span>Notification message</span><textarea class="inp" name="nb" rows="3" maxlength="600" placeholder="Write the message fans will see"></textarea></label>
    <div class="na-2"><label class="fld"><span>Category</span><select class="inp" name="nc">${Object.entries(NCAT).map(([k, [i, t]]) => `<option value="${k}"${k === 'tournament' ? ' selected' : ''}>${i} ${t}</option>`).join('')}</select></label>
    <label class="fld"><span>Priority</span><select class="inp" name="np"><option value="normal">Normal</option><option value="high">High (wakes the phone)</option><option value="low">Low</option></select></label></div>
    <label class="fld"><span>Target audience</span><select class="inp" name="na" data-act="naud">${NAUD.map(([k, t]) => `<option value="${k}">${t}</option>`).join('')}</select></label>
    <div class="na-fans" hidden><input class="inp" data-act="nfsearch" placeholder="Search fans…"><div class="na-fl">${fans.map(x => `<label class="check"><input type="checkbox" name="nu" value="${esc(x.id)}"> <span>${esc(x.name)}${+x.devices ? ' 📲' : ''}</span></label>`).join('')}</div></div>
    <label class="fld"><span>Destination page (opens on tap)</span><select class="inp" name="nd">${NPAGES.map(([k, t]) => `<option value="${k}">${t}</option>`).join('')}</select></label>
    <div class="na-2"><label class="fld"><span>Scheduled date (IST, optional)</span><input class="inp" type="date" name="ndt" min="${today}"></label><label class="fld"><span>Scheduled time (IST)</span><input class="inp" type="time" name="ntm"></label></div>
    <label class="check"><input type="checkbox" name="npop"> <span>Also show as a popup after sign-in (for 7 days)</span></label>
    <div class="row na-btns"><button class="btn" data-act="nprev">👁 Preview</button><button class="btn" data-act="nreset">Cancel</button><button class="btn" data-act="nsend" data-v="sched">🗓 Schedule</button><button class="btn gold" data-act="nsend" data-v="now">🚀 Send now</button></div></section>`;
  const maint = `<section class="sec glass na-form"><h3>⚙ Website maintenance</h3><p class="faint small">Fans get a notice 3 hours before, when it starts and when it ends. The website shows the banner and the maintenance screen at these times.</p>
    ${mt.from && !mt.cancelled && Date.parse(mt.to) > Date.now() ? `<p class="np-on">🛠 Planned: <b>${new Date(mt.from).toLocaleString([], { timeZone: 'Asia/Kolkata', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' })} – ${new Date(mt.to).toLocaleTimeString([], { timeZone: 'Asia/Kolkata', hour: 'numeric', minute: '2-digit' })} IST</b> <button class="lnk" data-act="nmcancel">Cancel it</button></p>` : ''}
    <div class="na-2"><label class="fld"><span>Maintenance date (IST)</span><input class="inp" type="date" name="md" min="${today}" value="${mt.from && Date.parse(mt.to) > Date.now() ? istD(mt.from).slice(0, 10) : ''}"></label><label class="fld"><span>Affected services</span><input class="inp" name="ms" placeholder="e.g. Fantasy, Predictions" value="${esc(mt.services || '')}"></label></div>
    <div class="na-2"><label class="fld"><span>Start time (IST)</span><input class="inp" type="time" name="ma"></label><label class="fld"><span>End time (IST)</span><input class="inp" type="time" name="mb"></label></div>
    <label class="fld"><span>Message</span><textarea class="inp" name="mm" rows="2" placeholder="Our website will undergo scheduled maintenance. Some features may be temporarily unavailable. We appreciate your patience."></textarea></label>
    <div class="row na-btns"><button class="btn gold" data-act="nmaint">Save maintenance</button></div></section>`;
  const sch = (o.scheduled || []).filter(s => s.status === 'scheduled');
  const lists = `<section class="sec glass"><h3>🗓 Scheduled (${sch.length})</h3>${sch.length ? `<div class="list">${sch.map(s => `<div class="kvl"><span><b>${esc(s.title)}</b><br><span class="faint small">${new Date(s.send_at).toLocaleString([], { timeZone: 'Asia/Kolkata', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' })} IST · ${esc((NAUD.find(a => a[0] === s.audience) || [0, s.audience])[1])}</span></span><button class="btn sm" data-act="ncancel" data-v="${s.id}">Cancel</button></div>`).join('')}</div>` : '<p class="faint">Nothing scheduled.</p>'}</section>
    <section class="sec glass"><h3>📤 Sent by admin</h3>${(o.batches || []).length ? `<table class="t4-board"><thead><tr><th>Notification</th><th>To</th><th>📲 Pushed</th><th>👀 Opened</th><th>⚠ Failed</th></tr></thead><tbody>${o.batches.map(b => `<tr><td class="nmc"><b>${esc(b.title)}</b><br><span class="faint small">${ago(b.at)}</span></td><td>${b.recipients}</td><td>${b.pushed}</td><td>${b.opened}</td><td>${b.failed}</td></tr>`).join('')}</tbody></table>` : '<p class="faint">Nothing sent yet.</p>'}</section>`;
  const auto = `<section class="sec glass"><h3>🤖 Automatic notifications (last 3 days)</h3>${(o.recent_auto || []).length ? `<div class="list">${o.recent_auto.map(a => `<div class="kvl"><span>${(NCAT[a.category] || ['🔔'])[0]} ${esc(a.title)}</span><span class="faint small">${a.n} fan${a.n === 1 ? '' : 's'} · ${ago(a.at)}</span></div>`).join('')}</div>` : '<p class="faint">None yet.</p>'}</section>
    <section class="sec glass"><h3>📲 Registered devices & permission</h3><table class="t4-board"><thead><tr><th>Fan</th><th>Devices</th><th>Type</th><th>Last alert</th><th>Push</th></tr></thead><tbody>${fans.map(x => `<tr><td class="nmc">${esc(x.name)}</td><td>${x.devices}</td><td>${esc(x.platforms || '—')}</td><td>${x.last_ok ? ago(x.last_ok) : '—'}</td><td>${+x.devices ? (x.push_on ? '✅ On' : '⏸ Off') : '<span class="faint">Not enabled</span>'}</td></tr>`).join('')}</tbody></table></section>`;
  return hero('📣 Notification management', 'Send, schedule and track notifications to every LCL fan.') +
    `<div class="stats-row">${st('🔔', T.created || 0, 'Notifications created')}${st('🗓', sch.length, 'Scheduled')}${st('📲', D.ok || 0, 'Successful deliveries')}${st('⚠️', D.failed || 0, 'Failed deliveries')}${st('📱', devN, `Devices (${fanN} fans)`)}</div>
    <div class="grid">${form}${maint}</div><div class="grid">${lists}</div><div class="grid">${auto}</div>`;
};
function nForm() {
  const v = $('#view'), q = n => $(`[name=${n}]`, v);
  const d = q('ndt').value, t = q('ntm').value;
  return { title: q('nt').value.trim(), body: q('nb').value.trim(), category: q('nc').value, audience: q('na').value, users: $$('[name=nu]:checked', v).map(x => x.value),
    url: q('nd').value, priority: q('np').value, popup: q('npop').checked, at: d ? new Date(`${d}T${t || '09:00'}:00+05:30`).toISOString() : null };
}
function nPreview(x) {
  return modal(`<h4>👁 Preview</h4><div class="np-prev"><div class="np-ph"><img src="data/app/icon-192.png" alt=""><div><b>LCL · now</b><strong>${esc(x.title || 'Title')}</strong><span>${esc(x.body || 'Message')}</span></div></div></div>
    <p class="faint small">Category: ${(NCAT[x.category] || ['', ''])[1]} · To: ${esc((NAUD.find(a => a[0] === x.audience) || ['', ''])[1])}${x.audience === 'selected' ? ` (${x.users.length})` : ''} · Opens: ${esc((NPAGES.find(a => a[0] === x.url) || ['', x.url])[1])}${x.at ? ` · Sends ${new Date(x.at).toLocaleString([], { timeZone: 'Asia/Kolkata', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' })} IST` : ''}</p>
    <div class="row"><button class="btn gold" data-v="ok">Close</button></div>`);
}
// clicks for notifications (called first, so "Enable" asks the browser inside the tap)
function notifyClick(act, el, v) {
  if (act === 'non') return pushEnable(el).then(() => showTab()), true;
  if (act === 'noff') return pushOff().then(() => showTab()), true;
  if (act === 'nios') return iosGuide(), true;
  if (act === 'nhelp') return pushHelp(), true;
  if (act === 'ninstall') { const p = window.__lclInstall; if (p) { p.prompt(); p.userChoice.finally(() => { window.__lclInstall = null; showTab(); }); } return true; }
  if (act === 'ntest') { busy(el, true); api.pushTest().then(() => api.pushFlush()).then(() => toast('Test sent — it should appear in a few seconds.', 'ok')).catch(e => toast(e.message, 'err')).finally(() => { busy(el, false); noticeCount(); }); return true; }
  if (act === 'npref') { api.setNotifPrefs({ [v]: el.checked }).then(() => toast(`${el.checked ? 'On' : 'Off'}: ${(NPREF.find(p => p[0] === v) || ['', ''])[1]}`, 'ok')).catch(e => { el.checked = !el.checked; toast(e.message, 'err'); }); return true; }
  if (act === 'nall') { const on = v === '1'; api.setNotifPrefs(Object.fromEntries(NPREF.map(p => [p[0], on]))).then(() => { toast(on ? 'All notifications on' : 'All notifications off', 'ok'); showTab(); }).catch(e => toast(e.message, 'err')); return true; }
  if (act === 'nf') { S.cache.nf = v; showTab(); return true; }
  if (act === 'nreadall') { api.notifMark(null, 'read').then(() => { noticeCount(); showTab(); }); return true; }
  if (act === 'nread') { const n = (S.cache.nlist || []).find(x => String(x.id) === v); api.notifMark([+v], n && n.read ? 'unread' : 'read').then(() => { noticeCount(); showTab(); }); return true; }
  if (act === 'ndel') { api.notifMark([+v], 'delete').then(() => { const r = el.closest('.nt-i'); if (r) r.remove(); noticeCount(); toast('Deleted', 'ok'); }); return true; }
  if (act === 'nopen') { const n = (S.cache.nlist || []).find(x => String(x.id) === v); api.notifMark([+v], 'read').catch(() => { }).then(() => noticeCount()); if (n) { if (n.url && !/tab=alerts/.test(n.url)) nGo(n.url); else modal(`<h4>${esc(n.title)}</h4><p class="muted">${esc(n.body)}</p><p class="faint small">${ago(n.created_at)}</p><div class="row"><button class="btn gold" data-v="ok">Close</button></div>`).then(() => showTab()); } return true; }
  // admin
  if (act === 'nprev') { nPreview(nForm()); return true; }
  if (act === 'nreset') { showTab(); return true; }
  if (act === 'nsend') {
    const x = nForm(); if (!x.title || !x.body) { toast('Write a title and a message.', 'err'); return true; }
    if (v === 'sched' && !x.at) { toast('Choose the scheduled date and time (IST).', 'err'); return true; }
    if (v === 'now') x.at = null;
    if (x.audience === 'selected' && !x.users.length) { toast('Tick at least one fan.', 'err'); return true; }
    (async () => {
      const who = x.audience === 'selected' ? `${x.users.length} selected fan${x.users.length === 1 ? '' : 's'}` : (NAUD.find(a => a[0] === x.audience) || ['', ''])[1].toLowerCase();
      if (!await confirmBox(x.at ? 'Schedule this notification?' : 'Send this notification now?', `“${x.title}” to ${who}${x.at ? ' on ' + new Date(x.at).toLocaleString([], { timeZone: 'Asia/Kolkata', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' }) + ' IST' : ''}.`, x.at ? 'Schedule' : 'Send now', 'gold')) return;
      busy(el, true);
      try { const r = await api.notifySend(x); if (r.scheduled) toast('Scheduled ✓', 'ok'); else { toast(`Sent to ${r.sent} fan${r.sent === 1 ? '' : 's'} ✓ — delivering to phones…`, 'ok'); const d = await api.pushFlush(); if (d) toast(`📲 Delivered to ${d.sent} device${d.sent === 1 ? '' : 's'}${d.failed ? `, ${d.failed} failed` : ''}`, 'ok'); } showTab(); }
      catch (e) { toast(e.message, 'err'); } finally { busy(el, false); }
    })(); return true;
  }
  if (act === 'ncancel') { api.notifyCancel(+v).then(() => { toast('Cancelled', 'ok'); showTab(); }).catch(e => toast(e.message, 'err')); return true; }
  if (act === 'nmaint') {
    const w = $('#view'), q = n => $(`[name=${n}]`, w), d = q('md').value, a = q('ma').value, b = q('mb').value;
    if (!d || !a || !b) { toast('Choose the date, start time and end time (IST).', 'err'); return true; }
    const A = new Date(`${d}T${a}:00+05:30`), B = new Date(`${d}T${b}:00+05:30`); if (B <= A) B.setDate(B.getDate() + 1);
    api.maintSet(A.toISOString(), B.toISOString(), q('mm').value, q('ms').value).then(() => { toast('Maintenance saved ✓ — fans will be notified', 'ok'); showTab(); }).catch(e => toast(e.message, 'err')); return true;
  }
  if (act === 'nmcancel') { api.maintCancel().then(() => { toast('Maintenance cancelled', 'ok'); showTab(); }).catch(e => toast(e.message, 'err')); return true; }
  return false;
}
document.addEventListener('change', e => {
  const t = e.target;
  if (t.matches('[data-act=ntpl]')) { const x = (S.cache.ntpl || []).find(r => r.id === t.value); if (!x) return; const w = $('#view'); $('[name=nt]', w).value = x.title; $('[name=nb]', w).value = x.body; $('[name=nc]', w).value = x.category; if (x.url && NPAGES.some(p => p[0] === x.url)) $('[name=nd]', w).value = x.url; }
  if (t.matches('[data-act=naud]')) { const b = $('.na-fans'); if (b) b.hidden = t.value !== 'selected'; }
});
document.addEventListener('input', e => { const t = e.target; if (t.matches('[data-act=nfsearch]')) { const q = t.value.toLowerCase(); $$('.na-fl label').forEach(l => { l.hidden = !!q && !l.textContent.toLowerCase().includes(q); }); } });

boot();
