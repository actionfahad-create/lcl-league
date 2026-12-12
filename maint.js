// Scheduled maintenance: full-screen notice inside the window set in data/maintenance.json, a small banner before it.
// Admin preview: open any page with ?maint=off once to bypass on that device (?maint=on to undo).
(function () {
  try { const q = new URLSearchParams(location.search).get('maint'); if (q === 'off') localStorage.setItem('lcl-maint-off', '1'); if (q === 'on') localStorage.removeItem('lcl-maint-off'); } catch (_) {}
  let bypass = false; try { bypass = localStorage.getItem('lcl-maint-off') === '1'; } catch (_) {}
  const css = `.lclm-ov{position:fixed;inset:0;z-index:2147483000;background:radial-gradient(900px 700px at 80% -10%,#2a3f8f 0,transparent 60%),linear-gradient(180deg,#0a1230,#060b1f);color:#fff;display:flex;align-items:center;justify-content:center;padding:24px;font-family:system-ui,-apple-system,Segoe UI,Arial,sans-serif;text-align:center}
.lclm-box{max-width:460px}.lclm-ic{font-size:64px}.lclm-box h2{margin:10px 0 8px;font-size:28px;color:#f5c542}.lclm-box p{margin:8px 0;line-height:1.5;color:#c9d3f5;font-size:16px}
.lclm-cd{margin-top:16px;font-size:34px;font-weight:800;letter-spacing:2px;color:#fff}.lclm-cd small{display:block;font-size:12px;letter-spacing:1px;color:#8ea0d8;font-weight:600}
.lclm-bar{position:fixed;left:0;right:0;top:0;z-index:2147483000;background:#f5c542;color:#1a1200;font:600 13px/1.35 system-ui,Arial,sans-serif;padding:8px 40px 8px 12px;text-align:center}
.lclm-bar button{position:absolute;right:8px;top:50%;transform:translateY(-50%);border:0;background:transparent;font-size:18px;cursor:pointer;color:#1a1200}`;
  const fmt = ms => { const s = Math.max(0, Math.floor(ms / 1000)); return [Math.floor(s / 3600), Math.floor(s / 60) % 60, s % 60].map(n => String(n).padStart(2, '0')).join(':'); };
  const local = d => d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  let cfg = null, ov = null, bar = null;
  function tick() {
    if (!cfg) return;
    const now = Date.now(), a = Date.parse(cfg.from), b = Date.parse(cfg.to);
    if (!(a && b) || now >= b || cfg.cancelled) { if (ov) { ov.remove(); ov = null; location.reload(); } if (bar) { bar.remove(); bar = null; } return; }
    if (now >= a && !bypass) {
      if (!ov) { ov = document.createElement('div'); ov.className = 'lclm-ov'; ov.innerHTML = `<div class="lclm-box"><div class="lclm-ic">🛠️</div><h2></h2><p class="m1"></p><p class="m2"></p><div class="lclm-cd"><small>BACK IN</small><span></span></div></div>`;
        ov.querySelector('h2').textContent = cfg.title || 'Website maintenance'; ov.querySelector('.m1').textContent = cfg.message || ''; ov.querySelector('.m2').textContent = cfg.message_ml || '';
        document.body.appendChild(ov); if (bar) { bar.remove(); bar = null; } }
      ov.querySelector('.lclm-cd span').textContent = fmt(b - now);
    } else if (now < a && a - now <= (cfg.notice_hours || 12) * 3600e3 && !bar && !sessionStorage.getItem('lclm-x')) {
      bar = document.createElement('div'); bar.className = 'lclm-bar';
      const ist = d => d.toLocaleTimeString([], { timeZone: 'Asia/Kolkata', hour: 'numeric', minute: '2-digit' }), day = new Date(a).toLocaleDateString([], { timeZone: 'Asia/Kolkata', day: 'numeric', month: 'short' });
      bar.textContent = `⚙️ Scheduled maintenance ${day}, ${ist(new Date(a))} – ${ist(new Date(b))} IST (${local(new Date(a))} – ${local(new Date(b))} your time)${cfg.services ? ' · ' + cfg.services : ''}.`;
      const x = document.createElement('button'); x.textContent = '×'; x.onclick = () => { bar.remove(); bar = null; try { sessionStorage.setItem('lclm-x', '1'); } catch (_) {} }; bar.appendChild(x);
      document.body.appendChild(bar);
      try { if (!localStorage.getItem('lclm-pop-' + cfg.from)) { localStorage.setItem('lclm-pop-' + cfg.from, '1'); const pp = document.createElement('div'); pp.className = 'lclm-ov'; pp.style.background = 'rgba(4,8,24,.88)'; pp.innerHTML = `<div class="lclm-box" style="background:#0d1636;border:1px solid #f5c54255;border-radius:20px;padding:24px"><div class="lclm-ic">⚙️</div><h2></h2><p class="m1"></p><p class="m2"></p><button style="margin-top:14px;background:#f5c542;border:0;border-radius:999px;padding:10px 26px;font-weight:800;cursor:pointer">OK</button></div>`; pp.querySelector('h2').textContent = cfg.title; pp.querySelector('.m1').textContent = cfg.message; pp.querySelector('.m2').textContent = cfg.message_ml || ''; pp.querySelector('button').onclick = () => pp.remove(); document.body.appendChild(pp); } } catch (_) {}
    }
  }
  function start() {
    const st = document.createElement('style'); st.textContent = css; document.head.appendChild(st);
    // admin-planned maintenance (Notify page) wins over the file in the repo
    const SB = 'https://irowyqudtcthbgjciguy.supabase.co', KEY = 'sb_publishable_hy_BLGeyceUp1kid2i-sJA_kuqEPirp';
    const live = fetch(SB + '/rest/v1/rpc/maintenance_info', { method: 'POST', headers: { apikey: KEY, 'Content-Type': 'application/json' }, body: '{}' }).then(r => r.ok ? r.json() : null).catch(() => null);
    const file = fetch('data/maintenance.json?t=' + Date.now(), { cache: 'no-store' }).then(r => r.ok ? r.json() : null).catch(() => null);
    Promise.all([live, file]).then(([l, f]) => {
      const ok = j => j && !j.cancelled && Date.parse(j.to) > Date.now();
      cfg = ok(l) ? Object.assign({ notice_hours: 12 }, l, { title: l.title || 'Website maintenance', message_ml: l.message_ml || '' }) : f;
      tick(); setInterval(tick, 1000);
    });
  }
  if (document.body) start(); else document.addEventListener('DOMContentLoaded', start);
})();
