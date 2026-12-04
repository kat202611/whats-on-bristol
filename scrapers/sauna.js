// What's on Bristol: sauna availability scraper (runs in GitHub Actions).
// Usage: node scrapers/sauna.js <current sauna.json> <output sauna.json>
// Prints one JSON line: {updated, checked_until, counts, failed, errors}.
const {chromium} = require('playwright');
const fs = require('fs');
const [,, OLD, OUT] = process.argv;
const old = JSON.parse(fs.readFileSync(OLD, 'utf8'));

// ---- time helpers (London) ----
const fmt = (d, o) => new Intl.DateTimeFormat('en-GB', {timeZone: 'Europe/London', ...o}).format(d);
const now = new Date();
const londonYMD = d => fmt(d, {year: 'numeric', month: '2-digit', day: '2-digit'}).split('/').reverse().join('-');
const londonHM = d => fmt(d, {hour: '2-digit', minute: '2-digit', hourCycle: 'h23'});
const TODAY = londonYMD(now), NOWHM = londonHM(now);
const DAYS = [...Array(15)].map((_, i) => londonYMD(new Date(now.getTime() + i * 864e5 + 3600e3 * 0)));
const END = DAYS[14];
const add = (t, m) => { const [h, mi] = t.split(':').map(Number); const x = h * 60 + mi + m; return `${String(Math.floor(x / 60)).padStart(2, '0')}:${String(x % 60).padStart(2, '0')}`; };
const MON = {January: 1, February: 2, March: 3, April: 4, May: 5, June: 6, July: 7, August: 8, September: 9, October: 10, November: 11, December: 12};
const yearFor = m => { const ty = +TODAY.slice(0, 4), tm = +TODAY.slice(5, 7); return m < tm ? ty + 1 : ty; };
const isoDay = (monthName, day) => { const m = MON[monthName]; return `${yearFor(m)}-${String(m).padStart(2, '0')}-${String(day).padStart(2, '0')}`; };
const EXCL = /women|\bmen'?s\b|men-only|men only|trans|private|group/i;

function mk(v, date, start, end, spots, label = '', price = null, url = null) {
  if (date < TODAY || date > END) return null;
  if (date === TODAY && start <= NOWHM) return null;
  if (spots !== null && spots <= 0) return null;
  return {v, date, start, end, spots, label, price, url};
}
const sleep = ms => new Promise(r => setTimeout(r, ms));

// ---- venues ----
async function yard(page) {
  await page.goto('https://bristolsaunayard.as.me/schedule/7ba67da3', {timeout: 60000});
  const res = await page.evaluate(async days => {
    const out = {};
    await Promise.all(days.map(async ds => {
      const r = await fetch('/api/scheduling/v1/availability/times?owner=7ba67da3&appointmentTypeId=85810643&calendarId=12756074&timezone=Europe%2FLondon&startDate=' + ds);
      if (!r.ok) throw new Error('yard HTTP ' + r.status);
      const j = await r.json();
      for (const [d, a] of Object.entries(j)) if (Array.isArray(a)) for (const s of a) out[d + ' ' + s.time.slice(11, 16)] = s.slotsAvailable;
    }));
    return out;
  }, DAYS);
  return Object.entries(res).map(([k, n]) => { const [d, t] = k.split(' '); return mk('yard', d, t, add(t, 75), n); });
}

async function bcs(page) {
  await page.goto('https://goteamup.com/p/9212418-bristol-community-sauna/c/schedule', {timeout: 60000});
  const evs = await page.evaluate(async ([a, b]) => {
    const h = {'Accept': 'application/json', 'Teamup-Provider-ID': '9212418', 'Teamup-Request-Mode': 'customer'};
    let url = `/api/v2/events?fields=id,name,max_occupancy,attending_count,starts_at,ends_at,is_full&page_size=100&sort=start&status=active&starts_at_gte=${a}&starts_at_lte=${b}`;
    const out = []; let n = 0;
    while (url && n++ < 20) { const r = await fetch(url, {headers: h}); if (!r.ok) throw new Error('bcs HTTP ' + r.status); const j = await r.json(); out.push(...(j.results || [])); url = j.next || null; }
    return out;
  }, [new Date(now.getTime() - 864e5).toISOString(), new Date(now.getTime() + 16 * 864e5).toISOString()]);
  return evs.map(e => {
    if (e.is_full || EXCL.test(e.name)) return null;
    const s = new Date(e.starts_at), en = new Date(e.ends_at);
    const m = (e.name.match(/\((.*?)\)/) || [])[1] || '';
    const base = e.name.replace(/\s*\(.*?\)/, '').replace(/Sauna (and|&) Cold Plunge/, '').trim();
    let lab = [base, m].filter(Boolean).join(' · ');
    lab = lab ? lab[0].toUpperCase() + lab.slice(1).toLowerCase() : '';
    return mk('bcs', londonYMD(s), londonHM(s), londonHM(en), e.max_occupancy - e.attending_count, lab);
  });
}

async function ardagh(page) {
  await page.goto('https://goteamup.com/p/9963921-ardagh-community-sauna/c/schedule', {timeout: 60000});
  const evs = await page.evaluate(async ([a, b]) => {
    const h = {'Accept': 'application/json', 'Teamup-Provider-ID': '9963921', 'Teamup-Request-Mode': 'customer'};
    let url = `/api/v2/events?fields=id,name,max_occupancy,attending_count,starts_at,ends_at,is_full&page_size=100&sort=start&status=active&starts_at_gte=${a}&starts_at_lte=${b}`;
    const out = []; let n = 0;
    while (url && n++ < 20) { const r = await fetch(url, {headers: h}); if (!r.ok) throw new Error('ardagh HTTP ' + r.status); const j = await r.json(); out.push(...(j.results || [])); url = j.next || null; }
    return out;
  }, [new Date(now.getTime() - 864e5).toISOString(), new Date(now.getTime() + 16 * 864e5).toISOString()]);
  return evs.map(e => {
    if (e.is_full || EXCL.test(e.name)) return null;
    // names look like "Friday Social Sauna Session £12.00" or "QUIET Sunday Social Sauna Session £12.00"
    const price = (e.name.match(/£(\d+(?:\.\d\d)?)/) || [])[1];
    const base = e.name.replace(/\s*£[\d.]+\s*$/, '').trim();
    let label;
    const m = base.match(/^(QUIET\s+)?\w+day\s+Social Sauna Session$/i);
    if (m) label = m[1] ? 'Quiet' : '';
    else label = base;
    const pr = price ? '£' + String(+price).replace(/\.0+$/, '') : null;
    const s = new Date(e.starts_at), en = new Date(e.ends_at);
    return mk('ardagh', londonYMD(s), londonHM(s), londonHM(en), e.max_occupancy - e.attending_count, label, pr && pr !== '£12' ? pr : null);
  });
}

async function suvi(page) {
  await page.goto('https://bookasession.org/suvi-sauna', {timeout: 60000});
  const ss = await page.evaluate(async () => { const r = await fetch('https://bookasession.org/suvi-sauna/sessions.json'); if (!r.ok) throw new Error('suvi HTTP ' + r.status); return (await r.json()).sessions; });
  return ss.filter(s => s.location && /Bristol/.test(s.location.name) && ['available', 'few_left'].includes(s.availability)).map(s => {
    const st = new Date(s.start), en = new Date(s.end);
    const plain = /^Sauna & Plunge/.test(s.name);
    const few = s.availability === 'few_left';
    let label = plain ? '' : s.name.replace(/ - Bristol$/, '');
    if (few) label = label ? label + ' · few left' : 'few left';
    return mk('suvi', londonYMD(st), londonHM(st), londonHM(en), null, label, plain ? null : '£25', plain ? null : s.booking_url.split('?')[0]);
  });
}

async function orchard(page) {
  await page.goto('https://app.acuityscheduling.com/schedule.php?owner=30293334&calendarID=9411917', {timeout: 60000});
  await page.waitForFunction(() => /spots? left|More times/i.test(document.body.innerText), null, {timeout: 40000});
  const pages = [];
  for (let i = 0; i < 30; i++) {
    const t = await page.evaluate(() => document.querySelector('main').innerText);
    pages.push(t);
    const ds = t.match(/\w+day, \w+ \d+\w*, \d{4}/g) || [];
    const last = ds[ds.length - 1] || '';
    const lm = last.match(/\w+day, (\w+) (\d+)\w*, (\d{4})/);
    if (lm && `${lm[3]}-${String(MON[lm[1]]).padStart(2, '0')}-${lm[2].padStart(2, '0')}` > END) break;
    const clicked = await page.evaluate(() => { const bs = [...document.querySelectorAll('button[aria-label="More times"]')]; const b = bs[bs.length - 1]; if (!b) return false; b.click(); return true; });
    if (!clicked) break;
    let changed = false;
    for (let k = 0; k < 40; k++) { await sleep(300); if ((await page.evaluate(() => document.querySelector('main').innerText)) !== t) { changed = true; break; } }
    if (!changed) break;
    await sleep(500);
  }
  const seen = new Map();
  for (const p of pages) {
    const L = p.split('\n').map(s => s.trim()).filter(Boolean);
    let date = null;
    for (let i = 0; i < L.length; i++) {
      const dm = L[i].match(/^\w+day, (\w+) (\d+)\w*, (\d{4})$/);
      if (dm) { date = `${dm[3]}-${String(MON[dm[1]]).padStart(2, '0')}-${dm[2].padStart(2, '0')}`; continue; }
      if (/^\d\d:\d\d$/.test(L[i]) && date) {
        const name = L[i + 1] || '', pl = L[i + 2] || '';
        let sp = null;
        for (let k = i + 2; k < i + 40 && k < L.length; k++) { const m = L[k].match(/^(\d+) spots? left/i); if (m) { sp = +m[1]; break; } if (/^\d\d:\d\d$/.test(L[k])) break; }
        const hm = pl.match(/(\d+) hours?/), mm = pl.match(/(\d+) minutes?/);
        const dur = (hm ? +hm[1] * 60 : 0) + (mm ? +mm[1] : 0) || 60;
        const price = (pl.match(/£(\d+(?:\.\d\d)?)/) || [])[1];
        seen.set(date + L[i] + name, {date, t: L[i], name, sp, dur, price});
      }
    }
  }
  const out = [];
  for (const s of seen.values()) {
    if (/^Group/i.test(s.name) || EXCL.test(s.name) || s.sp === null) continue;
    let lab;
    const m = s.name.match(/^(.*?) \((\d+) min\w*, (\w+) Sauna\)$/);
    if (m) lab = m[1] === 'Communal session' ? `${m[3]} sauna` : `${m[1]} · ${m[3]}`;
    else { const so = s.name.match(/^Social Sauna \((\w+), (.*)\)$/); lab = so ? `Social Sauna · ${so[1]}, ${so[2]}` : s.name; }
    if (m && s.dur !== 60) lab += ` · ${s.dur} min`;
    const pr = s.price ? '£' + String(+s.price).replace(/\.0+$/, '') : null;
    out.push(mk('orchard', s.date, s.t, add(s.t, s.dur), s.sp, lab, pr && pr !== '£15' ? pr : null));
  }
  return out;
}

async function wild(page) {
  await page.goto('https://minside.periode.no/eventlist/psDrVIvfnCcs3pqk145q/F2JPJi0S587vCJq4VddN', {timeout: 60000});
  await page.waitForFunction(() => document.body.innerText.includes('Community Sauna in Fishponds'), null, {timeout: 40000});
  const out = [];
  for (const ds of DAYS) {
    let td = page.locator(`td[title="${ds}"]`);
    if (!(await td.count())) {
      // next month: click the calendar's next-month control once, then retry
      await page.locator('button.ant-picker-header-next-btn, .ant-picker-calendar-header button').last().click().catch(() => {});
      await sleep(800);
      td = page.locator(`td[title="${ds}"]`);
      if (!(await td.count())) throw new Error('wild: no calendar cell for ' + ds);
    }
    await page.evaluate(ds => { const td = document.querySelector(`td[title="${ds}"]`); (td.querySelector('.ant-picker-cell-inner') || td).click(); }, ds);
    let txt = '';
    for (let k = 0; k < 40; k++) { await sleep(250); txt = await page.evaluate(() => document.body.innerText); const i = txt.indexOf('Community Sauna in Fishponds'); if (i >= 0 && txt.slice(i, i + 60).includes(ds)) break; }
    await sleep(300);
    txt = await page.evaluate(() => document.body.innerText);
    for (const b0 of txt.slice(txt.indexOf('Community Sauna in Fishponds')).split('Community Sauna in Fishponds').slice(1)) {
      const L = b0.split(/Private Sauna in Fishponds/)[0].split('\n').map(s => s.trim()).filter(Boolean);
      if (L[0] !== ds) continue;
      const tm = L.find(x => /^\d\d:\d\d - \d\d:\d\d$/.test(x)); if (!tm) continue;
      const ti = L.indexOf(tm);
      let label = L.slice(1, ti).join(' ');
      const n = ((L[ti + 1] || '').match(/^(\d+) Seats?/) || [])[1];
      if (!n || EXCL.test(label)) continue;
      label = label.replace(/^Silent Session$/i, 'Silent').replace(/^(.{0,60}?) at Bristol Wild Sauna\b.*$/, '$1');
      if (label.length > 60) label = label.slice(0, 57) + '…';
      out.push(mk('wild', ds, tm.slice(0, 5), tm.slice(8, 13), +n, label));
    }
  }
  return out;
}

async function fireice(page) {
  await page.goto('https://www.fireicewellness.co.uk/booking-calendar/westbury-hot-cold-drop-in', {timeout: 60000});
  await page.waitForFunction(() => /Week starting/.test(document.body.innerText), null, {timeout: 40000});
  const ag = () => page.evaluate(() => document.querySelector('main').innerText);
  const endD = +END.slice(8), endMonth = Object.keys(MON)[+END.slice(5, 7) - 1];
  for (let k = 0; k < 80; k++) {
    const btn = page.locator('button', {hasText: 'Load more sessions'});
    let ok = false;
    for (let q = 0; q < 20; q++) { if (await btn.count()) { ok = true; break; } await sleep(250); }
    if (!ok) break;
    const t = await ag();
    // stop once a day heading past END is visible
    const heads = [...t.matchAll(/\n(\d+) (\w+)\n/g)].map(m => isoDay(m[2], +m[1])).filter(Boolean);
    if (heads.some(h => h > END)) break;
    await page.evaluate(() => { const b = [...document.querySelectorAll('button')].find(x => x.textContent.trim() === 'Load more sessions'); if (b) b.click(); });
    for (let q = 0; q < 40; q++) { await sleep(250); if ((await ag()) !== t) break; }
    await sleep(400);
  }
  const t = await ag();
  const s = t.slice(t.indexOf('Week starting'), t.indexOf('Schedule your service'));
  const L = s.split('\n').map(x => x.trim()).filter(Boolean);
  let d = null; const out = [];
  for (let i = 0; i < L.length; i++) {
    const m = L[i].match(/^(\d+) (January|February|March|April|May|June|July|August|September|October|November|December)$/);
    if (m) { d = isoDay(m[2], +m[1]); continue; }
    if (/^\d\d:\d\d$/.test(L[i + 1] || '') && /^\(\d/.test(L[i + 2] || '') && d) {
      const name = L[i], tm = L[i + 1], st = L[i + 3] || '';
      const dur = /\((\d+) hr/.test(L[i + 2]) ? +L[i + 2].match(/\((\d+) hr/)[1] * 60 : 60;
      const sp = (st.match(/^(\d+) spots? left/) || [])[1];
      if (!sp || /private/i.test(name)) continue;
      let v = null, label = '';
      if (/^Old Down/i.test(name)) v = 'fireice_od';
      else if (/^(Westbury|WoT)\b/i.test(name)) v = 'fireice';
      if (!v) continue;
      if (!/: Hot & Cold drop-in$/i.test(name)) {
        label = name.replace(/^(Westbury|WoT|Old Down Estate)\s*:?\s*/i, '').replace(/\s*Drop-in Session$/i, '').replace(/\s+/g, ' ').trim();
        label = label ? label[0].toUpperCase() + label.slice(1).toLowerCase() : '';
      }
      out.push(mk(v, d, tm, add(tm, dur), +sp, label));
    }
  }
  return out;
}

async function lidoDates(page, url, type) {
  const resP = page.waitForResponse(r => r.url().includes('/shop/item-availability/offering-dates') && r.url().includes('offering_type=' + type), {timeout: 45000});
  await page.goto(url, {timeout: 60000});
  const j = await (await resP).json();
  const dates = j.data.filter(x => x.has_availability).map(x => x.date);
  // the page asks for the current month only; ask for the rest of the window too
  const r0 = (await resP).url();
  const u = new URL(r0);
  if (u.searchParams.get('date_to') < END) {
    u.searchParams.set('date_from', END.slice(0, 8) + '01'); u.searchParams.set('date_to', END);
    const more = await page.evaluate(async x => (await fetch(x)).json(), u.toString());
    dates.push(...more.data.filter(x => x.has_availability).map(x => x.date));
  }
  return dates;
}
async function lido(page) {
  const out = [];
  for (const d of await lidoDates(page, 'https://lidobristol.try.be/items/67bf19865e3848054d09abf3/guest-swim', 'package')) {
    const wd = new Date(d + 'T12:00Z').getUTCDay(); // 0 Sun
    out.push(mk('lido', d, '10:00', '15:00', null, 'Guest swim · 2 hours, starts 10am–3pm', [1, 2, 3, 4].includes(wd) ? '£25' : '£30'));
  }
  for (const d of await lidoDates(page, 'https://lidobristol.try.be/items/636a2451ede7ebcd5d095593/twilight-winter-guest-swim', 'session')) {
    const wd = new Date(d + 'T12:00Z').getUTCDay();
    out.push(mk('lido', d, '19:00', '21:00', null, 'Twilight swim (pool, sauna, steam, hot tub)', wd === 3 ? '£20' : '£25'));
  }
  return out;
}

// ---- run ----
(async () => {
  const browser = await chromium.launch(process.env.HTTPS_PROXY ? {proxy: {server: process.env.HTTPS_PROXY}} : {});
  const ctx = await browser.newContext({locale: 'en-GB', timezoneId: 'Europe/London', viewport: {width: 1280, height: 900}});
  let venues = {yard, bcs, suvi, orchard, wild, fireice, lido, ardagh};
  if (process.env.ONLY) venues = Object.fromEntries(Object.entries(venues).filter(([k]) => process.env.ONLY.split(',').includes(k))); // for testing one venue
  const slots = [], report = {}, failed = [], errors = {};
  await Promise.all(Object.entries(venues).map(async ([name, fn]) => {
    const page = await ctx.newPage();
    try {
      const r = (await Promise.race([fn(page), new Promise((_, rej) => setTimeout(() => rej(new Error('timed out')), 240000).unref())])).filter(Boolean);
      const ids = name === 'fireice' ? ['fireice', 'fireice_od'] : [name];
      if (!r.length) throw new Error('no slots found (layout may have changed)');
      slots.push(...r);
      for (const id of ids) report[id] = r.filter(s => s.v === id).length;
    } catch (e) {
      const ids = name === 'fireice' ? ['fireice', 'fireice_od'] : [name];
      const keep = old.slots.filter(s => ids.includes(s.v) && s.date <= END && (s.date > TODAY || (s.date === TODAY && s.start > NOWHM)));
      slots.push(...keep);
      for (const id of ids) report[id] = `FAILED (${String(e.message || e).slice(0, 120)}); kept ${keep.filter(s => s.v === id).length} previous`;
      failed.push(name);
      errors[name] = String(e.message || e).slice(0, 300);
    } finally { await page.close(); }
  }));
  await browser.close();
  // de-duplicate and sort
  const uniq = new Map(); for (const s of slots) uniq.set([s.v, s.date, s.start, s.label].join('|'), s);
  const out = [...uniq.values()].sort((a, b) => (a.date + a.start + a.v).localeCompare(b.date + b.start + b.v));
  const venuesArr = JSON.parse(JSON.stringify(old.venues));
  // venues added after the first data file was made
  const NEW_VENUES = [{id: 'ardagh', name: 'Ardagh Community Sauna', area: 'Horfield Common', price: '£12', url: 'https://goteamup.com/p/9963921-ardagh-community-sauna/c/schedule', note: '60 min social sauna'}];
  for (const v of NEW_VENUES) if (!venuesArr.some(x => x.id === v.id)) venuesArr.push(v);
  const twilight = out.some(s => s.v === 'lido' && s.start === '19:00');
  for (const v of venuesArr) if (v.id === 'lido') {
    const base = '2 hr guest swim with pool, sauna, steam room and hot tub';
    v.note = twilight ? `${base} · pick a daytime start at checkout; Twilight Swim runs 7–9pm` : `${base} · daytime starts only; pick the time at checkout`;
  }
  const result = {updated: `${TODAY}T${NOWHM}`, checked_until: END, venues: venuesArr, slots: out};
  fs.writeFileSync(OUT, JSON.stringify(result));
  console.log(JSON.stringify({updated: result.updated, checked_until: END, counts: report, failed, errors}));
})().catch(e => { console.error('FATAL', e); process.exit(1); });
