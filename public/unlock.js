// Shared by the website and the game: remembers what this browser has bought,
// and checks it with the server. If the server can't be reached, skins stay unlocked.
const Paid = {
  get(k, d) { try { return JSON.parse(localStorage[k]) ?? d; } catch { return d; } },
  set(k, v) { try { localStorage[k] = JSON.stringify(v); } catch {} },
  device() { let d = this.get('sh_device', ''); if (!d) { d = [...crypto.getRandomValues(new Uint8Array(10))].map(b => 'abcdefghijklmnopqrstuvwxyz234567'[b % 32]).join(''); this.set('sh_device', d); } return d; },
  async call(url, body) {
    const r = await fetch(url, body && {method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify(body)});
    const j = await r.json().catch(() => null);
    if (!r.ok || !j) { const e = Error(j?.error || 'The shop is not answering. Please try again.'); e.status = r.status; throw e; }
    return j;
  },
  skins() { return [...new Set(this.get('sh_codes', []).flatMap(c => c.skins))]; },
  add(o) { this.set('sh_codes', [...this.get('sh_codes', []).filter(c => c.code !== o.code), {code: o.code, name: o.name, skins: o.skins}]); },
  drop(code) { this.set('sh_codes', this.get('sh_codes', []).filter(c => c.code !== code)); },
  remember(id) { this.set('sh_orders', [...new Set([...this.get('sh_orders', []), id])].slice(-10)); },
  forget(id) { this.set('sh_orders', this.get('sh_orders', []).filter(x => x !== id)); },
  async order(id) {
    const o = await this.call('/api/order?id=' + encodeURIComponent(id));
    if (o.state === 'paid') this.add(o);
    if (['paid', 'refunded', 'expired'].includes(o.state)) this.forget(id);
    return o;
  },
  async redeem(code) {
    const o = await this.call('/api/redeem', {code, device: this.device()});
    if (o.state === 'paid') this.add(o);
    return o;
  },
  // finishes purchases whose tab was closed early, and removes refunded ones
  async sync() {
    for (const id of this.get('sh_orders', [])) try { await this.order(id); } catch (e) { if (e.status === 404) this.forget(id); }
    if (Date.now() - this.get('sh_checked', 0) > 864e5) {
      let ok = true;
      for (const c of this.get('sh_codes', [])) try { if ((await this.redeem(c.code)).state === 'refunded') this.drop(c.code); } catch { ok = false; }
      if (ok) this.set('sh_checked', Date.now());
    }
    return this.skins();
  }
};
