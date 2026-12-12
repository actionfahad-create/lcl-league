// LCL Web Push sender (Supabase Edge Function "lcl-push").
// Delivers notifications waiting in the queue to every registered device of each fan.
// Safe to call by anyone: it only delivers what the database already queued (written only by server-side
// functions and admins). VAPID keys: made here on the first run and kept in table lcl_push_keys (service role only),
// so the private key never leaves Supabase. (Optional override: secrets VAPID_PUBLIC_KEY / VAPID_PRIVATE_KEY.)
// Deploy with "Verify JWT" OFF (the database scheduler calls it without a user sign-in).
import webpush from "npm:web-push@3.6.7";
import { createClient } from "npm:@supabase/supabase-js@2.45.4";

let PUB = Deno.env.get("VAPID_PUBLIC_KEY") ?? "";
let PRIV = Deno.env.get("VAPID_PRIVATE_KEY") ?? "";
const SUBJ = Deno.env.get("VAPID_SUBJECT") ?? "https://lcl-league.github.io/lcl-league";
const SITE = "https://lcl-league.github.io/lcl-league/";
const ORIGINS = ["https://lcl-league.github.io", "https://claude.ai"];

const sb = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } });

function cors(req: Request) {
  const o = req.headers.get("origin") ?? "";
  return {
    "Access-Control-Allow-Origin": ORIGINS.includes(o) || /\.claudeusercontent\.com$/.test(o) ? o : ORIGINS[0],
    "Access-Control-Allow-Headers": "authorization, apikey, content-type, x-client-info",
    "Access-Control-Allow-Methods": "POST, GET, OPTIONS",
    "Vary": "Origin",
  };
}

type Sub = { id: number; endpoint: string; p256dh: string; auth: string };
type Row = { id: number; title: string; body: string; url: string | null; category: string; priority: string; subs: Sub[] | null };

async function deliver() {
  let sent = 0, failed = 0, rounds = 0;
  while (rounds++ < 10) {
    const { data, error } = await sb.rpc("push_claim", { p_limit: 100 });
    if (error) throw new Error("push_claim: " + error.message);
    const rows = (data ?? []) as Row[];
    if (!rows.length) break;
    const results: { n: number; s: number; ok: boolean; code?: number; err?: string }[] = [];
    await Promise.all(rows.flatMap((r) => (r.subs ?? []).map(async (s) => {
      const payload = JSON.stringify({
        id: r.id, title: r.title, body: r.body, category: r.category,
        url: new URL(r.url || "account.html?tab=alerts", SITE).href,
      });
      try {
        const res = await webpush.sendNotification({ endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } }, payload, {
          TTL: r.priority === "low" ? 3600 * 6 : 86400,
          urgency: r.priority === "high" ? "high" : "normal",
          timeout: 15000,
        });
        results.push({ n: r.id, s: s.id, ok: true, code: res.statusCode });
        sent++;
      } catch (e) {
        const err = e as { statusCode?: number; body?: string; message?: string };
        results.push({ n: r.id, s: s.id, ok: false, code: err.statusCode, err: String(err.body || err.message || e).slice(0, 300) });
        failed++;
      }
    })));
    // rows with no device left (removed in between) still need closing
    for (const r of rows) if (!(r.subs ?? []).length) results.push({ n: r.id, s: 0, ok: false, err: "no device" });
    const { error: e2 } = await sb.rpc("push_done", { p: results });
    if (e2) throw new Error("push_done: " + e2.message);
  }
  return { sent, failed };
}

// key pair kept inside Supabase (created once)
async function keys() {
  if (PUB && PRIV) return;
  const { data, error } = await sb.from("lcl_push_keys").select("public_key, private_key").eq("id", 1).maybeSingle();
  if (error) throw new Error("keys: " + error.message);
  if (data) { PUB = data.public_key; PRIV = data.private_key; return; }
  const k = webpush.generateVAPIDKeys();
  const { error: e2 } = await sb.from("lcl_push_keys").insert({ id: 1, public_key: k.publicKey, private_key: k.privateKey });
  if (e2 && !/duplicate/i.test(e2.message)) throw new Error("keys: " + e2.message);
  if (e2) return keys();
  PUB = k.publicKey; PRIV = k.privateKey;
}

Deno.serve(async (req) => {
  const h = { ...cors(req), "Content-Type": "application/json" };
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors(req) });
  try {
    await keys();
    webpush.setVapidDetails(SUBJ.startsWith("http") || SUBJ.startsWith("mailto:") ? SUBJ : "mailto:" + SUBJ, PUB, PRIV);
    const out = await deliver();
    return new Response(JSON.stringify(out), { headers: h });
  } catch (e) {
    return new Response(JSON.stringify({ error: String((e as Error).message || e) }), { status: 500, headers: h });
  }
});
