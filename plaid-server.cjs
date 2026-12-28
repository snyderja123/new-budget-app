// Private Plaid server for one person. No packages needed (Node 18+).
// Keys come from the host's environment settings. Never write them in this file.
const http = require('http');
const crypto = require('crypto');

const { PLAID_CLIENT_ID, PLAID_SECRET, APP_PASSWORD, PLAID_ENV = 'sandbox', PORT = 3000 } = process.env;
if (!PLAID_CLIENT_ID || !PLAID_SECRET) throw new Error('Set PLAID_CLIENT_ID and PLAID_SECRET');
if (!APP_PASSWORD || APP_PASSWORD.length < 16) throw new Error('Set APP_PASSWORD (16 characters or more)');
const BASE = process.env.PLAID_BASE || `https://${PLAID_ENV}.plaid.com`;
const KEY = crypto.scryptSync(APP_PASSWORD, 'budget-token-box', 32);

// Bank access tokens are locked (encrypted) and kept on your phone, so the server stores nothing.
function lock(text) {
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', KEY, iv);
  const body = Buffer.concat([c.update(text, 'utf8'), c.final()]);
  return Buffer.concat([iv, c.getAuthTag(), body]).toString('base64');
}
function unlock(box) {
  const b = Buffer.from(String(box), 'base64');
  const d = crypto.createDecipheriv('aes-256-gcm', KEY, b.subarray(0, 12), { authTagLength: 16 });
  d.setAuthTag(b.subarray(12, 28));
  return Buffer.concat([d.update(b.subarray(28)), d.final()]).toString('utf8');
}

async function plaid(path, body) {
  const r = await fetch(BASE + path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ client_id: PLAID_CLIENT_ID, secret: PLAID_SECRET, ...body }),
  });
  const j = await r.json();
  if (!r.ok) throw Object.assign(new Error(j.error_message || 'Plaid error'), { code: j.error_code });
  return j;
}

const routes = {
  async '/link'() {
    const j = await plaid('/link/token/create', {
      client_name: 'My Budget', language: 'en', country_codes: ['US'],
      user: { client_user_id: 'owner' }, products: ['transactions'], hosted_link: {},
    });
    return { link_token: j.link_token, url: j.hosted_link_url };
  },
  async '/finish'({ link_token }) {
    const j = await plaid('/link/token/get', { link_token });
    const found = [];
    for (const s of j.link_sessions || []) {
      for (const r of (s.results && s.results.item_add_results) || []) {
        found.push({ token: r.public_token, name: (r.institution && r.institution.name) || 'Bank' });
      }
    }
    const banks = [];
    for (const f of found) {
      const x = await plaid('/item/public_token/exchange', { public_token: f.token });
      banks.push({ name: f.name, box: lock(x.access_token) });
    }
    return { banks };
  },
  async '/sync'({ box }) {
    const access_token = unlock(box);
    let cursor, more = true, status, accounts = [];
    const all = new Map();
    for (let page = 0; more && page < 40; page++) {
      const j = await plaid('/transactions/sync', { access_token, cursor, count: 500 });
      for (const t of [...j.added, ...j.modified]) all.set(t.transaction_id, t);
      for (const t of j.removed) all.delete(t.transaction_id);
      cursor = j.next_cursor; more = j.has_more; status = j.transactions_update_status;
      if (j.accounts) accounts = j.accounts;
    }
    return {
      ready: status !== 'NOT_READY',
      accounts: accounts.map(a => ({ name: a.name, type: a.type, subtype: a.subtype, balance: a.balances.current })),
      transactions: [...all.values()].map(t => ({
        id: t.transaction_id, date: t.date, name: t.merchant_name || t.name, amount: t.amount,
        category: (t.personal_finance_category && t.personal_finance_category.primary) || '',
        pending: t.pending,
      })),
    };
  },
  async '/remove'({ box }) {
    await plaid('/item/remove', { access_token: unlock(box) });
    return { removed: true };
  },
};

const fails = new Map();
const same = (a, b) => crypto.timingSafeEqual(
  crypto.createHash('sha256').update(a).digest(), crypto.createHash('sha256').update(b).digest());

http.createServer((req, res) => {
  const send = (code, data) => {
    res.writeHead(code, {
      'Content-Type': 'application/json', 'Cache-Control': 'no-store',
      'Access-Control-Allow-Origin': 'capacitor://localhost',
      'Access-Control-Allow-Headers': 'authorization, content-type',
    });
    res.end(JSON.stringify(data));
  };
  if (req.method === 'OPTIONS') return send(204, {});
  if (req.method === 'GET' && req.url === '/') return send(200, { ok: true, env: PLAID_ENV });
  const route = Object.hasOwn(routes, req.url) && routes[req.url];
  if (req.method !== 'POST' || !route) return send(404, { error: 'Not found' });

  const ip = String(req.headers['x-forwarded-for'] || req.socket.remoteAddress).split(',').pop().trim();
  let f = fails.get(ip);
  if (f && Date.now() - f.since > 15 * 60e3) { fails.delete(ip); f = null; }
  if (f && f.count >= 10) return send(429, { error: 'Too many tries. Wait 15 minutes.' });
  if (!same(req.headers.authorization || '', 'Bearer ' + APP_PASSWORD)) {
    fails.set(ip, { since: f ? f.since : Date.now(), count: f ? f.count + 1 : 1 });
    return send(401, { error: 'Wrong password' });
  }

  let raw = '';
  req.on('data', d => { raw += d; if (raw.length > 10000) req.destroy(); });
  req.on('end', async () => {
    try { send(200, await route(JSON.parse(raw || '{}'))); }
    catch (e) { console.error(e.code || e.message); send(400, { error: e.code || 'Request failed' }); }
  });
}).listen(PORT, () => console.log('Running on ' + PORT + ' (' + PLAID_ENV + ')'));
