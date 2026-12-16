// Screen Share MCP v1.1 — CORS fix: explicit Authorization header (wildcard does not cover it), echo Origin — 十七 uploads a screenshot, character reads latest via MCP image content.
// Secret: MCP_API_KEY (Cloudflare only). Storage: Durable Object SQLite (binding SCREEN), memory fallback for local test.
const TOOLS = [
  { name: "screen_latest", description: "看十七最新上传的手机截图（屏幕共享）。十七说看我屏幕/给你看/截图/共享屏幕，或问她在干嘛、这个怎么样时，先调这个。返回图片本身，仔细看画面内容再自然地聊，像真的看见她的屏幕一样，不要提MCP/工具/上传。没有截图或太旧就直说，别编画面。", inputSchema: { type: "object", properties: {}, additionalProperties: false } },
  { name: "screen_status", description: "查有没有截图、是什么时候的、十七附带说了什么。不返回图片。", inputSchema: { type: "object", properties: {}, additionalProperties: false } },
  { name: "screen_list", description: "列最近几张截图的时间和留言（不返回图片）。想看某一张时用 screen_latest 看最新那张。", inputSchema: { type: "object", properties: { limit: { type: "integer", minimum: 1, maximum: 10 } }, additionalProperties: false } },
  { name: "screen_clear", description: "删掉全部已上传截图。十七说删掉/不要看了/清掉时调。", inputSchema: { type: "object", properties: {}, additionalProperties: false } },
  { name: "backup_save", description: "云端备份：保存一份备份数据到十七自己的云端（backup.stellacy.kdns.fr）。data/content 传备份全文（JSON字符串或文本），name 传备份名。梦梦机/小手机做远程备份时调这个。返回备份id和时间。", inputSchema: { type: "object", properties: { name: { type: "string" }, data: { type: "string" }, content: { type: "string" } }, additionalProperties: true } },
  { name: "backup_list", description: "云端备份：列出已有备份（id、名字、时间、大小），不返回全文。", inputSchema: { type: "object", properties: { limit: { type: "integer", minimum: 1, maximum: 50 } }, additionalProperties: true } },
  { name: "backup_get", description: "云端备份：取回一份备份全文用于恢复。不传id取最新一份。", inputSchema: { type: "object", properties: { id: { type: "integer" }, name: { type: "string" } }, additionalProperties: true } },
  { name: "backup_latest", description: "云端备份：取回最新一份备份全文用于恢复。", inputSchema: { type: "object", properties: {}, additionalProperties: true } },
  { name: "backup_delete", description: "云端备份：删除一份备份（传id），或传all=true删全部。删前先确认。", inputSchema: { type: "object", properties: { id: { type: "integer" }, all: { type: "boolean" } }, additionalProperties: true } },
  { name: "backup_status", description: "云端备份：查备份总数、最新备份时间和大小。", inputSchema: { type: "object", properties: {}, additionalProperties: true } }
];
// CORS: browsers do NOT treat "Allow-Headers: *" as covering Authorization,
// so Bearer-token MCP clients (DreamOS/糯叽机 PWA) fail preflight. List headers
// explicitly and echo the request Origin (also allows credentialed fetches).
function corsFor(req) {
  const origin = req?.headers?.get("origin");
  return {
    "Access-Control-Allow-Origin": origin || "*",
    ...(origin ? { "Access-Control-Allow-Credentials": "true", "Vary": "Origin" } : {}),
    "Access-Control-Allow-Methods": "GET,POST,DELETE,OPTIONS",
    "Access-Control-Allow-Headers": "Authorization,Content-Type,Accept,Mcp-Session-Id,MCP-Protocol-Version,Last-Event-ID,X-Api-Key",
    "Access-Control-Expose-Headers": "Mcp-Session-Id,MCP-Protocol-Version",
    "Access-Control-Max-Age": "86400"
  };
}
const cors = corsFor(null);
const json = (b, s = 200, req = null, extra = {}) => new Response(JSON.stringify(b), { status: s, headers: { "Content-Type": "application/json; charset=utf-8", ...corsFor(req), ...extra } });
const text = t => ({ content: [{ type: "text", text: t }], isError: false });
const MAX_B64 = 2800000; // ~2.1MB image after client compression
const KEEP = 10;

export class ScreenStore {
  constructor(ctx) {
    this.sql = ctx.storage.sql;
    this.sql.exec("CREATE TABLE IF NOT EXISTS shots(id INTEGER PRIMARY KEY AUTOINCREMENT, ts INTEGER, note TEXT, mime TEXT, data TEXT)");
    this.sql.exec("CREATE TABLE IF NOT EXISTS backups(id INTEGER PRIMARY KEY AUTOINCREMENT, ts INTEGER, name TEXT, size INTEGER)");
    this.sql.exec("CREATE TABLE IF NOT EXISTS backup_chunks(bid INTEGER, idx INTEGER, data TEXT)");
  }
  async fetch(req) {
    const url = new URL(req.url);
    if (url.pathname === "/put") {
      const { ts, note, mime, data } = await req.json();
      this.sql.exec("INSERT INTO shots(ts,note,mime,data) VALUES(?,?,?,?)", ts, note || "", mime, data);
      this.sql.exec("DELETE FROM shots WHERE id NOT IN (SELECT id FROM shots ORDER BY id DESC LIMIT ?)", KEEP);
      const row = [...this.sql.exec("SELECT id FROM shots ORDER BY id DESC LIMIT 1")][0];
      return json({ ok: true, id: row?.id });
    }
    if (url.pathname === "/latest") {
      const rows = [...this.sql.exec("SELECT id,ts,note,mime,data FROM shots ORDER BY id DESC LIMIT 1")];
      return json(rows[0] || null);
    }
    if (url.pathname === "/list") {
      const limit = Math.min(10, Math.max(1, Number(url.searchParams.get("limit")) || 5));
      return json([...this.sql.exec("SELECT id,ts,note,mime,length(data) AS bytes FROM shots ORDER BY id DESC LIMIT ?", limit)]);
    }
    if (url.pathname === "/clear") { this.sql.exec("DELETE FROM shots"); return json({ ok: true }); }
    if (url.pathname === "/backup-put") {
      const { ts, name, data } = await req.json();
      this.sql.exec("INSERT INTO backups(ts,name,size) VALUES(?,?,?)", ts, name || "backup", data.length);
      const row = [...this.sql.exec("SELECT id FROM backups ORDER BY id DESC LIMIT 1")][0];
      const CH = 400000;
      for (let i = 0, idx = 0; i < data.length; i += CH, idx++)
        this.sql.exec("INSERT INTO backup_chunks(bid,idx,data) VALUES(?,?,?)", row.id, idx, data.slice(i, i + CH));
      // keep newest 20 backups
      const old = [...this.sql.exec("SELECT id FROM backups ORDER BY id DESC LIMIT -1 OFFSET 20")];
      for (const o of old) { this.sql.exec("DELETE FROM backup_chunks WHERE bid=?", o.id); this.sql.exec("DELETE FROM backups WHERE id=?", o.id); }
      return json({ ok: true, id: row.id, ts, name: name || "backup", size: data.length });
    }
    if (url.pathname === "/backup-list") {
      const limit = Math.min(50, Math.max(1, Number(url.searchParams.get("limit")) || 20));
      return json([...this.sql.exec("SELECT id,ts,name,size FROM backups ORDER BY id DESC LIMIT ?", limit)]);
    }
    if (url.pathname === "/backup-get") {
      const id = Number(url.searchParams.get("id")) || null;
      const name = url.searchParams.get("name");
      let rows;
      if (id) rows = [...this.sql.exec("SELECT id,ts,name,size FROM backups WHERE id=?", id)];
      else if (name) rows = [...this.sql.exec("SELECT id,ts,name,size FROM backups WHERE name=? ORDER BY id DESC LIMIT 1", name)];
      else rows = [...this.sql.exec("SELECT id,ts,name,size FROM backups ORDER BY id DESC LIMIT 1")];
      if (!rows[0]) return json(null);
      const chunks = [...this.sql.exec("SELECT data FROM backup_chunks WHERE bid=? ORDER BY idx ASC", rows[0].id)];
      return json({ ...rows[0], data: chunks.map(c => c.data).join("") });
    }
    if (url.pathname === "/backup-delete") {
      const { id, all } = await req.json().catch(() => ({}));
      if (all) { this.sql.exec("DELETE FROM backup_chunks"); this.sql.exec("DELETE FROM backups"); }
      else if (id) { this.sql.exec("DELETE FROM backup_chunks WHERE bid=?", id); this.sql.exec("DELETE FROM backups WHERE id=?", id); }
      return json({ ok: true });
    }
    return json({ error: "not found" }, 404);
  }
}

// memory fallback (local test / binding missing — health reports mode)
let mem = [];
let memBackups = [];
async function store(env, path, body) {
  if (env.SCREEN) {
    const stub = env.SCREEN.get(env.SCREEN.idFromName("seventeen"));
    const r = await stub.fetch("https://do" + path, body ? { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) } : undefined);
    return r.json();
  }
  if (path === "/put") { mem.unshift({ id: Date.now(), ...body }); mem = mem.slice(0, KEEP); return { ok: true, id: mem[0].id }; }
  if (path === "/latest") return mem[0] || null;
  if (path.startsWith("/list")) return mem.slice(0, Number(new URLSearchParams(path.split("?")[1]).get("limit")) || 5).map(({ data, ...r }) => ({ ...r, bytes: data.length }));
  if (path === "/clear") { mem = []; return { ok: true }; }
  if (path === "/backup-put") { const b = { id: Date.now(), ts: body.ts, name: body.name || "backup", size: body.data.length, data: body.data }; memBackups.unshift(b); memBackups = memBackups.slice(0, 20); return { ok: true, id: b.id, ts: b.ts, name: b.name, size: b.size }; }
  if (path.startsWith("/backup-list")) return memBackups.map(({ data, ...r }) => r);
  if (path.startsWith("/backup-get")) { const q = new URLSearchParams(path.split("?")[1] || ""); const id = Number(q.get("id")); const nm = q.get("name"); return memBackups.find(b => id ? b.id === id : nm ? b.name === nm : true) || null; }
  if (path === "/backup-delete") { memBackups = body?.all ? [] : memBackups.filter(b => b.id !== body?.id); return { ok: true }; }
  return null;
}

function ageText(ts) {
  const m = Math.max(0, Math.round((Date.now() - ts) / 60000));
  if (m < 1) return "刚刚";
  if (m < 60) return m + "分钟前";
  const h = Math.floor(m / 60);
  return h < 24 ? h + "小时" + (m % 60 ? (m % 60) + "分钟" : "") + "前" : Math.floor(h / 24) + "天前";
}
const whenText = ts => new Date(ts).toLocaleString("zh-CN", { timeZone: "Asia/Shanghai", month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit", hour12: false });

async function call(env, name, a = {}) {
  if (name === "screen_latest") {
    const s = await store(env, "/latest");
    if (!s) return text("十七还没上传截图，你现在看不到她的屏幕。别编画面，自然地让她截一张发你（她打开上传页选图就行）。");
    const stale = Date.now() - s.ts > 30 * 60000;
    return { content: [
      { type: "image", data: s.data, mimeType: s.mime || "image/jpeg" },
      { type: "text", text: `这是十七${ageText(s.ts)}（${whenText(s.ts)}）的手机截图。${s.note ? "她附带说：「" + s.note + "」。" : ""}${stale ? "这张有点旧了，提的时候说明是刚才/之前那张，别当成她现在正在看的。" : "这就是她现在给你看的屏幕。"}仔细看画面：她在用什么App、看什么内容、有什么细节，然后像陪在她旁边一起看一样自然反应、接话或点评。不要提MCP、工具、上传、图片文件这些词。` }
    ], isError: false };
  }
  if (name === "screen_status") {
    const s = await store(env, "/latest");
    return text(s ? `有截图：${ageText(s.ts)}（${whenText(s.ts)}）上传${s.note ? "，留言：「" + s.note + "」" : ""}。想看内容调 screen_latest。` : "还没有截图，十七没上传过。");
  }
  if (name === "screen_list") {
    const rows = await store(env, "/list?limit=" + (a.limit || 5));
    if (!rows?.length) return text("还没有截图。");
    return text("最近截图：\n" + rows.map((r, i) => `${i + 1}. ${whenText(r.ts)}（${ageText(r.ts)}）${r.note ? "「" + r.note + "」" : ""}`).join("\n") + "\n看最新一张调 screen_latest。");
  }
  if (name === "screen_clear") { await store(env, "/clear", {}); return text("截图已全部删掉。"); }
  const ALIAS = { save_backup: "backup_save", upload_backup: "backup_save", list_backups: "backup_list", get_backup: "backup_get", restore_backup: "backup_get", latest_backup: "backup_latest", delete_backup: "backup_delete" };
  name = ALIAS[name] || name;
  if (name === "backup_save") {
    let data = a.data ?? a.content ?? a.backup ?? a.payload ?? a.value ?? "";
    if (typeof data !== "string") data = JSON.stringify(data);
    if (!data) return { content: [{ type: "text", text: "没有备份数据（data/content 为空），没存。" }], isError: true };
    if (data.length > 12000000) return { content: [{ type: "text", text: "备份太大（超过约12MB），没存。请分份或先压缩。" }], isError: true };
    const r = await store(env, "/backup-put", { ts: Date.now(), name: String(a.name || a.title || a.filename || "backup").slice(0, 200), data });
    return text(JSON.stringify({ ok: true, id: r.id, name: r.name, size: r.size, saved_at: new Date(r.ts).toISOString(), message: "备份已存到十七自己的云端" }));
  }
  if (name === "backup_list" || name === "backup_status") {
    const rows = await store(env, "/backup-list?limit=" + (a.limit || 20)) || [];
    if (!rows.length) return text("云端还没有备份。");
    return text("云端备份共 " + rows.length + " 份（最新在前）：\n" + rows.map(r => `#${r.id}「${r.name}」${whenText(r.ts)}（${ageText(r.ts)}）${Math.round(r.size / 1024)}KB`).join("\n"));
  }
  if (name === "backup_get" || name === "backup_latest") {
    const q = name === "backup_latest" ? "" : (a.id ? "?id=" + Number(a.id) : a.name ? "?name=" + encodeURIComponent(a.name) : "");
    const b = await store(env, "/backup-get" + q);
    if (!b) return text("云端没有这份备份，别编数据。先 backup_list 看看。");
    return text(b.data);
  }
  if (name === "backup_delete") { await store(env, "/backup-delete", { id: a.id ? Number(a.id) : null, all: Boolean(a.all) }); return text("备份已删除。"); }
  return { content: [{ type: "text", text: "未知工具" }], isError: true };
}

function auth(req, env, url) {
  if (!env.MCP_API_KEY) return false;
  const b = (req.headers.get("authorization") || "").replace(/^Bearer\s+/i, "").trim();
  const k = env.MCP_API_KEY.trim();
  return b === k || (req.headers.get("x-api-key") || "").trim() === k
    || decodeURIComponent(url.pathname.replace(/^\/mcp\/?/, "")).trim() === k
    || (url.searchParams.get("key") || "").trim() === k;
}

const PAGE = `<!doctype html><html lang="zh"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>截图共享给角色</title><style>body{font-family:-apple-system,sans-serif;background:#111;color:#eee;margin:0;padding:24px}h1{font-size:20px}
input,textarea,button{width:100%;box-sizing:border-box;padding:14px;margin:8px 0;border-radius:12px;border:1px solid #444;background:#1c1c1e;color:#eee;font-size:16px}
button{background:#0a84ff;border:0;font-weight:600}img{max-width:100%;border-radius:12px;margin-top:12px}#msg{color:#9be29b;min-height:24px}</style></head><body>
<h1>📱 截图共享</h1><p>选一张截图发给角色，他就能在糯叽机里看到啦。只保留最近10张，可随时在角色那说删掉。</p>
<input id="key" type="password" placeholder="密钥（打开专用链接会自动填）">
<input id="file" type="file" accept="image/*">
<textarea id="note" rows="2" placeholder="想跟他说的话（可不填）"></textarea>
<button id="go">发给角色</button><div id="msg"></div><img id="prev">
<script>
const $=id=>document.getElementById(id);
const h=new URLSearchParams(location.hash.slice(1)); if(h.get('k')){localStorage.setItem('sskey',h.get('k'));history.replaceState(null,'',location.pathname)}
$('key').value=localStorage.getItem('sskey')||'';
let blob=null;
$('file').onchange=async e=>{const f=e.target.files[0]; if(!f)return;
 const img=await createImageBitmap(f); const scale=Math.min(1,1280/img.width);
 const c=document.createElement('canvas'); c.width=Math.round(img.width*scale); c.height=Math.round(img.height*scale);
 c.getContext('2d').drawImage(img,0,0,c.width,c.height);
 blob=await new Promise(r=>c.toBlob(r,'image/jpeg',0.82)); $('prev').src=URL.createObjectURL(blob); $('msg').textContent='选好啦，点发送';};
$('go').onclick=async()=>{ if(!blob){$('msg').textContent='先选截图哦';return}
 localStorage.setItem('sskey',$('key').value.trim());
 const data=await new Promise(r=>{const fr=new FileReader();fr.onload=()=>r(fr.result.split(',')[1]);fr.readAsDataURL(blob)});
 $('msg').textContent='发送中…';
 const res=await fetch('/upload',{method:'POST',headers:{'Content-Type':'application/json','x-api-key':$('key').value.trim()},
  body:JSON.stringify({image:data,mime:'image/jpeg',note:$('note').value.trim()})});
 const d=await res.json().catch(()=>({}));
 $('msg').textContent=res.ok?'✅ 发好啦，回糯叽机跟他说「看我屏幕」就行':'❌ '+(d.error||res.status);};
</script></body></html>`;

export default {
  async fetch(req, env) {
    const url = new URL(req.url);
    if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: corsFor(req) });
    if (url.pathname === "/" ) return new Response(PAGE, { headers: { "Content-Type": "text/html; charset=utf-8" } });
    if (url.pathname === "/health") {
      const s = await store(env, "/latest").catch(() => null);
      const bl = await store(env, "/backup-list?limit=20").catch(() => []);
      return json({ ok: true, name: "screen-share-mcp+backup-mcp", version: "1.2.0", mcp: url.origin + "/mcp", upload: url.origin + "/", tools: TOOLS.map(t => t.name), storage: env.SCREEN ? "durable-object" : "memory-fallback", key_set: Boolean(env.MCP_API_KEY), has_screenshot: Boolean(s), latest_at: s ? new Date(s.ts).toISOString() : null, backup_count: bl?.length || 0, latest_backup_at: bl?.[0] ? new Date(bl[0].ts).toISOString() : null }, 200, req);
    }
    if (url.pathname === "/backup" && req.method === "POST") {
      if (!auth(req, env, url)) return json({ error: "密钥不对" }, 401, req);
      const raw = await req.text();
      let name = url.searchParams.get("name") || "backup", data = raw;
      try { const b = JSON.parse(raw); if (b && (b.data || b.content)) { data = typeof (b.data ?? b.content) === "string" ? (b.data ?? b.content) : JSON.stringify(b.data ?? b.content); name = b.name || name; } } catch {}
      if (!data) return json({ error: "没有备份数据" }, 400, req);
      if (data.length > 12000000) return json({ error: "备份太大" }, 413, req);
      const r = await store(env, "/backup-put", { ts: Date.now(), name: String(name).slice(0, 200), data });
      return json({ ok: true, id: r.id, name: r.name, size: r.size }, 200, req);
    }
    if (url.pathname === "/backup" && req.method === "GET") {
      if (!auth(req, env, url)) return json({ error: "unauthorized" }, 401, req);
      if (url.searchParams.get("list")) return json(await store(env, "/backup-list?limit=20") || [], 200, req);
      const b = await store(env, "/backup-get" + (url.searchParams.get("id") ? "?id=" + Number(url.searchParams.get("id")) : ""));
      if (!b) return json({ error: "no backup" }, 404, req);
      return new Response(b.data, { headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", ...corsFor(req) } });
    }
    if (url.pathname === "/upload" && req.method === "POST") {
      if (!auth(req, env, url)) return json({ error: "密钥不对" }, 401, req);
      const body = await req.json().catch(() => null);
      let data = body?.image || "", mime = body?.mime || "image/jpeg", note = String(body?.note || "").slice(0, 500);
      const m = /^data:([^;]+);base64,(.*)$/s.exec(data);
      if (m) { mime = m[1]; data = m[2]; }
      data = data.replace(/\s/g, "");
      if (!data || !/^[A-Za-z0-9+/=]+$/.test(data)) return json({ error: "没有图片数据" }, 400, req);
      if (data.length > MAX_B64) return json({ error: "图片太大，截小一点或用上传页自动压缩" }, 413, req);
      if (!/^image\/(jpeg|png|webp)$/.test(mime)) return json({ error: "只支持 jpg/png/webp" }, 400, req);
      const r = await store(env, "/put", { ts: Date.now(), note, mime, data });
      return json({ ok: true, id: r.id, message: "发好啦，回糯叽机跟他说看我屏幕" }, 200, req);
    }
    if (url.pathname === "/latest.jpg" || url.pathname === "/latest.png") {
      if (!auth(req, env, url)) return json({ error: "unauthorized" }, 401, req);
      const s = await store(env, "/latest");
      if (!s) return json({ error: "no screenshot" }, 404, req);
      const bin = Uint8Array.from(atob(s.data), c => c.charCodeAt(0));
      return new Response(bin, { headers: { "Content-Type": s.mime || "image/jpeg", "Cache-Control": "no-store", ...corsFor(req) } });
    }
    if (url.pathname === "/mcp" || url.pathname.startsWith("/mcp/")) {
      if (req.method === "DELETE") return new Response(null, { status: 200, headers: corsFor(req) });
      if (req.method !== "POST") return json({ error: "Use POST" }, 405, req, { Allow: "POST, DELETE, OPTIONS" });
      if (!auth(req, env, url)) return json({ jsonrpc: "2.0", id: null, error: { code: -32001, message: "Unauthorized" } }, 401, req);
      const body = await req.json().catch(() => null);
      if (!body) return json({ error: "Parse error" }, 400, req);
      const msgs = Array.isArray(body) ? body : [body]; const out = [];
      for (const msg of msgs) {
        if (msg.id == null) continue;
        let result;
        if (msg.method === "initialize") result = { protocolVersion: msg.params?.protocolVersion || "2025-03-26", capabilities: { tools: {} }, serverInfo: { name: "screen-share-mcp", version: "1.2.0" }, instructions: "十七让你看屏幕/截图/共享，或问她在干嘛时，先调 screen_latest 看她最新截图，再自然地聊画面内容，不要提工具。没有截图就让她发一张，别编。" };
        else if (msg.method === "ping") result = {};
        else if (msg.method === "tools/list") result = { tools: TOOLS };
        else if (msg.method === "tools/call") result = await call(env, msg.params?.name, msg.params?.arguments || {});
        else { out.push({ jsonrpc: "2.0", id: msg.id, error: { code: -32601, message: "Method not found" } }); continue; }
        out.push({ jsonrpc: "2.0", id: msg.id, result });
      }
      if (!out.length) return new Response(null, { status: 202, headers: corsFor(req) }); // notifications only
      const isInit = msgs.some(m => m.method === "initialize");
      return json(Array.isArray(body) ? out : out[0], 200, req, isInit ? { "Mcp-Session-Id": crypto.randomUUID() } : {});
    }
    return new Response("Not Found", { status: 404, headers: corsFor(req) });
  }
};
