// What's on Bristol: listings scraper (classes, events, courses) for site/data.json.
// Usage: node scrapers/listings.js <current data.json> <output data.json>
// Env: ONLY=a,b runs just those sources (others keep their current items);
//      PW_CHANNEL=chrome uses the installed Google Chrome instead of Playwright's Chromium (local testing on older macOS).
// Prints one JSON line: {updated, until, counts, failed, errors}.
const {chromium} = require('playwright');
const fs = require('fs');
const [,, OLD, OUT] = process.argv;
const old = JSON.parse(fs.readFileSync(OLD, 'utf8'));

// ---- time helpers (London, naive local times) ----
const fmt = (d, o) => new Intl.DateTimeFormat('en-GB', {timeZone: 'Europe/London', ...o}).format(d);
const now = new Date();
const londonYMD = d => fmt(d, {year: 'numeric', month: '2-digit', day: '2-digit'}).split('/').reverse().join('-');
const londonHM = d => fmt(d, {hour: '2-digit', minute: '2-digit', hourCycle: 'h23'});
const TODAY = londonYMD(now), NOWHM = londonHM(now), NOW = `${TODAY}T${NOWHM}`;
const addDays = (ymd, n) => { const d = new Date(ymd + 'T12:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
const END = addDays(TODAY, 20);          // sessions: today to 20 days ahead
const COURSE_END = addDays(TODAY, 190);  // courses: within ~6 months
const pad = n => String(n).padStart(2, '0');
const addMin = (t, m) => { const [h, mi] = t.split(':').map(Number); const x = h * 60 + mi + m; return `${pad(Math.floor(x / 60))}:${pad(x % 60)}`; };
const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const weekday = ymd => new Date(ymd + 'T12:00Z').getUTCDay(); // 0 = Sunday
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const monthNum = s => { const i = MONTHS.findIndex(m => m.slice(0, 3).toLowerCase() === String(s).slice(0, 3).toLowerCase()); return i < 0 ? null : i + 1; };
const MONTH_RE = '(Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|June?|July?|Aug(?:ust)?|Sep(?:t(?:ember)?)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)';
const WEEKDAY_RE = '(Mon|Tues?|Wed(?:nes)?|Thu(?:rs?)?|Fri|Sat(?:ur)?|Sun)(?:day)?';
const weekdayNum = s => ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'].indexOf(String(s).slice(0, 3).toLowerCase());
// A year for a day and month with no year given: the next time that date comes round (today counts).
const ymdFor = (m, d, y) => {
  if (y) return `${y}-${pad(m)}-${pad(d)}`;
  const ty = +TODAY.slice(0, 4), s = `${ty}-${pad(m)}-${pad(d)}`;
  return s >= TODAY ? s : `${ty + 1}-${pad(m)}-${pad(d)}`;
};
const shortDate = ymd => `${+ymd.slice(8)} ${MONTHS[+ymd.slice(5, 7) - 1].slice(0, 3)}`;
// "18:45","21:15" -> "6:45–9:15pm"; "10:30","13:00" -> "10:30am–1pm"
const clock = t => { const [h, m] = t.split(':').map(Number); return `${h % 12 || 12}${m ? ':' + pad(m) : ''}`; };
const ampm = t => (+t.slice(0, 2) < 12 ? 'am' : 'pm');
const timeRange = (a, b) => (b ? (ampm(a) === ampm(b) ? `${clock(a)}–${clock(b)}${ampm(b)}` : `${clock(a)}${ampm(a)}–${clock(b)}${ampm(b)}`) : `${clock(a)}${ampm(a)}`);
const money = (minor, unit = 2) => { const v = minor / 10 ** unit; return '£' + (Number.isInteger(v) ? v : v.toFixed(2)); };
const decode = s => String(s).replace(/&#(\d+);/g, (_, n) => String.fromCharCode(+n)).replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCharCode(parseInt(n, 16)))
  .replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#039;|&apos;/g, "'").replace(/&nbsp;/g, ' ').replace(/&lt;/g, '<').replace(/&gt;/g, '>');
const stripTags = s => decode(String(s).replace(/<br\s*\/?>|<\/p>|<\/li>|<\/div>|<\/h\d>/gi, '\n').replace(/<[^>]+>/g, '')).replace(/[ \t ]+/g, ' ').replace(/\n\s*/g, '\n').trim();
const sleep = ms => new Promise(r => setTimeout(r, ms));

// ---- shared rules (CLAUDE.md: hide rules, tags, beginner) ----
const POTTERY = ['fishponds', 'wildclay', 'bpw', 'terra', 'mudworks', 'potstop', 'commpottery'];
const CRAFT = [...POTTERY, 'craftfolks', 'knitclub'];
const WEEKDAY_DAYTIME = ['artspace', 'craftfolks', 'knitclub', ...POTTERY];
const ART = ['lifedrawing', 'rwa', 'arnolfini', 'drawingclub'];

function commonHide(title) {
  if (/\b(kids?|teens?|adolescents?|child(ren)?|juniors?)\b/i.test(title)) return 'Kids / teens';
  if (/\b(mums?|mamas?|pregnan\w*|post-?natal|bab(y|ies))\b/i.test(title)) return 'Mums / pregnancy';
  if (/\bmen'?s\b|\bseniors?\b/i.test(title)) return "Men's / senior";
  if (/\b(waitlist|wait list|sold out)\b/i.test(title)) return 'Waitlist / sold out';
  return null;
}
const isWeekdayDaytime = (ymd, hm) => { const w = weekday(ymd); return w >= 1 && w <= 5 && hm < '17:00'; };

function tagsFor(source, title) {
  if (CRAFT.includes(source)) return ['craft'];
  if (source === 'crc') return ['running'];
  if (ART.includes(source)) return ['art'];
  if (source === 'chancecounters') return ['games'];
  const t = title.toLowerCase();
  if (/kitchen disco|ballet barre fit/.test(t)) return ['dance', 'strength'];
  if (/aerial conditioning/.test(t)) return ['aerial', 'strength'];
  if (/fusion:\s*yoga\s*\+\s*pilates/.test(t)) return ['yoga', 'pilates'];
  const out = [];
  if (!/reformer/.test(t) && /yoga|vinyasa|hatha|somatic/.test(t)) out.push('yoga');
  if (/pilates|reformer|fusion:/.test(t)) out.push('pilates');
  if (/silks|rope|aerial|straps/.test(t)) out.push('aerial');
  if (/acro|handstand/.test(t)) out.push('acro');
  if (/strength|workout|resistance|core|weights|sweaty mess|barre fit|conditioning/.test(t)) out.push('strength');
  if (/ballet|commercial|lyrical|contemporary|jazz|floorwork|fusion dance|free to be|vogue|ballroom|latin|disco|dance/.test(t)) out.push('dance');
  if (/meditat/.test(t)) out.push('meditation');
  return out.length ? out : ['other'];
}
function beginnerFor(source, title) {
  if (source === 'knitclub') return false;
  if (source === 'crc' || ART.includes(source) || source === 'chancecounters') return true;
  if (source === 'albany') return !/aerial conditioning/i.test(title);
  if (source === 'craftfolks') return !/intermediate/i.test(title);
  return /beginner|\bbeg\/|improvers|open level|mixed|\bintro|foundations|all levels|community|open ballroom|taster/i.test(title);
}

// Throwing vs hand-building, from a title (and optional description).
function clayKind(text) {
  const t = text.toLowerCase();
  const wheel = /throw|wheel/.test(t), hand = /hand-?\s?building|handbuild|sculpt|coil|pinch|slab/.test(t);
  const general = /general pottery|introduction to pottery|intro to pottery/.test(t);
  if (wheel && (hand || general)) return 'mixed';
  if (general) return 'mixed';
  if (wheel) return 'throwing';
  if (hand) return 'hand';
  return 'unknown';
}

// ---- sources ----
// Each returns {events, courses, hidden?, notes?, until?}.
// events: {title, start, end, venue, url, price, note?, tags?, beginner?, hide?} (hide = reason, applied before the shared rules)
// courses: {title, start, when, venue, price, places, url, mixed?, end?, hide?}

async function bpw(S) {
  const r = await S.get('https://bristolpotteryworkshops.co.uk/wp-json/wc/store/v1/products?per_page=100');
  const venue = 'Bristol Pottery Workshops';
  const events = [], courses = [];
  for (const p of r) {
    const name = decode(p.name).replace(/\s+/g, ' ').trim();
    if (/voucher|gift/i.test(name)) continue;
    const slug = p.permalink.split('/').filter(Boolean).pop();
    // dates: "20th and 27th February 2027", "12th December", "January 14th", "Jan 14th"
    let d1 = null, d2 = null, m;
    const yr = (name.match(/\b(20\d\d)\b/) || [])[1];
    if ((m = name.match(new RegExp(`\\b(\\d{1,2})(?:st|nd|rd|th)?\\s*(?:and|&)\\s*(\\d{1,2})(?:st|nd|rd|th)?\\s+${MONTH_RE}\\b`, 'i')))) {
      d1 = ymdFor(monthNum(m[3]), +m[1], yr); d2 = ymdFor(monthNum(m[3]), +m[2], yr);
    } else if ((m = name.match(new RegExp(`\\b(\\d{1,2})(?:st|nd|rd|th)?\\s+${MONTH_RE}\\b`, 'i')))) d1 = ymdFor(monthNum(m[2]), +m[1], yr);
    else if ((m = name.match(new RegExp(`\\b${MONTH_RE}\\s+(\\d{1,2})(?:st|nd|rd|th)?\\b`, 'i')))) d1 = ymdFor(monthNum(m[1]), +m[2], yr);
    if (!d1) continue; // undated products (open-ended tasters, single sessions) aren't listings
    const wm = name.match(new RegExp(`\\b${WEEKDAY_RE}\\b`, 'i'));
    const wd = wm ? weekdayNum(wm[1]) : -1;
    let note = null;
    if (wd >= 0 && weekday(d1) !== wd) {
      // the listing's weekday and date disagree: the URL often has the right date; otherwise it's an old listing
      const sm = slug.match(new RegExp(`(\\d{1,2})(?:st|nd|rd|th)-${MONTH_RE}`, 'i')) || slug.match(new RegExp(`${MONTH_RE}-(\\d{1,2})(?:st|nd|rd|th)`, 'i'));
      const alt = sm ? (/^\d/.test(sm[1]) ? ymdFor(monthNum(sm[2]), +sm[1], yr) : ymdFor(monthNum(sm[1]), +sm[2], yr)) : null;
      if (!alt || weekday(alt) !== wd) { S.log(`bpw: skipped "${name}" (weekday doesn't match date)`); continue; }
      const said = (name.match(new RegExp(`\\b${MONTH_RE}\\s+\\d{1,2}(?:st|nd|rd|th)?|\\b\\d{1,2}(?:st|nd|rd|th)?\\s+${MONTH_RE}`, 'i')) || [''])[0];
      note = `listing says "${said}"; check the start date`;
      d1 = alt;
    }
    // times: "18.45 – 21.15", "11- 16.30", "11.30 -13.30"
    const tm = name.match(/\b(\d{1,2})(?:[.:](\d\d))?\s*[-–]\s*(\d{1,2})[.:](\d\d)\b/);
    let start = null, end = null;
    if (tm) {
      let h1 = +tm[1], h2 = +tm[3];
      if (h2 < 8) h2 += 12; if (h1 < 8) h1 += 12;
      start = `${pad(h1)}:${tm[2] || '00'}`; end = `${pad(h2)}:${tm[4]}`;
    }
    const weeks = (name.match(/\b(\d+)\s*weeks?\b/i) || [])[1];
    // title: the text before the first time or date, minus a trailing weekday and "(2 Days)"
    let title = name.split(new RegExp(`\\s(?=\\d{1,2}(?:[.:]\\d\\d)?\\s*[-–]\\s*\\d)|\\s(?=\\d{1,2}(?:st|nd|rd|th)?\\s+(?:and\\s+\\d|${MONTH_RE}))|\\s(?=${MONTH_RE}\\s+\\d)|\\s(?=\\d+\\s*weeks?)`, 'i'))[0];
    title = title.replace(new RegExp(`\\s+${WEEKDAY_RE}\\s*$`, 'i'), '').replace(/\s*\(\s*\d+\s*days?\s*\)/i, '').replace(/,\s+(and|&)\s/gi, ' $1 ').replace(/\(\s+/g, '(').replace(/\s+\)/g, ')').replace(/[,.\s]+$/, '').replace(/\s+/g, ' ').trim();
    const price = p.prices && p.prices.price ? money(+p.prices.price, p.prices.currency_minor_unit) : null;
    const soldOut = p.is_in_stock === false;
    const kind = clayKind(name + ' ' + (p.categories || []).map(c => c.name).join(' '));
    const hand = clayKind(name) === 'hand' ? 'Hand-building' : null;
    if (weeks || d2) {
      // multi-week course or multi-day workshop
      const wdName = WEEKDAYS[weekday(d1)];
      let when;
      if (weeks) when = `${wdName}s${start ? ' ' + timeRange(start, end) : ''}, ${weeks} weeks`;
      else when = `Two ${wdName}s, ${+d1.slice(8)} and ${shortDate(d2)}${start ? ', ' + timeRange(start, end) : ''}`;
      if (note) when += ` · ${note}`;
      const c = {title, start: d1, when, venue, price, places: null, url: p.permalink, last: d2 || addDays(d1, 7 * (weeks - 1))};
      if (kind === 'mixed' && /general|handbuild/i.test(name)) c.mixed = true;
      if (soldOut) c.hide = 'Waitlist / sold out';
      else if (hand) c.hide = hand;
      else if (start && isWeekdayDaytime(d1, start)) c.hide = 'Weekday daytime';
      if (d2 && d2 <= END) {
        // a two-day workshop starting in the window is a session on its first day
        events.push({title, start: `${d1}T${start || '10:00'}`, end: end ? `${d1}T${end}` : null, venue, url: p.permalink, price, note: `Two-day workshop: ${shortDate(d1)} and ${shortDate(d2)}`, hide: c.hide});
      } else courses.push(c);
      continue;
    }
    if (!start) { S.log(`bpw: no time in "${name}"`); continue; }
    events.push({title, start: `${d1}T${start}`, end: `${d1}T${end}`, venue, url: p.permalink, price, note: note || undefined, hide: soldOut ? 'Waitlist / sold out' : hand});
  }
  return {events, courses};
}

// run fn over items, at most n at a time (be gentle with small booking sites)
async function mapLimit(items, n, fn) {
  const out = new Array(items.length); let i = 0;
  await Promise.all([...Array(Math.min(n, items.length))].map(async () => { while (i < items.length) { const k = i++; out[k] = await fn(items[k], k); } }));
  return out;
}

// Bookwhen agenda: rows with data-event="ev-xxxx-YYYYMMDDHHMMSS" and a title button.
function bookwhenRows(html) {
  const rows = [];
  for (const m of html.matchAll(/<tr data-hook="agenda_list_item"[\s\S]*?data-event="(ev-[a-z0-9]+-(\d{4})(\d\d)(\d\d)(\d\d)(\d\d)\d\d)"[\s\S]*?<td class="summary">([\s\S]*?)<\/td>/g)) {
    rows.push({eventId: m[1], date: `${m[2]}-${m[3]}-${m[4]}`, time: `${m[5]}:${m[6]}`, text: stripTags(m[7]).replace(/\s+/g, ' ').trim()});
  }
  return rows;
}
// Bookwhen event page: tickets with title, price (incl. VAT) and booking state.
function bookwhenTickets(html) {
  const out = [];
  for (const m of html.matchAll(/<tr class="ticket">([\s\S]*?)<\/tr>/g)) {
    const t = m[1];
    const title = stripTags((t.match(/ticket-summary-title__title">([\s\S]*?)<\/h4>/) || [])[1] || '').trim();
    const priceTxt = stripTags((t.match(/<span class="price">([\s\S]*?)<\/span>\s*<\/td>/) || [])[1] || '');
    const nums = [...priceTxt.matchAll(/£\s*([\d.]+)/g)].map(x => +x[1]);
    const price = /free/i.test(priceTxt) ? 'Free' : nums.length ? '£' + String(+nums.reduce((a, b) => a + b, 0).toFixed(2)).replace(/\.0+$/, '') : null;
    let attrs = {};
    const am = t.match(/data-attrs="([^"]*)"/); if (am) try { attrs = JSON.parse(decode(am[1])); } catch { /* ignore */ }
    out.push({title, price, attrs, full: attrs.sold_out === true || attrs.available_spaces === 0 || attrs.unavailable === true || attrs.cancelled === true});
  }
  return out;
}

async function terra(S) {
  const base = 'https://bookwhen.com/throwing-on-the-wheel';
  const rows = bookwhenRows(await S.get(base, {text: true})).filter(r => r.date >= TODAY && r.date <= END);
  if (!rows.length) throw new Error('no Bookwhen rows');
  const venue = 'Terra Café';
  const events = await mapLimit(rows, 4, async r => {
    const tickets = bookwhenTickets(await S.get(`${base}/e/${r.eventId}`, {text: true}));
    const tk = tickets.find(t => /throwing on the wheel/i.test(t.title));
    if (!tk) throw new Error('terra: no "Throwing On The Wheel" ticket on ' + r.eventId);
    return {title: r.text, start: `${r.date}T${r.time}`, end: `${r.date}T${addMin(r.time, 120)}`, venue, url: base, price: tk.price, hide: tk.full ? 'Waitlist / sold out' : null};
  });
  // 7-week courses (Squarespace product; one variant per start date)
  const courses = [];
  const item = (await S.get('https://www.terracafe.co.uk/terra-ceramics/p/7-week-throwing-course-evening?format=json')).item;
  const body = stripTags((item.excerpt || '') + ' ' + (item.body || ''));
  const tm = body.match(/(\d{1,2})(?:[.:](\d\d))?\s*(am|pm)?\s*[-–]\s*(\d{1,2})(?:[.:](\d\d))?\s*(am|pm)/i);
  const to24 = (h, m, ap) => `${pad((+h % 12) + (/pm/i.test(ap) ? 12 : 0))}:${m || '00'}`;
  const st = tm ? to24(tm[1], tm[2], tm[3] || tm[6]) : null, en = tm ? to24(tm[4], tm[5], tm[6]) : null;
  const weeks = (item.title.match(/(\d+)\s*week/i) || [])[1];
  for (const v of item.variants || []) {
    const label = Object.values(v.attributes || {}).join(' ');
    const dm = label.match(new RegExp(`(\\d{1,2})(?:st|nd|rd|th)?\\s+${MONTH_RE}\\s*(20\\d\\d)?`, 'i'));
    if (!dm) continue;
    const d = ymdFor(monthNum(dm[2]), +dm[1], dm[3]);
    const price = v.priceMoney ? money(Math.round(+v.priceMoney.value * 100)) : null;
    courses.push({title: item.title.replace(/\s*-\s*/, ' (').replace(/$/, ')').replace(/^\(\)$/, ''), start: d,
      when: `${WEEKDAYS[weekday(d)]}s${st ? ' ' + timeRange(st, en) : ''}${weeks ? `, ${weeks} weeks` : ''}`,
      venue, price, places: !v.unlimited && v.qtyInStock > 0 && v.qtyInStock <= 8 ? `${v.qtyInStock} place${v.qtyInStock === 1 ? '' : 's'} left` : null,
      url: 'https://www.terracafe.co.uk' + item.fullUrl, last: weeks ? addDays(d, 7 * (weeks - 1)) : d,
      hide: !v.unlimited && v.qtyInStock === 0 ? 'Waitlist / sold out' : (st && isWeekdayDaytime(d, st) ? 'Weekday daytime' : null)});
  }
  return {events, courses};
}

const SOURCES = {bpw, terra};
const ORDER = ['ae', 'artspace', 'albany', 'bendy', 'haven', 'crc', 'lifedrawing', 'rwa', 'drawingclub', 'arnolfini', 'chancecounters', 'knitclub', 'craftfolks', 'fishponds', 'wildclay', 'bpw', 'terra', 'mudworks', 'potstop', 'commpottery'];
const WEEKLY = ['albany', 'bendy', 'crc', 'chancecounters'];

// ---- post-processing shared by all sources ----
function finishEvents(source, evs, hidden) {
  const out = [];
  for (const e of evs) {
    const d = e.start.slice(0, 10), t = e.start.slice(11, 16);
    if (d < TODAY || d > END || (d === TODAY && t <= NOWHM)) continue;
    const reason = e.hide || commonHide(e.title) || (WEEKDAY_DAYTIME.includes(source) && isWeekdayDaytime(d, t) ? 'Weekday daytime' : null);
    if (reason) { hidden.push({title: e.title, source, start: e.start, reason}); continue; }
    const x = {source, title: e.title, start: e.start, end: e.end || null, venue: e.venue, url: e.url, price: e.price ?? null,
      tags: e.tags || tagsFor(source, e.title), beginner: e.beginner ?? beginnerFor(source, e.title)};
    if (e.note) x.note = e.note;
    out.push(x);
  }
  return out;
}
function finishCourses(source, cs) {
  const out = [];
  for (const c of cs) {
    if (c.start < TODAY || c.start > COURSE_END) continue;
    if (c.hide || commonHide(c.title)) continue;
    const x = {source, title: c.title, start: c.start, when: c.when, venue: c.venue, price: c.price ?? null, places: c.places ?? null};
    if (c.mixed) x.mixed = true;
    x.url = c.url; x.tags = c.tags || tagsFor(source, c.title);
    out.push(x);
  }
  return out;
}
// last date a source lists anything bookable (hidden items don't count)
const lastDate = (evs, cs) => [...evs.filter(e => !e.hide).map(e => e.start.slice(0, 10)), ...cs.filter(c => !c.hide).map(c => c.last || c.start)].sort().pop() || null;

// ---- run ----
(async () => {
  const only = process.env.ONLY ? process.env.ONLY.split(',') : null;
  const run = Object.entries(SOURCES).filter(([k]) => !only || only.includes(k));
  let browser = null, ctx = null;
  const launch = async () => {
    if (!ctx) {
      browser = await chromium.launch({...(process.env.PW_CHANNEL ? {channel: process.env.PW_CHANNEL} : {}), ...(process.env.HTTPS_PROXY ? {proxy: {server: process.env.HTTPS_PROXY}} : {})});
      ctx = await browser.newContext({locale: 'en-GB', timezoneId: 'Europe/London', viewport: {width: 1280, height: 900}});
    }
    return ctx;
  };
  let launching = null;
  const getCtx = () => (launching ||= launch());
  const fresh = {}, report = {}, failed = [], errors = {}, logs = [];
  await Promise.all(run.map(async ([id, fn]) => {
    const pages = [];
    const S = {
      log: m => logs.push(m),
      // plain JSON/HTML fetch without a browser page (cheap)
      get: async (url, {text = false} = {}) => {
        const res = await fetch(url, {headers: {'Accept': text ? 'text/html,*/*' : 'application/json,*/*'}});
        if (!res.ok) throw new Error(`HTTP ${res.status} for ${url}`);
        return text ? res.text() : res.json();
      },
      page: async () => { const p = await (await getCtx()).newPage(); pages.push(p); return p; },
    };
    try {
      const r = await Promise.race([fn(S), new Promise((_, rej) => setTimeout(() => rej(new Error('timed out')), 240000).unref())]);
      const hidden = [];
      const events = finishEvents(id, r.events || [], hidden);
      const courses = finishCourses(id, r.courses || []);
      if (!events.length && !courses.length && !r.allowEmpty) throw new Error('nothing found (layout may have changed)');
      fresh[id] = {events, hidden: [...hidden, ...(r.hidden || [])], courses, notes: r.notes || [],
        until: r.until || (WEEKLY.includes(id) ? 'weekly' : lastDate(r.events || [], (r.courses || []).filter(c => c.start >= TODAY)))};
      report[id] = `${events.length} events, ${courses.length} courses, ${fresh[id].hidden.length} hidden`;
    } catch (e) {
      failed.push(id);
      errors[id] = String(e.message || e).slice(0, 300);
      report[id] = `FAILED (${errors[id].slice(0, 120)}); kept previous`;
    } finally { for (const p of pages) await p.close().catch(() => {}); }
  }));
  if (browser) await browser.close();

  // sources not run (not built yet, not in ONLY, or failed) keep their current future items
  const keepOld = id => ({
    events: old.events.filter(e => e.source === id && e.start > NOW).map(({id: _, ...e}) => e),
    hidden: old.hidden.filter(h => h.source === id && h.start > NOW),
    courses: old.courses.filter(c => c.source === id && c.start >= TODAY),
    notes: (old.course_notes || []).filter(n => n.source === id),
    until: (old.sources.find(s => s.id === id) || {}).until,
  });
  const all = {};
  for (const id of ORDER) all[id] = fresh[id] || keepOld(id);

  const events = ORDER.flatMap(id => all[id].events).sort((a, b) => (a.start + a.source + a.title).localeCompare(b.start + b.source + b.title));
  events.forEach((e, i) => { e.id = `${e.source}-${i + 1}`; });
  const hidden = ORDER.flatMap(id => all[id].hidden).sort((a, b) => (a.start + a.source).localeCompare(b.start + b.source));
  const courses = ORDER.flatMap(id => all[id].courses).sort((a, b) => (a.start + a.source).localeCompare(b.start + b.source));
  const notes = ORDER.flatMap(id => all[id].notes);
  const sources = ORDER.map(id => { const s = old.sources.find(x => x.id === id); return {...s, until: all[id].until ?? s.until}; });

  const ev = e => { const {id, source, title, start, end, venue, url, price, tags, beginner, note} = e; return JSON.stringify({id, source, title, start, end, venue, url, price, tags, beginner, ...(note ? {note} : {})}); };
  const lines = [
    `{"updated":${JSON.stringify(NOW)},`,
    '"sources":[', sources.map(s => JSON.stringify(s)).join(',\n'), '],',
    '"events":[', events.map(ev).join(',\n'), '],',
    '"hidden":[', hidden.map(h => JSON.stringify(h)).join(',\n'), '],',
    '"courses":[', courses.map(c => JSON.stringify(c)).join(',\n'), '],',
    '"course_notes":[', notes.map(n => JSON.stringify(n)).join(',\n'), ']',
    '}',
  ];
  fs.writeFileSync(OUT, lines.join('\n') + '\n');
  if (process.env.DEBUG) for (const l of logs) console.error(l);
  console.log(JSON.stringify({updated: NOW, until: END, counts: report, failed, errors}));
})().catch(e => { console.error('FATAL', e); process.exit(1); });
