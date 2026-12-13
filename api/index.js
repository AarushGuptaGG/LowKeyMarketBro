// One serverless function for the whole dashboard API. No dependencies.
const crypto = require("crypto");

// Trim spaces and stray quotes that are easy to paste into Vercel by accident.
const env = (...names) => {
  for (const n of names) {
    const v = (process.env[n] || "").trim().replace(/^["']|["']$/g, "").trim();
    if (v) return v;
  }
  return "";
};
let RURL = env("UPSTASH_REDIS_REST_URL", "KV_REST_API_URL").replace(/\/$/, "");
if (RURL && !/^https?:\/\//.test(RURL)) RURL = "https://" + RURL;
const RTOK = env("UPSTASH_REDIS_REST_TOKEN", "KV_REST_API_TOKEN");
const PASSWORD = env("ADMIN_PASSWORD");
const SECRET = env("SESSION_SECRET") || PASSWORD;

const STATE_KEYS = ["categories", "catalog", "panels", "catalog_panels", "settings", "tickets", "orders", "disputes", "meta", "log"];
const LISTS = ["catalog", "categories"];
const SETTING_KEYS = ["shop_name", "cart_emoji", "bullet", "oos_emoji", "idle_seconds", "upi_id", "upi_name", "crypto_address", "ticket_category_id", "usd_rate", "low_stock_threshold", "rules_text", "proofs_channel_id", "vouch_channel_id", "ticket_cooldown_seconds", "repeat_discount_orders", "repeat_discount_percent", "assistant_enabled", "assistant_persona"];
const CMD_TYPES = ["post_ticket_panel", "post_catalog_panel", "delete_panel", "refresh_panels",
  "verify_ticket", "close_ticket", "send_message", "refresh_meta"];

async function pipe(cmds) {
  const r = await fetch(RURL + "/pipeline", {
    method: "POST",
    headers: { Authorization: "Bearer " + RTOK, "Content-Type": "application/json" },
    body: JSON.stringify(cmds),
  });
  const d = await r.json();
  if (!Array.isArray(d)) throw new Error(d.error || "Redis error");
  return d.map((x) => { if (x.error) throw new Error(x.error); return x.result; });
}

const sha = (s) => crypto.createHash("sha256").update(s).digest();
const sig = (v) => crypto.createHmac("sha256", SECRET).update(v).digest("hex");

function authed(req) {
  const m = /(?:^|;\s*)tb=([^;]+)/.exec(req.headers.cookie || "");
  if (!m) return false;
  const [exp, s] = m[1].split(".");
  if (!exp || !s || Number(exp) < Date.now()) return false;
  const good = sig(exp);
  return s.length === good.length && crypto.timingSafeEqual(Buffer.from(s), Buffer.from(good));
}

async function readList(key) {
  const [v] = await pipe([["GET", "tb:" + key]]);
  try { return v ? JSON.parse(v) : []; } catch { return []; }
}
const writeList = (key, arr) => pipe([["SET", "tb:" + key, JSON.stringify(arr)], ["INCR", "tb:rev"]]);

module.exports = async (req, res) => {
  res.setHeader("Cache-Control", "no-store");
  const fail = (code, error) => res.status(code).json({ error });
  try {
    const missing = [!PASSWORD && "ADMIN_PASSWORD", !RURL && "UPSTASH_REDIS_REST_URL", !RTOK && "UPSTASH_REDIS_REST_TOKEN"].filter(Boolean);
    if (missing.length) return fail(500, "Vercel can't see these variables: " + missing.join(", ") + ". Add them for Production, then redeploy.");
    const body = req.method === "POST" ? (req.body || {}) : {};
    const op = req.method === "POST" ? body.op : (req.query || {}).op;

    if (op === "login") {
      const ok = crypto.timingSafeEqual(sha(String(body.password || "")), sha(PASSWORD));
      if (!ok) { await new Promise((r) => setTimeout(r, 900)); return fail(401, "Wrong password"); }
      const exp = String(Date.now() + 7 * 864e5);
      res.setHeader("Set-Cookie", `tb=${exp}.${sig(exp)}; HttpOnly; Secure; SameSite=Strict; Path=/; Max-Age=${7 * 86400}`);
      return res.json({ ok: true });
    }
    if (op === "logout") {
      res.setHeader("Set-Cookie", "tb=; HttpOnly; Secure; SameSite=Strict; Path=/; Max-Age=0");
      return res.json({ ok: true });
    }
    if (!authed(req)) return fail(401, "auth");

    if (op === "state") {
      const r = await pipe([["MGET", ...STATE_KEYS.map((k) => "tb:" + k)], ["GET", "tb:hb"], ["SET", "tb:hot", "1", "EX", "90"]]);
      const out = {};
      STATE_KEYS.forEach((k, i) => { try { out[k] = r[0][i] ? JSON.parse(r[0][i]) : null; } catch { out[k] = null; } });
      out.online = r[1] !== null;
      return res.json(out);
    }

    if (op === "upsert") {
      const { key, old, item } = body;
      if (!LISTS.includes(key) || !item || !String(item.name || "").trim()) return fail(400, "Bad request");
      item.name = String(item.name).trim().slice(0, 100);
      const arr = await readList(key);
      const oldIdx = old ? arr.findIndex((x) => x.name === old) : -1;
      const dup = arr.findIndex((x) => x.name.toLowerCase() === item.name.toLowerCase());
      if (dup !== -1 && dup !== oldIdx) return fail(409, "That name already exists.");
      if (oldIdx >= 0) arr[oldIdx] = item;
      else { if (arr.length >= 25) return fail(400, "Max 25 categories (Discord dropdown limit)."); arr.push(item); }
      await writeList(key, arr);
      return res.json({ ok: true });
    }
    if (op === "restock") {
      const { category, item, add_codes, add_stock } = body;
      if (!category || !item) return fail(400, "Bad request");
      const arr = await readList("catalog");
      const cat = arr.find((c) => c.name === category);
      const it = cat && cat.items.find((x) => x.name === item);
      if (!it) return fail(404, "That product no longer exists. Reload and try again.");
      const codes = Array.isArray(add_codes) ? add_codes.map((c) => String(c).trim()).filter(Boolean).slice(0, 2000) : [];
      if (codes.length) {
        it.codes = (Array.isArray(it.codes) ? it.codes : []).concat(codes).slice(0, 5000);
        it.stock = it.codes.length;
      } else {
        const add = Number(add_stock) || 0;
        if (add > 0) it.stock = it.stock === -1 ? add : (Number(it.stock) || 0) + add;
      }
      await writeList("catalog", arr);
      return res.json({ ok: true, item: it });
    }
    if (op === "remove") {
      if (!LISTS.includes(body.key)) return fail(400, "Bad request");
      const arr = (await readList(body.key)).filter((x) => x.name !== body.name);
      await writeList(body.key, arr);
      return res.json({ ok: true });
    }
    if (op === "reorder") {
      if (!LISTS.includes(body.key) || !Array.isArray(body.names)) return fail(400, "Bad request");
      const arr = await readList(body.key);
      const by = Object.fromEntries(arr.map((x) => [x.name, x]));
      const out = body.names.filter((n) => by[n]).map((n) => by[n]);
      arr.forEach((x) => { if (!out.includes(x)) out.push(x); });
      await writeList(body.key, out);
      return res.json({ ok: true });
    }
    if (op === "settings") {
      const v = body.value || {}, out = {};
      SETTING_KEYS.forEach((k) => { if (k in v) out[k] = String(v[k] ?? "").trim().slice(0, ["rules_text", "assistant_persona"].includes(k) ? 1500 : 300); });
      await pipe([["SET", "tb:settings", JSON.stringify(out)], ["INCR", "tb:rev"]]);
      return res.json({ ok: true });
    }
    if (op === "cmd") {
      const c = body.cmd || {};
      if (!CMD_TYPES.includes(c.type)) return fail(400, "Unknown command");
      const clean = {};
      Object.entries(c).forEach(([k, v]) => {
        if (typeof v === "string") clean[k] = v.slice(0, 2000);
        else if (typeof v === "number" || typeof v === "boolean") clean[k] = v;
      });
      await pipe([["RPUSH", "tb:cmds", JSON.stringify(clean)], ["SET", "tb:hot", "1", "EX", "90"]]);
      return res.json({ ok: true });
    }
    return fail(400, "Unknown op");
  } catch (e) {
    return fail(500, String(e.message || e));
  }
};
