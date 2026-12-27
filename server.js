// Hamster Hour: serves the website and the game, and sells skin packs through Stripe Checkout.
// No database: Stripe keeps every order, and this server asks Stripe who has paid.
// Settings come from environment variables, never from this file:
//   STRIPE_SECRET_KEY      a limited key (rk_test_... while testing, rk_live_... for real sales). It needs only:
//                          Checkout Sessions write, PaymentIntents write, Charges read
//   STRIPE_WEBHOOK_SECRET  the signing secret (whsec_...) of the webhook pointing at /api/stripe-webhook
//   SITE_URL           where the site lives, such as https://hamsterhour.example (Render fills this in by itself)
//   SUPPORT_EMAIL      shown to buyers
const http = require('http'), fs = require('fs'), path = require('path'), crypto = require('crypto');

const PORT = +process.env.PORT || 3000;
const KEY = process.env.STRIPE_SECRET_KEY || '';
const HOOK = process.env.STRIPE_WEBHOOK_SECRET || '';
const API_VERSION = '2026-12-16.endive';
const SITE = (process.env.SITE_URL || process.env.RENDER_EXTERNAL_URL || 'http://localhost:' + PORT).replace(/\/+$/, '');
const SUPPORT = process.env.SUPPORT_EMAIL || '';
const STRIPE = process.env.STRIPE_API || 'https://api.stripe.com';
const MAX_DEVICES = 10;
const PUBLIC = path.join(__dirname, 'public');
const {currency, packs} = JSON.parse(fs.readFileSync(path.join(__dirname, 'packs.json'), 'utf8'));
const TYPES = {'.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.jpg': 'image/jpeg', '.png': 'image/png', '.txt': 'text/plain; charset=utf-8'};

class Problem extends Error { constructor(status, message) { super(message); this.status = status; } }

async function stripe(method, route, params) {
  const body = new URLSearchParams(params || {}).toString();
  const res = await fetch(STRIPE + '/v1' + route + (method === 'GET' && body ? '?' + body : ''), {
    method,
    headers: {Authorization: 'Bearer ' + KEY, 'Content-Type': 'application/x-www-form-urlencoded', 'Stripe-Version': API_VERSION},
    body: method === 'POST' ? body : undefined,
    signal: AbortSignal.timeout(15000)
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    if (res.status === 404) throw new Problem(404, 'We could not find that order.');
    console.error('Stripe error', res.status, data.error && data.error.message);
    throw new Problem(502, 'The payment service is not answering. Please try again in a minute.');
  }
  return data;
}

// 16 letters and digits with no look-alikes (no 0, O, 1, I): 80 random bits
const ABC = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';
const newCode = () => [...crypto.randomBytes(16)].map(b => ABC[b % 32]).join('').replace(/(.{4})(?=.)/g, '$1-');
const cleanCode = s => {
  const c = String(s || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
  if (c.length !== 16 || [...c].some(x => !ABC.includes(x))) throw new Problem(400, 'That does not look like an unlock code. It has 16 letters and numbers.');
  return c.replace(/(.{4})(?=.)/g, '$1-');
};

// What a payment entitles its buyer to. Refunded or disputed payments unlock nothing.
function describe(pi) {
  const m = pi && pi.metadata || {}, pack = packs.find(p => p.id === m.pack), ch = pi && pi.latest_charge;
  if (!m.code || !m.skins) throw new Problem(404, 'We could not find that order.');
  if (pi.status !== 'succeeded') return {state: 'pending'};
  if (ch && (ch.refunded || (ch.disputed && m.dispute !== 'won'))) return {state: 'refunded'};
  return {state: 'paid', code: m.code, name: pack ? pack.name : 'Skin pack', skins: m.skins.split(',')};
}

const api = {
  'GET /api/shop': async () => ({
    open: !!KEY, test: /^(sk|rk)_test_/.test(KEY), support: SUPPORT,
    packs: packs.map(p => ({...p, price: new Intl.NumberFormat('en-US', {style: 'currency', currency}).format(p.cents / 100)}))
  }),
  'POST /api/checkout': async ({body}) => {
    if (!KEY) throw new Problem(503, 'The shop is not open yet.');
    const p = packs.find(k => k.id === body.pack);
    if (!p) throw new Problem(400, 'That pack is not for sale.');
    const code = newCode(), o = {
      mode: 'payment',
      integration_identifier: 'hosted_web_0001',
      origin_context: 'web',
      'branding_settings[display_name]': 'Hamster Hour',
      // Stripe is the seller of record: it works out sales tax, handles fraud and disputes, and emails receipts
      'managed_payments[enabled]': true,
      'line_items[0][price_data][product_data][tax_code]': 'txcd_10201000',
      success_url: SITE + '/?order={CHECKOUT_SESSION_ID}#shop',
      cancel_url: SITE + '/#shop',
      'line_items[0][quantity]': 1,
      'line_items[0][price_data][currency]': currency,
      'line_items[0][price_data][unit_amount]': p.cents,       // the price always comes from packs.json, never the browser
      'line_items[0][price_data][product_data][name]': 'Hamster Hour: ' + p.name,
      'line_items[0][price_data][product_data][description]': p.text,
      'payment_intent_data[description]': `Hamster Hour: ${p.name}. Unlock code ${code}`,
      'payment_intent_data[metadata][code]': code,
      'payment_intent_data[metadata][pack]': p.id,
      'payment_intent_data[metadata][skins]': p.skins.join(',')
    };
    const s = await stripe('POST', '/checkout/sessions', o);
    return {id: s.id, url: s.url};
  },
  // Used by the buyer's own browser straight after paying
  'GET /api/order': async ({url}) => {
    const id = url.searchParams.get('id') || '';
    if (!KEY || !/^cs_[A-Za-z0-9_]{10,200}$/.test(id)) throw new Problem(404, 'We could not find that order.');
    const s = await stripe('GET', '/checkout/sessions/' + id, {'expand[]': 'payment_intent.latest_charge'});
    if (s.status === 'expired') return {state: 'expired'};
    if (s.status !== 'complete') return {state: 'open'};
    return describe(s.payment_intent);
  },
  // Used to unlock on another device, and to re-check now and then
  'POST /api/redeem': async ({body}) => {
    if (!KEY) throw new Problem(503, 'The shop is not open yet.');
    const code = cleanCode(body.code), device = String(body.device || '').replace(/[^a-z0-9]/g, '').slice(0, 10);
    if (device.length < 8) throw new Problem(400, 'Please reload the page and try again.');
    const r = await stripe('GET', '/payment_intents/search', {query: `metadata['code']:'${code}' AND status:'succeeded'`, 'expand[]': 'data.latest_charge'});
    const pi = (r.data || [])[0];
    if (!pi) throw new Problem(404, 'We do not know that code. If you bought it in the last few minutes, wait a moment and try again.');
    const d = describe(pi);
    if (d.state === 'paid') {
      const seen = (pi.metadata.devices || '').split(',').filter(Boolean);
      if (!seen.includes(device)) {
        if (seen.length >= MAX_DEVICES) throw new Problem(403, 'This code has been used on too many devices.' + (SUPPORT ? ' Write to ' + SUPPORT + ' for help.' : ''));
        await stripe('POST', '/payment_intents/' + pi.id, {'metadata[devices]': [...seen, device].join(',')});
      }
    }
    return d;
  }
};

// Stripe calls this when something happens to a payment, even if the buyer closed the tab.
// Only messages signed with STRIPE_WEBHOOK_SECRET in the last five minutes are believed.
function verified(raw, header) {
  const parts = String(header || '').split(',').map(x => x.split('=')), t = (parts.find(p => p[0] === 't') || [])[1];
  if (!t || !(Math.abs(Date.now() / 1000 - t) < 300)) return false;
  const want = crypto.createHmac('sha256', HOOK).update(t + '.').update(raw).digest();
  return parts.some(([k, v]) => { if (k !== 'v1') return false; const got = Buffer.from(v || '', 'hex'); return got.length === want.length && crypto.timingSafeEqual(got, want); });
}
const idOf = x => x && typeof x === 'object' ? x.id : x;
async function webhook(raw, header) {
  if (!HOOK || !KEY) throw new Problem(503, 'Webhook not set up.');
  if (!verified(raw, header)) throw new Problem(400, 'Bad signature.');
  const e = JSON.parse(raw), o = e.data.object, pi = idOf(o.payment_intent);
  // Marks one of our own orders. Safe to repeat, since Stripe can send an event twice.
  const mark = async (k, v) => {
    if (!pi) return;
    const p = await stripe('GET', '/payment_intents/' + pi);
    if (p.metadata && p.metadata.code && p.metadata[k] !== v) await stripe('POST', '/payment_intents/' + pi, {[`metadata[${k}]`]: v});
  };
  if (e.type === 'checkout.session.completed' || e.type === 'checkout.session.async_payment_succeeded') {
    if (o.payment_status !== 'unpaid') { await mark('order', 'confirmed'); console.log('Order confirmed', pi); }
  } else if (e.type === 'checkout.session.async_payment_failed') console.log('Payment failed', pi);
  else if (e.type === 'charge.dispute.created') console.log('Dispute opened, skins locked', pi);
  else if (e.type === 'charge.dispute.closed') await mark('dispute', o.status === 'won' ? 'won' : 'lost');
  return {received: true};
}

// A simple limit on how often one visitor can use the shop
const hits = new Map();
setInterval(() => hits.clear(), 60000).unref();
const limited = req => {
  const ip = String(req.headers['x-forwarded-for'] || '').split(',').pop().trim() || req.socket.remoteAddress, n = (hits.get(ip) || 0) + 1;
  hits.set(ip, n);
  return n > 40;
};

const readRaw = (req, max) => new Promise((ok, no) => {
  const a = []; let n = 0;
  req.on('data', c => { a.push(c); n += c.length; if (n > max) { no(new Problem(413, 'Too much data.')); req.destroy(); } });
  req.on('end', () => ok(Buffer.concat(a)));
  req.on('error', no);
});
const readBody = async req => { try { const j = JSON.parse(await readRaw(req, 4000) || '{}'); return j && typeof j === 'object' ? j : {}; } catch (e) { throw e instanceof Problem ? e : new Problem(400, 'Bad request.'); } };

// The pages may only load what they really use
const CSP = "default-src 'self'; script-src 'self' 'unsafe-inline' https://cdnjs.cloudflare.com; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src https://fonts.gstatic.com; img-src 'self' data: blob:; connect-src 'self'; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'";

const server = http.createServer(async (req, res) => {
  const send = (status, data) => { res.writeHead(status, {'Content-Type': 'application/json', 'Cache-Control': 'no-store'}); res.end(JSON.stringify(data)); };
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('Content-Security-Policy', CSP);
  try {
    const url = new URL(req.url, 'http://x');
    if (req.method === 'POST' && url.pathname === '/api/stripe-webhook') return send(200, await webhook(await readRaw(req, 1e6), req.headers['stripe-signature']));
    if (url.pathname.startsWith('/api/')) {
      const run = api[req.method + ' ' + url.pathname];
      if (!run) throw new Problem(404, 'Not found.');
      if (url.pathname !== '/api/shop' && limited(req)) throw new Problem(429, 'Too many tries. Wait a minute.');
      if (req.method === 'POST' && !/^application\/json/.test(req.headers['content-type'] || '')) throw new Problem(415, 'Bad request.');
      return send(200, await run({url, body: req.method === 'POST' ? await readBody(req) : {}}));
    }
    if (req.method !== 'GET' && req.method !== 'HEAD') throw new Problem(405, 'Not allowed.');
    const file = path.join(PUBLIC, path.normalize(decodeURIComponent(url.pathname)).replace(/^([/\\])+/, '') || 'index.html');
    if (!file.startsWith(PUBLIC + path.sep) || !TYPES[path.extname(file)]) throw new Problem(404, 'Not found.');
    fs.readFile(file, (e, data) => {
      if (e) return send(404, {error: 'Not found.'});
      res.writeHead(200, {'Content-Type': TYPES[path.extname(file)], 'Cache-Control': /\.(jpg|png)$/.test(file) ? 'public, max-age=86400' : 'no-cache'});
      res.end(req.method === 'HEAD' ? undefined : data);
    });
  } catch (e) {
    if (!(e instanceof Problem) && !(e instanceof URIError)) console.error(e);
    if (!res.headersSent) send(e.status || (e instanceof URIError ? 400 : 502), {error: e.status ? e.message : 'Something went wrong. Please try again.'});
  }
});
server.listen(PORT, () => console.log(`Hamster Hour is running at ${SITE}. Shop ${KEY ? 'open' + (/_test_/.test(KEY) ? ' in test mode' : '') : 'closed: no STRIPE_SECRET_KEY'}.${KEY && !HOOK ? ' Set STRIPE_WEBHOOK_SECRET before selling for real.' : ''}`));
if (/^sk_/.test(KEY)) console.warn('This is a full-access Stripe key. A limited key (rk_...) is safer.');
