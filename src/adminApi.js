'use strict';
// HTTP Server untuk healthcheck cloud (/, /health), panel web (/panel), dan Admin API (/status, /auth, /access).
// Endpoint admin & auth dilindungi Bearer token (ADMIN_API_ENABLED=true & ADMIN_API_TOKEN >= 24 karakter).
const http = require('http');
const crypto = require('crypto');
const QRCode = require('qrcode-terminal/vendor/QRCode');
const QRErrorCorrectLevel = require('qrcode-terminal/vendor/QRCode/QRErrorCorrectLevel');
const { normalizeNumber, sanitizeLabel, log } = require('./utils');

const sha = (s) => crypto.createHash('sha256').update(String(s)).digest();

function renderQrSvg(text) {
  if (!text) return null;
  const qr = new QRCode(-1, QRErrorCorrectLevel.L);
  qr.addData(text);
  qr.make();
  const count = qr.getModuleCount();
  const quiet = 2;
  const size = count + quiet * 2;
  let paths = '';
  for (let r = 0; r < count; r++) {
    for (let c = 0; c < count; c++) {
      if (qr.isDark(r, c)) paths += `M${c + quiet},${r + quiet}h1v1h-1z`;
    }
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${size} ${size}" width="240" height="240" shape-rendering="crispEdges"><rect width="${size}" height="${size}" fill="#fff"/><path d="${paths}" fill="#000"/></svg>`;
}

const PANEL_HTML = `<!doctype html>
<html lang="id">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>WA Bot Panel</title>
<style>
  :root{color-scheme:dark;font-family:system-ui,-apple-system,sans-serif}
  body{margin:0;padding:20px;background:#0f172a;color:#e2e8f0;max-width:760px;margin-inline:auto}
  .card{background:#1e293b;border:1px solid #334155;border-radius:12px;padding:16px;margin-bottom:16px}
  h1,h2{margin:0 0 12px;font-size:1.15rem}
  .row{display:flex;gap:8px;flex-wrap:wrap;align-items:center}
  input,button{padding:9px 12px;border-radius:8px;border:1px solid #475569;background:#0f172a;color:#f8fafc;font-size:14px}
  input{flex:1;min-width:160px}
  button{background:#2563eb;border-color:#2563eb;cursor:pointer;font-weight:600}
  button.sec{background:#334155;border-color:#475569}
  button.del{background:#dc2626;border-color:#dc2626;padding:5px 10px;font-size:12px}
  .badge{display:inline-block;padding:3px 10px;border-radius:999px;font-size:12px;font-weight:700}
  .ok{background:#166534;color:#bbf7d0}.warn{background:#854d0e;color:#fef08a}.err{background:#991b1b;color:#fecaca}
  table{width:100%;border-collapse:collapse;font-size:14px;margin-top:10px}
  th,td{text-align:left;padding:8px;border-bottom:1px solid #334155}
  .muted{color:#94a3b8;font-size:13px}
  #qrBox svg{border-radius:8px;margin-top:8px}
  .code{font-family:monospace;font-size:22px;letter-spacing:3px;font-weight:700;color:#38bdf8;margin:8px 0}
</style>
</head>
<body>
  <div class="card">
    <h1>WA Whitelist Bot — Remote Panel</h1>
    <div class="row">
      <input id="token" type="password" placeholder="Masukkan ADMIN_API_TOKEN">
      <button onclick="saveToken()">Hubungkan</button>
      <button class="sec" onclick="clearToken()">Keluar</button>
    </div>
    <p id="msg" class="muted"></p>
  </div>
  <div id="dash" style="display:none">
    <div class="card">
      <div class="row" style="justify-content:space-between">
        <h2 style="margin:0">Status &amp; Tautan WhatsApp</h2>
        <button class="sec" onclick="refreshAll()">Refresh</button>
      </div>
      <p id="statusLine" class="muted"></p>
      <div id="pairingBox"></div>
      <div id="qrBox"></div>
    </div>
    <div class="card">
      <h2>Kelola Whitelist</h2>
      <div class="row">
        <input id="num" placeholder="Nomor (628xxx / 08xxx)">
        <input id="lbl" placeholder="Label (opsional)">
        <button onclick="addNum()">Tambah</button>
      </div>
      <table><thead><tr><th>Nomor</th><th>Label</th><th>Oleh</th><th>Aksi</th></tr></thead><tbody id="rows"></tbody></table>
    </div>
  </div>
<script>
const $=id=>document.getElementById(id);
let timer=null;
function getToken(){return sessionStorage.getItem('wa_admin_token')||'';}
function saveToken(){
  const v=$('token').value.trim();
  if(!v)return;
  sessionStorage.setItem('wa_admin_token',v);
  $('token').value='';
  refreshAll();
}
function clearToken(){
  sessionStorage.removeItem('wa_admin_token');
  $('dash').style.display='none';
  $('msg').textContent='Token dihapus dari sesi browser.';
  if(timer){clearInterval(timer);timer=null;}
}
async function api(path,opts={}){
  const t=getToken();
  const res=await fetch(path,{...opts,headers:{'Authorization':'Bearer '+t,'Content-Type':'application/json',...(opts.headers||{})}});
  const data=await res.json().catch(()=>({}));
  if(!res.ok)throw new Error(data.error||('HTTP '+res.status));
  return data;
}
async function refreshAll(){
  if(!getToken())return;
  try{
    const [st,au,ac]=await Promise.all([api('/status'),api('/auth'),api('/access')]);
    $('dash').style.display='block';
    $('msg').textContent='Terautentikasi.';
    const cls=st.connection==='open'?'ok':st.connection==='connecting'?'warn':'err';
    $('statusLine').innerHTML='';
    const b=document.createElement('span');
    b.className='badge '+cls;
    b.textContent=st.connection;
    $('statusLine').append(b,' ',document.createTextNode(' Bot: '+st.bot+' | Uptime: '+st.uptimeSec+'s | Terdaftar: '+st.registeredAccess+(st.user?' | Akun: '+st.user:'')));
    $('pairingBox').innerHTML='';
    if(au.pairingCode){
      const p=document.createElement('div');p.className='code';p.textContent='PAIRING: '+au.pairingCode;
      $('pairingBox').append(p);
    }
    $('qrBox').innerHTML=au.qrSvg||'';
    const tb=$('rows');tb.innerHTML='';
    for(const r of (ac.data||[])){
      const tr=document.createElement('tr');
      const td1=document.createElement('td');td1.textContent=r.number;
      const td2=document.createElement('td');td2.textContent=r.label||'-';
      const td3=document.createElement('td');td3.textContent=r.added_by;
      const td4=document.createElement('td');
      const btn=document.createElement('button');btn.className='del';btn.textContent='Hapus';
      btn.onclick=()=>delNum(r.number);
      td4.append(btn);tr.append(td1,td2,td3,td4);tb.append(tr);
    }
    if(!timer)timer=setInterval(refreshAll,8000);
  }catch(e){
    $('msg').textContent='Gagal: '+e.message;
    if(e.message==='unauthorized'||e.message==='admin api disabled')$('dash').style.display='none';
  }
}
async function addNum(){
  try{
    await api('/access',{method:'POST',body:JSON.stringify({number:$('num').value,label:$('lbl').value})});
    $('num').value='';$('lbl').value='';
    refreshAll();
  }catch(e){$('msg').textContent='Error: '+e.message;}
}
async function delNum(n){
  try{await api('/access/'+encodeURIComponent(n),{method:'DELETE'});refreshAll();}
  catch(e){$('msg').textContent='Error: '+e.message;}
}
if(getToken())refreshAll();
</script>
</body>
</html>`;

function send(res, code, body, contentType = 'application/json') {
  const payload = contentType === 'application/json' ? JSON.stringify(body) : String(body);
  res.writeHead(code, {
    'Content-Type': `${contentType}; charset=utf-8`,
    'X-Content-Type-Options': 'nosniff',
    'Cache-Control': 'no-store',
  });
  res.end(payload);
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let data = '';
    req.on('data', (c) => {
      data += c;
      if (data.length > 2048) {
        const err = new Error('payload too large');
        err.statusCode = 413;
        reject(err);
        req.destroy();
      }
    });
    req.on('end', () => {
      try { resolve(data ? JSON.parse(data) : {}); }
      catch {
        const err = new Error('invalid json');
        err.statusCode = 400;
        reject(err);
      }
    });
    req.on('error', reject);
  });
}

function startAdminApi({ config, db, runtime }) {
  const serverEnabled = config.server && config.server.enabled;
  const apiReady = Boolean(config.api.enabled && config.api.token.length >= 24);

  if (config.api.enabled && !apiReady) {
    log.error('ADMIN_API_TOKEN minimal 24 karakter. Endpoint Admin API (/status, /auth, /access) DINONAKTIFKAN.');
  }
  if (!serverEnabled && !apiReady) return null;

  const host = (config.server && config.server.host) || config.api.host || '0.0.0.0';
  const port = (config.server && config.server.port !== undefined)
    ? config.server.port
    : (config.api.port !== undefined ? config.api.port : 3030);
  const tokenHash = apiReady ? sha(config.api.token) : null;

  const isAuthorized = (req) => {
    if (!tokenHash) return false;
    const auth = (req.headers.authorization || '').replace(/^Bearer\s+/i, '');
    return crypto.timingSafeEqual(sha(auth), tokenHash);
  };

  const getUptimeSec = () => Math.floor((Date.now() - ((runtime && runtime.startedAt) || Date.now())) / 1000);

  const server = http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url, 'http://localhost');
      const pathname = url.pathname;

      // Endpoint healthcheck publik untuk PaaS / Docker / Uptime monitor (tanpa data sensitif)
      if ((req.method === 'GET' || req.method === 'HEAD') && (pathname === '/' || pathname === '/health')) {
        const payload = {
          status: 'ok',
          bot: config.botName,
          connection: runtime ? runtime.connection : 'unknown',
          uptimeSec: getUptimeSec(),
          timestamp: new Date().toISOString(),
        };
        if (req.method === 'HEAD') {
          res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
          return res.end();
        }
        return send(res, 200, payload);
      }

      if (req.method === 'GET' && pathname === '/panel') {
        return send(res, 200, PANEL_HTML, 'text/html');
      }

      // Endpoint terproteksi (memerlukan ADMIN_API_ENABLED=true + Bearer token)
      const parts = pathname.split('/').filter(Boolean);
      const isProtectedRoute = ['status', 'auth', 'access'].includes(parts[0]);
      if (!isProtectedRoute) return send(res, 404, { error: 'not found' });
      if (!apiReady) return send(res, 503, { error: 'admin api disabled' });
      if (!isAuthorized(req)) return send(res, 401, { error: 'unauthorized' });

      if (req.method === 'GET' && parts[0] === 'status' && parts.length === 1) {
        return send(res, 200, {
          bot: config.botName,
          connection: runtime ? runtime.connection : 'unknown',
          since: runtime ? new Date(runtime.since).toISOString() : null,
          uptimeSec: getUptimeSec(),
          user: runtime ? runtime.user : null,
          registeredAccess: db.countAccess(),
          qrAvailable: Boolean(runtime && runtime.qr),
          pairingCodeAvailable: Boolean(runtime && runtime.pairingCode),
        });
      }

      if (req.method === 'GET' && parts[0] === 'auth' && parts.length === 1) {
        const qr = runtime ? runtime.qr : null;
        return send(res, 200, {
          connection: runtime ? runtime.connection : 'unknown',
          user: runtime ? runtime.user : null,
          pairingCode: runtime ? runtime.pairingCode : null,
          qr,
          qrSvg: qr ? renderQrSvg(qr) : null,
        });
      }

      if (parts[0] === 'access') {
        if (req.method === 'GET' && parts.length === 1) {
          return send(res, 200, { count: db.countAccess(), data: db.listAccess(10000, 0) });
        }
        if (req.method === 'POST' && parts.length === 1) {
          const body = await readBody(req);
          const n = normalizeNumber(body.number);
          if (!n) return send(res, 400, { error: 'nomor tidak valid' });
          if (config.owners.includes(n)) return send(res, 409, { error: 'nomor adalah owner' });
          const added = db.addAccess(n, sanitizeLabel(body.label), 'api');
          return send(res, added ? 201 : 200, { number: n, added });
        }
        if (req.method === 'DELETE' && parts.length === 2) {
          const n = normalizeNumber(parts[1]);
          if (!n) return send(res, 400, { error: 'nomor tidak valid' });
          if (config.owners.includes(n)) return send(res, 409, { error: 'owner tidak bisa dihapus' });
          return send(res, 200, { number: n, deleted: db.delAccess(n, 'api') });
        }
        return send(res, 405, { error: 'method not allowed' });
      }

      return send(res, 405, { error: 'method not allowed' });
    } catch (e) {
      return send(res, e.statusCode || 400, { error: e.message || 'bad request' });
    }
  });

  server.listen(port, host, () => {
    log.info(`HTTP server aktif di http://${host}:${port} (health: /health, panel: /panel${apiReady ? ', Admin API: AKTIF' : ', Admin API: nonaktif'})`);
  });
  return server;
}

module.exports = { startAdminApi };
