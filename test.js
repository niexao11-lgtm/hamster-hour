// Runs the real server against a pretend Stripe. No money, no internet. Run with: npm test
const http = require('http'), {spawn} = require('child_process'), assert = require('assert');
const sessions = {}, posted = [];
const fake = http.createServer((q, r) => {
  let b = ''; q.on('data', c => b += c); q.on('end', () => {
    const u = new URL(q.url, 'http://x'), f = Object.fromEntries(new URLSearchParams(b)), out = (d, s = 200) => { r.writeHead(s); r.end(JSON.stringify(d)); };
    if (u.pathname.startsWith('/pay/')) { const s = sessions[u.pathname.slice(5)]; s.status = 'complete'; s.payment_intent.status = 'succeeded'; r.writeHead(303, {Location: s.back}); return r.end(); }
    if (!q.headers['stripe-version']) return out({error: {message: 'no version'}}, 400);
    if (q.headers.authorization !== 'Bearer sk_test_pretend') return out({error: {message: 'bad key'}}, 401);
    if (u.pathname === '/v1/checkout/sessions') {
      posted.push(f); const id = 'cs_test_' + String(posted.length).padStart(12, '0');
      const g = k => f['payment_intent_data[metadata][' + k + ']'];
      sessions[id] = {id, status: 'open', back: f.success_url.replace('{CHECKOUT_SESSION_ID}', id), payment_intent: {id: 'pi_' + posted.length, status: 'requires_payment_method', metadata: {code: g('code'), pack: g('pack'), skins: g('skins')}, latest_charge: {refunded: false, disputed: false}}};
      return out({id, url: 'http://localhost:4010/pay/' + id});
    }
    if (u.pathname.startsWith('/v1/checkout/sessions/')) { const s = sessions[u.pathname.split('/').pop()]; return s ? out(s) : out({error: {}}, 404); }
    const all = Object.values(sessions).map(s => s.payment_intent);
    if (u.pathname === '/v1/payment_intents/search') { const c = /'code'\]:'([^']+)'/.exec(u.searchParams.get('query'))[1]; return out({data: all.filter(p => p.metadata.code === c && p.status === 'succeeded')}); }
    const pi = all.find(p => u.pathname === '/v1/payment_intents/' + p.id); if (pi) { for (const k in f) pi.metadata[k.slice(9, -1)] = f[k]; return out(pi); }
    out({error: {}}, 404);
  });
});
const B = 'http://localhost:4011';
const get = async p => { const r = await fetch(B + p); return [r.status, await r.json()]; };
const post = async (p, d, h) => { const r = await fetch(B + p, {method: 'POST', headers: {'Content-Type': 'application/json', ...h}, body: JSON.stringify(d)}); return [r.status, await r.json()]; };
module.exports = {fake, sessions};
if (require.main === module) fake.listen(4010, async () => {
  const p = spawn(process.execPath, [__dirname + '/server.js'], {env: {...process.env, PORT: 4011, SITE_URL: B, STRIPE_API: 'http://localhost:4010', STRIPE_SECRET_KEY: 'sk_test_pretend', STRIPE_WEBHOOK_SECRET: 'whsec_pretend', SUPPORT_EMAIL: 'help@hamsterhour.example'}, stdio: ['ignore', 'pipe', 'inherit']});
  await new Promise(r => p.stdout.once('data', r));
  let code = 0;
  try {
    let [s, j] = await get('/api/shop'); assert(s === 200 && j.open && j.test && j.packs.length === 4);
    [s, j] = await post('/api/checkout', {pack: 'dark', cents: 1}); assert.equal(s, 200); const id = j.id;
    assert.equal(posted[0]['line_items[0][price_data][unit_amount]'], '299', 'price must come from the server');
    assert(posted[0]['managed_payments[enabled]'] === 'true' && posted[0]['line_items[0][price_data][product_data][tax_code]'] && !Object.keys(posted[0]).some(k => k.startsWith('excluded_')), 'Managed Payments rules');
    [s] = await post('/api/checkout', {pack: 'nope'}); assert.equal(s, 400);
    [s, j] = await get('/api/order?id=' + id); assert(j.state === 'open' && !j.code, 'nothing before paying');
    const secret = sessions[id].payment_intent.metadata.code, d = n => 'device' + String(n).padStart(4, 'a').replace(/\d/g, x => 'abcdefghij'[x]);
    [s] = await post('/api/redeem', {code: secret, device: 'abcdefgh'}); assert.equal(s, 404, 'unpaid code must not work');
    await fetch('http://localhost:4010/pay/' + id, {redirect: 'manual'});
    [s, j] = await get('/api/order?id=' + id); assert(j.state === 'paid' && j.code === secret); assert.deepEqual(j.skins, ['bones', 'count', 'kitten']);
    for (let i = 0; i < 10; i++) { [s] = await post('/api/redeem', {code: secret.toLowerCase().replace(/-/g, ' '), device: d(i)}); assert.equal(s, 200); }
    [s] = await post('/api/redeem', {code: secret, device: d(0)}); assert.equal(s, 200, 'same device again');
    [s] = await post('/api/redeem', {code: secret, device: 'zzzzzzzzzz'}); assert.equal(s, 403, 'eleventh device');
    [s] = await post('/api/redeem', {code: "' OR status:'x", device: 'abcdefgh'}); assert.equal(s, 400);
    // webhook
    const crypto = require('crypto'), pay = sessions[id].payment_intent;
    const hook = async (type, object, {secret: k = 'whsec_pretend', age = 0} = {}) => {
      const raw = JSON.stringify({type, data: {object}}), at = Math.floor(Date.now() / 1000) - age;
      return (await fetch(B + '/api/stripe-webhook', {method: 'POST', headers: {'Content-Type': 'application/json', 'Stripe-Signature': `t=${at},v1=${crypto.createHmac('sha256', k).update(at + '.' + raw).digest('hex')}`}, body: raw})).status;
    };
    const done = {payment_intent: pay.id, payment_status: 'paid'};
    assert.equal(await hook('checkout.session.completed', done, {secret: 'wrong'}), 400, 'forged'); assert.equal(await hook('checkout.session.completed', done, {age: 900}), 400, 'stale');
    assert.equal(await hook('checkout.session.completed', {...done, payment_status: 'unpaid'}), 200); assert(!pay.metadata.order, 'unpaid is not confirmed');
    assert.equal(await hook('checkout.session.completed', done), 200); assert.equal(await hook('checkout.session.completed', done), 200); assert.equal(pay.metadata.order, 'confirmed');
    pay.latest_charge.disputed = true; [s, j] = await post('/api/redeem', {code: secret, device: d(0)}); assert.equal(j.state, 'refunded', 'locked while disputed');
    await hook('charge.dispute.closed', {payment_intent: pay.id, status: 'won'}); [s, j] = await post('/api/redeem', {code: secret, device: d(0)}); assert.equal(j.state, 'paid', 'dispute won');
    sessions[id].payment_intent.latest_charge.refunded = true;
    [s, j] = await post('/api/redeem', {code: secret, device: d(0)}); assert(j.state === 'refunded' && !j.skins);
    for (const x of ['/..%2fserver.js', '/%2e%2e/packs.json', '/server.js', '/../package.json']) assert.equal((await fetch(B + x)).status, 404, x);
    assert.equal((await fetch(B + '/')).status, 200); assert.equal((await fetch(B + '/play.html')).status, 200);
    let last; for (let i = 0; i < 45; i++) [last] = await get('/api/order?id=cs_test_nothing_here'); assert.equal(last, 429, 'rate limit');
    console.log('All shop tests passed.');
  } catch (e) { console.error(e); code = 1; }
  p.kill(); process.exit(code);
});
