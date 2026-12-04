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
const cap = s => s.charAt(0).toUpperCase() + s.slice(1).toLowerCase(); // "ACRO JAM" -> "Acro jam"
const sleep = ms => new Promise(r => setTimeout(r, ms));

// ---- shared rules (CLAUDE.md: hide rules, tags, beginner) ----
const POTTERY = ['fishponds', 'wildclay', 'bpw', 'terra', 'mudworks', 'potstop', 'commpottery'];
const CRAFT = [...POTTERY, 'craftfolks', 'knitclub'];
const WEEKDAY_DAYTIME = ['artspace', 'craftfolks', 'knitclub', ...POTTERY];
const ART = ['lifedrawing', 'rwa', 'arnolfini', 'drawingclub'];

function commonHide(title) {
  if (/\b(kids?|teens?|adolescents?|child(ren)?|juniors?)\b/i.test(title)) return 'Kids / teens';
  if (/\b(mums?|mamas?|pregnan\w*|post-?natal|bab(y|ies))\b/i.test(title)) return 'Mums / pregnancy';
  if (/\bmen'?s\b|\bseniors?\b/i.test(title)) return 'Men’s / senior';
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
    const price = /free/i.test(priceTxt) ? 'Free' : nums.length ? money(Math.round(nums.reduce((a, b) => a + b, 0) * 100)) : null;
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
      venue, price, places: v.unlimited ? null : placesLeft(v.qtyInStock),
      url: 'https://www.terracafe.co.uk' + item.fullUrl, last: weeks ? addDays(d, 7 * (weeks - 1)) : d,
      hide: !v.unlimited && v.qtyInStock === 0 ? 'Waitlist / sold out' : (st && isWeekdayDaytime(d, st) ? 'Weekday daytime' : null)});
  }
  return {events, courses};
}

// "6pm - 8pm", "6:30pm - 8:30pm", "10am - 12:30pm", "6-8.30pm" -> ["18:00","20:00"]
function amPmRange(s) {
  const m = String(s).replace(/\s+(am|pm)\b/gi, '$1').match(/(\d{1,2})(?:[.:](\d\d))?\s*(am|pm)?\s*(?:[-–]|to)\s*(\d{1,2})(?:[.:](\d\d))?\s*(am|pm)/i);
  if (!m) return null;
  const h24 = (h, ap) => (+h % 12) + (/pm/i.test(ap) ? 12 : 0);
  const eh = h24(m[4], m[6]), end = `${pad(eh)}:${m[5] || '00'}`;
  let sh;
  if (m[3]) sh = h24(m[1], m[3]);
  else if (+m[1] === 12) sh = 12;                           // "12-1PM"
  else if (/pm/i.test(m[6]) && +m[1] % 12 + 12 <= eh) sh = +m[1] % 12 + 12; // "4-6PM"
  else sh = +m[1] % 12;                                     // "10-12PM", "11-1pm", "10:30-11:15AM"
  return [`${pad(sh)}:${m[2] || '00'}`, end];
}
// "Wednesday 16th December", "Tue 30th Jun", "Mon 11th Jan" -> {date, ok} (ok = weekday matches when one is given)
function dayMonth(s, year) {
  const m = String(s).match(new RegExp(`(?:\\b${WEEKDAY_RE}\\s+)?(\\d{1,2})(?:st|nd|rd|th)?\\s+${MONTH_RE}\\b`, 'i'));
  if (!m) return null;
  const date = ymdFor(monthNum(m[3]), +m[2], year);
  return {date, ok: !m[1] || weekdayNum(m[1]) === weekday(date)};
}
const placesLeft = n => (n > 0 ? `${n} place${n === 1 ? '' : 's'} left` : null);
const sqPrice = v => (v.priceMoney ? money(Math.round(+v.priceMoney.value * 100)) : null);
const sqSoldOut = v => !v.unlimited && v.qtyInStock <= 0;

async function mudworks(S) {
  const site = 'https://www.mudworksbristol.com';
  const events = [], courses = [];
  // one-off workshops (Squarespace products, one variant per date)
  const HAND = /mug|nerikomi|dish|plate|pinch|coil|lamp ?base|mushroom|jewellery|lantern|hand-?built|hand ?building|sculpt/i;
  for (const it of (await S.get(`${site}/workshops?format=json`)).items || []) {
    for (const v of it.variants || []) {
      const label = Object.values(v.attributes || {}).join(' ');
      const dm = dayMonth(label), tr = amPmRange(label);
      if (!dm || !tr) continue;
      if (!dm.ok) { S.log(`mudworks: skipped "${it.title}: ${label}" (weekday doesn't match date)`); continue; }
      events.push({title: it.title, start: `${dm.date}T${tr[0]}`, end: `${dm.date}T${tr[1]}`, venue: 'Mudworks (Windmill Hill)', url: `${site}/workshops`, price: sqPrice(v),
        hide: sqSoldOut(v) ? 'Waitlist / sold out' : HAND.test(it.title) && !/throw|wheel/i.test(it.title) ? 'Hand-building' : null});
    }
  }
  // Open Access studio sessions (Acuity): the API returns the next day with times on or after startDate
  const oa = 'https://mudworksbristolopenaccess.as.me/api/scheduling/v1/availability/times?owner=c41ae82a&calendarId=8781040&timezone=Europe%2FLondon';
  for (const [typeId, mins] of [[79108271, 120], [79987367, 180]]) {
    let from = TODAY;
    for (let k = 0; k < 25 && from <= END; k++) {
      const j = await S.get(`${oa}&appointmentTypeId=${typeId}&startDate=${from}`);
      const days = Object.keys(j).filter(d => Array.isArray(j[d])).sort();
      if (!days.length) break;
      for (const d of days) for (const s of j[d]) {
        const t = new Date(s.time.replace(/([+-]\d\d)(\d\d)$/, '$1:$2'));
        const ymd = londonYMD(t), hm = londonHM(t);
        events.push({title: 'Open Access studio session', start: `${ymd}T${hm}`, end: `${ymd}T${addMin(hm, mins)}`, venue: 'Mudworks (Windmill Hill)',
          url: `${site}/open-studio-sessions`, price: mins === 180 ? '£30' : '£20', beginner: false,
          note: 'Self-directed wheel and studio time, technicians on hand · for people with some pottery experience',
          hide: s.slotsAvailable <= 0 ? 'Waitlist / sold out' : null});
      }
      const last = days[days.length - 1];
      if (last < from) break;
      from = addDays(last, 1);
    }
  }
  // weekly courses: variants like "Tue 5th Jan - Tue 9th Feb, 6pm - 8:30pm (No class 2nd Feb)"
  for (const it of (await S.get(`${site}/weekly-pottery-courses?format=json`)).items || []) {
    if (/voucher/i.test(it.title)) continue;
    const kind = clayKind(it.title);
    for (const v of it.variants || []) {
      const label = Object.values(v.attributes || {}).join(' ');
      const [a, b] = label.split(/\s+[-–]\s+(?=(?:Mon|Tue|Wed|Thu|Fri|Sat|Sun))/i);
      const d1 = dayMonth(a), tr = amPmRange(label);
      if (!d1 || !b) continue;
      const d2m = dayMonth(b, d1.date.slice(0, 4));
      let d2 = d2m.date; if (d2 < d1.date) d2 = `${+d2.slice(0, 4) + 1}${d2.slice(4)}`;
      const skips = (label.match(/no class[^)]*/i) || [''])[0].split(/,|&|\band\b/).filter(x => /\d/.test(x)).length;
      const weeks = Math.round((new Date(d2) - new Date(d1.date)) / 6048e5) + 1 - skips;
      courses.push({title: it.title, start: d1.date, last: d2, venue: 'Mudworks', price: sqPrice(v), places: placesLeft(v.qtyInStock), url: site + it.fullUrl,
        when: `${WEEKDAYS[weekday(d1.date)]}s ${tr ? timeRange(tr[0], tr[1]) : ''}, ${weeks} weeks to ${shortDate(d2)}`.replace(' ,', ','),
        mixed: kind === 'mixed' || undefined,
        hide: sqSoldOut(v) ? 'Waitlist / sold out' : kind === 'hand' ? 'Hand-building' : tr && isWeekdayDaytime(d1.date, tr[0]) ? 'Weekday daytime' : null});
    }
  }
  return {events, courses};
}

// "7:00 pm", "11am", "6.30pm" -> "19:00"
function to24(s) {
  const m = String(s).match(/(\d{1,2})(?:[.:](\d\d))?\s*(am|pm)/i);
  return m ? `${pad((+m[1] % 12) + (/pm/i.test(m[3]) ? 12 : 0))}:${m[2] || '00'}` : null;
}
// next date (today or later) falling on a weekday number
const nextWeekday = wd => { for (let i = 0; i < 7; i++) { const d = addDays(TODAY, i); if (weekday(d) === wd) return d; } };

async function artspace(S) {
  const html = await S.get('https://artspace.uk/venue/the-island/dance-space/', {text: true});
  const events = [];
  const blocks = html.split(/<div class="hf_listing "/).slice(1);
  if (!blocks.length) throw new Error('no listings on the page');
  for (const b of blocks) {
    const meta = stripTags((b.match(/<p class="meta">([\s\S]*?)<\/p>/) || [])[1] || '');
    const url = (b.match(/class="hf_listing-left" href="([^"]+)"/) || [])[1];
    const price = stripTags((b.match(/hf_listing-date_time">([\s\S]*?)<\/span>/) || [])[1] || '') || null;
    const title = stripTags((b.match(/hf_listing-event_name">([\s\S]*?)<\/div>/) || [])[1] || '');
    const t = to24(meta.split(/–|-/).pop());
    if (!title || !t) continue;
    let d = dayMonth(meta);
    if (d && !d.ok) { S.log(`artspace: weekday doesn't match "${meta}"`); continue; }
    d = d ? d.date : null;
    if (!d) { // weekly class listed by weekday only ("Friday, no class 04/09 & 30/10 – 11:00 am"): next occurrence
      const wm = meta.match(new RegExp(`^${WEEKDAY_RE}\\b`, 'i'));
      if (!wm) continue;
      d = nextWeekday(weekdayNum(wm[1]));
    }
    events.push({title, start: `${d}T${t}`, end: null, venue: 'The Island (Dance Space)', url, price: /£|free/i.test(price || '') ? price : null,
      hide: /with AE Dance/i.test(title) ? 'Same class as AE listing' : null});
  }
  return {events};
}

// all dates in the window falling on weekday wd
const windowDays = wd => { const out = []; for (let d = TODAY; d <= END; d = addDays(d, 1)) if (weekday(d) === wd) out.push(d); return out; };
// page HTML -> trimmed text lines (block-level breaks only, so inline fragments stay joined)
const htmlLines = h => decode(h.replace(/<(script|style)[^>]*>[\s\S]*?<\/\1>/gi, ' ').replace(/<br\s*\/?>|<\/(p|h\d|li|tr)>/gi, '\n').replace(/<[^>]+>/g, ''))
  .split('\n').map(x => x.replace(/\s+/g, ' ').trim()).filter(Boolean);

async function albany(S) {
  const page = 'https://www.albanycentre.org/classes';
  const L = htmlLines(await S.get(page, {text: true}));
  const events = [];
  for (let i = 0; i + 2 < L.length; i++) {
    if (!/^with /i.test(L[i + 1]) || !/^Time:/i.test(L[i + 2])) continue;
    const title = `${L[i]} ${L[i + 1]}`.replace(/\s+/g, ' ');
    const block = L.slice(i + 2, i + 8);
    const time = block.find(x => /^Time:/i.test(x)), priceL = block.find(x => /^Price:/i.test(x)) || '', book = block.find(x => /^Booking Link:/i.test(x)) || '';
    const wm = time.match(new RegExp(`${WEEKDAY_RE}s?\\b`, 'i'));
    if (!wm) { S.log(`albany: no weekday in "${time}"`); continue; }
    const ranges = [...time.matchAll(/(\d{1,2})[:.](\d\d)\s*(?:am|pm)?\s*-\s*(\d{1,2})[:.](\d\d)/gi)].map(m => [`${pad(m[1])}:${m[2]}`, `${pad(m[3])}:${m[4]}`]);
    const pm = priceL.match(/£\s*([\d.]+)\s*drop-?in/i) || priceL.match(/£\s*([\d.]+)/);
    const price = pm && /drop-?in/i.test(priceL) ? '£' + pm[1] : null;
    const lm = book.match(/(?:https?:\/\/)?(?:www\.)?((?:bookwhen\.com|bookaby\.me)\/[\w-]+)/i);
    const url = lm ? 'https://' + lm[1] : page;
    let hide = null;
    if (/hoop|acro jam|chinese pole/i.test(title)) hide = cap(title.match(/hoop|acro jam|chinese pole/i)[0]);
    for (const d of windowDays(weekdayNum(wm[1]))) for (const [a, b] of ranges) events.push({title, start: `${d}T${a}`, end: `${d}T${b}`, venue: 'The Albany Centre', url, price, hide});
  }
  if (!events.length) throw new Error('no classes found');
  return {events};
}

// "MIXED ABILITY SILKS" -> "Mixed Ability Silks"; small words lower-case
const titleCase = s => s.toLowerCase().replace(/(^|[\s(\-–/])([a-z])/g, (m, a, b) => a + b.toUpperCase()).replace(/\s(To|And|Of|The|With|For|A|In|On)(?=\s)/g, (m, w) => ' ' + w.toLowerCase());

async function bendy(S) {
  const page = 'https://thebendystudio.com/timetables-booking/';
  const html = await S.get(page, {text: true});
  const table = (html.match(/<table id="tablepress-1"[\s\S]*?<\/table>/) || [])[0];
  if (!table) throw new Error('timetable table not found');
  const events = [];
  for (const row of table.match(/<tr class="row-\d+">[\s\S]*?<\/tr>/g).slice(1)) {
    const cells = [...row.matchAll(/<td class="column-(\d)">([\s\S]*?)<\/td>/g)].map(m => ({col: +m[1], html: m[2]}));
    const label = stripTags((cells.find(c => c.col === 1) || {html: ''}).html);
    const rowTime = amPmRange(label) || null;
    for (const c of cells.filter(c => c.col >= 2)) {
      const lines = stripTags(c.html).split('\n').map(x => x.trim()).filter(Boolean);
      if (!lines.length) continue;
      let [a, b] = [null, null];
      if (/^\d/.test(lines[0])) {
        const r = amPmRange(lines[0]);
        if (r) [a, b] = r; else a = to24(lines[0]);
        lines.shift();
      } else if (rowTime) [a, b] = rowTime;
      if (!a) { S.log(`bendy: no time for "${lines.join(' ')}"`); continue; }
      const text = lines.join(' ').replace(/\s+/g, ' ');
      const tm = text.match(/^(.*?)\s+WITH\s+(.+)$/i);
      let name = (tm ? tm[1] : text).trim();
      name = name.replace(/\bINT-ADV\b/i, 'Intermediate–Advanced').replace(/\bBEGINNERS-INTERS\b/i, 'Beginners–Intermediate').replace(/\s*\((MIXED ABILITY|BEGINNERS|PROGRESSION)\)/i, ', $1');
      const title = titleCase(name).replace(/&amp;/g, '&') + (tm ? ` (${titleCase(tm[2].trim())})` : '');
      const lm = c.html.match(/href="https?:\/\/(?:www\.)?((?:bookwhen\.com|bookaby\.me)\/[\w-]+)/i);
      const days = windowDays((c.col - 1) % 7); // column 2 = Monday
      const hideM = title.match(/hoop|yoga|pole|open practice/i);
      for (const d of days) events.push({title, start: `${d}T${a}`, end: b ? `${d}T${b}` : null, venue: /^Portishead/i.test(title) ? 'Portishead' : 'The Bendy Studio',
        url: lm ? 'https://' + lm[1] : page, price: null, hide: hideM ? cap(hideM[0]) : null});
    }
  }
  return {events};
}

async function crc(S) {
  const L = htmlLines(await S.get('https://www.cliftonrunningclub.com/crcsessions', {text: true})).map(x => x.replace(/[​ ]/g, '').trim()).filter(Boolean);
  const from = L.findIndex((x, i) => /Times & Location$/.test(x) && /^Monday:?$/i.test(L[i + 1] || ''));
  if (from < 0) throw new Error('"Times & Location" list not found');
  const events = [];
  let wd = -1;
  for (const x of L.slice(from + 1)) {
    if (/^Location$/i.test(x)) break;
    const dm = x.match(new RegExp(`^${WEEKDAY_RE}:?$`, 'i'));
    if (dm) { wd = weekdayNum(dm[1]); continue; }
    const m = x.match(/^([\d:.\-–\s]+(?:am|pm))\s*[-–]\s*(.+)$/i);
    if (!m || wd < 0) continue;
    const r = amPmRange(m[1]); const a = r ? r[0] : to24(m[1]), b = r ? r[1] : null;
    const name = m[2].trim();
    for (const d of windowDays(wd)) {
      const start = `${d}T${a}`, end = b ? `${d}T${b}` : null;
      if (/^CRC Social Run$/i.test(name)) {
        const sat = wd === 6;
        events.push({title: 'CRC Social Run', start, end, venue: sat ? 'Victoria Rooms, Clifton Triangle' : 'Water tower, Clifton Down', url: 'https://www.cliftonrunningclub.com/freesocialruns',
          price: 'Free', note: 'Easy, social pace · varied distances' + (sat ? ' · coffee and pastries after' : '')});
      } else if (/^CRC Run Fitness$/i.test(name)) {
        events.push({title: 'CRC Run Fitness', start, end, venue: 'Water tower, Clifton Down', url: 'https://www.cliftonrunningclub.com/freetaster', price: null,
          note: 'Coached, mixed ability · members (£50/month) or book a taster'});
      } else if (/yoga/i.test(name)) {
        events.push({title: /^yoga$/i.test(name) ? 'Yoga (Clifton Yoga Club)' : name, start, end, venue: 'Clifton Yoga Club', url: '', hide: 'Yoga'});
      } else if (/hiit/i.test(name)) {
        events.push({title: name, start, end, venue: '', url: '', hide: 'HIIT'});
      } else S.log(`crc: unknown session "${name}"`);
    }
  }
  return {events};
}

async function chancecounters(S) {
  const url = 'https://www.chanceandcounters.com/events/769/';
  const L = htmlLines(await S.get(url, {text: true}));
  const text = L.join('\n');
  const body = text.slice(text.indexOf('Social Gaming'), text.indexOf('Next Event') > 0 ? text.indexOf('Next Event') : undefined);
  const every = body.match(new RegExp(`every\\s+${WEEKDAY_RE}`, 'i'));
  if (!every) throw new Error('page no longer says "every <day>" (may have stopped; check)');
  if (/\b(no longer|paused|stopped|ended|discontinued)\b/i.test(body)) throw new Error('page suggests Social Gaming has stopped; check');
  const r = amPmRange((body.match(/Time\s*\n\s*([^\n]+)/) || [])[1] || '') || ['18:00', '23:00'];
  const price = (body.match(/£\s?\d+(?:\.\d\d)?/) || [null])[0];
  // the page's own next date, and any dates it says are off
  const nd = body.match(new RegExp(`Date\\s*\\n\\s*${MONTH_RE}\\s+(\\d{1,2})\\s+(20\\d\\d)`, 'i'));
  const first = nd ? ymdFor(monthNum(nd[1]), +nd[2], nd[3]) : TODAY;
  const off = new Set();
  for (const line of body.split('\n').filter(x => /cancel|no social gaming|closed|not running|skip/i.test(x))) {
    for (const m of line.matchAll(new RegExp(`(\\d{1,2})(?:st|nd|rd|th)?\\s+${MONTH_RE}|${MONTH_RE}\\s+(\\d{1,2})`, 'gi'))) off.add(m[1] ? ymdFor(monthNum(m[2]), +m[1]) : ymdFor(monthNum(m[3]), +m[4]));
  }
  const events = windowDays(weekdayNum(every[1])).filter(d => d >= first && !off.has(d)).map(d => ({
    title: 'Social Gaming', start: `${d}T${r[0]}`, end: `${d}T${r[1]}`, venue: 'Chance & Counters, Gloucester Road', url, price,
    note: 'Board game drop-in · come solo or in a small group and get matched with other players · no booking'}));
  return {events};
}

// Bookwhen agenda pages show ~40 rows; ?start=YYYY-MM-DD moves the window. Page until `until` (or maxPages).
async function bookwhenAgenda(S, base, until, maxPages = 12) {
  const seen = new Map();
  let start = null;
  for (let p = 0; p < maxPages; p++) {
    const rows = bookwhenRows(await S.get(start ? `${base}?start=${start}` : base, {text: true}));
    let added = 0;
    for (const r of rows) if (!seen.has(r.eventId)) { seen.set(r.eventId, r); added++; }
    const last = [...seen.values()].map(r => r.date).sort().pop();
    if (!added || !last || last > until) break;
    start = last; // a page can end part-way through a day: start the next one on that day (duplicates are dropped)
  }
  return [...seen.values()].sort((a, b) => (a.date + a.time).localeCompare(b.date + b.time));
}
const stripEmoji = s => s.replace(/[\p{Extended_Pictographic}\u{1F3FB}-\u{1F3FF}️⃣‍]/gu, '').replace(/\s+/g, ' ').trim();
// "Mon, 2 Nov '26   6pm – 7pm GMT - done" lines on a Bookwhen course page
function bookwhenCourseDates(html) {
  const text = htmlLines(html).join('\n');
  const sec = text.slice(text.indexOf('Course dates'), text.indexOf('Information') > text.indexOf('Course dates') ? text.indexOf('Information') : undefined);
  const out = [];
  for (const m of sec.matchAll(new RegExp(`${WEEKDAY_RE},?\\s+(\\d{1,2})\\s+${MONTH_RE}\\s+'(\\d\\d)\\s+([^\\n]*?)(?:\\s+[A-Z]{3,4})?(\\s+-\\s+done)?$`, 'gim'))) {
    out.push({date: `20${m[4]}-${pad(monthNum(m[3]))}-${pad(m[2])}`, times: amPmRange(m[5]), done: !!m[6]});
  }
  return out;
}

async function ae(S) {
  const base = 'https://bookwhen.com/aedancefitness';
  const rows = await bookwhenAgenda(S, base, END);
  if (!rows.length) throw new Error('no Bookwhen rows');
  const events = [], hidden = [], courses = [], doneCourse = new Set();
  const AE_HIDE = [[/musical theatre/i, 'Musical theatre'], [/\btap\b/i, 'Tap'], [/\bpointe\b/i, 'Pointe'], [/burlesque/i, 'Burlesque'], [/\bheels\b/i, 'Heels'], [/\bsalsa\b/i, 'Salsa'], [/\(int\/adv\)|\(adv\)|advanced/i, 'Int/Adv or advanced']];
  const inWindow = rows.filter(r => r.date >= TODAY && r.date <= END && !(r.date === TODAY && r.time <= NOWHM));
  const parsed = inWindow.map(r => {
    const clean = stripEmoji(r.text).replace(/\s*\/\s*TERM\s*\d*\s*$/i, '').trim();
    const [, title, venue] = clean.match(/^(.*?)\s+-\s*(.+)$/) || [null, clean, ''];
    return {...r, clean, title: title.replace(/^Course:\s*/i, '').trim(), venue: venue.trim(), course: /\bcourse\b|^Course:/i.test(clean)};
  });
  await mapLimit(parsed, 4, async r => {
    const start = `${r.date}T${r.time}`;
    if (r.course) {
      const html = await S.get(`${base}/e/${r.eventId}`, {text: true});
      const dates = bookwhenCourseDates(html);
      if (dates.some(d => d.done)) { r.hiddenReason = 'Multi-week course already under way'; return; }
      if (dates[0] && dates[0].date !== r.date) return; // a later session of a course that starts in the window
      const tk = bookwhenTickets(html)[0] || {};
      const tr = dates[0] && dates[0].times;
      r.courseItem = {title: r.title, start: r.date, last: dates.length ? dates[dates.length - 1].date : r.date, venue: r.venue, price: tk.price || null,
        places: tk.attrs && tk.attrs.available_spaces > 0 ? placesLeft(tk.attrs.available_spaces) : null, url: `${base}/e/${r.eventId}`,
        when: `${WEEKDAYS[weekday(r.date)]}s ${tr ? timeRange(tr[0], tr[1]) : timeRange(r.time, addMin(r.time, 60))}, ${dates.length || '?'} weeks to ${shortDate(dates.length ? dates[dates.length - 1].date : r.date)}`,
        hide: tk.full ? 'Waitlist / sold out' : null};
      return;
    }
    const keepFloorwork = /contemporary floorwork/i.test(r.title);
    const rule = keepFloorwork ? null : AE_HIDE.find(([re]) => re.test(r.title));
    if (rule || commonHide(r.title)) { r.event = {title: r.title, start, end: `${r.date}T${addMin(r.time, 60)}`, venue: r.venue, url: base, price: null, hide: rule ? rule[1] : null}; return; }
    const tickets = bookwhenTickets(await S.get(`${base}/e/${r.eventId}`, {text: true}));
    const tk = tickets.find(t => /individual class booking/i.test(t.title)) || tickets[0];
    if (!tk) { S.log(`ae: no tickets on ${r.eventId}`); return; }
    r.event = {title: r.title, start, end: `${r.date}T${addMin(r.time, 60)}`, venue: r.venue, url: base, price: tk.price, hide: tk.full ? 'Waitlist / sold out' : null};
  });
  for (const r of parsed) {
    if (r.hiddenReason) {
      if (!doneCourse.has(r.clean)) hidden.push({title: r.clean, source: 'ae', start: `${r.date}T${r.time}`, reason: r.hiddenReason});
      doneCourse.add(r.clean);
    } else if (r.courseItem) courses.push(r.courseItem);
    else if (r.event) events.push(r.event);
  }
  const notes = courses.some(c => !c.hide) ? [] : [{source: 'ae', text: "AE Dance + Fitness hasn't listed next term's courses yet. Their current 7-week Total Beginner courses are under way.", url: base}];
  return {events, hidden, courses, notes, until: lastDate(events, courses) || undefined};
}

async function haven(S) {
  // the Arketa schedule widget's own JSON API (app.arketa.co/iframe/thehaven/schedule)
  const api = 'https://widget-api-tkaeguucxq-uc.a.run.app/YsHfq1usm8bWLzY0Vuc04nghc5v2/schedule';
  const j = await S.get(`${api}?startDateTime=${TODAY}T00%3A00%3A00.000Z&endDateTime=${END}T23%3A59%3A59.000Z&timezone=Europe%2FLondon`);
  const classes = (j.data && j.data.classes) || [];
  if (!classes.length) throw new Error('no classes in the schedule');
  const events = [];
  for (const c of classes) {
    if (c.canceled || c.display !== 'public' || c.location_type === 'livestream') continue;
    const t = new Date(c.start_time * 1000);
    const d = londonYMD(t), hm = londonHM(t);
    const parts = c.name.split('|').map(x => x.replace(/\s+/g, ' ').trim()).filter(Boolean);
    const title = parts[0], rest = parts.slice(1);
    const note = [...rest, c.hostName ? `with ${c.hostName.trim()}` : null].filter(Boolean).join(' · ') || undefined;
    const full = c.isWaitlistFull || (c.max_capacity > 0 && c.total_booked >= c.max_capacity) || c.waitlistLength > 0 || (!c.isBookable && c.unavailableReason);
    let hide = commonHide(c.name);
    if (!hide && /gentle/i.test(c.name) && !/yin yoga|pilates|reformer/i.test(title)) hide = 'Gentle';
    if (!hide && /dessert|cheese|coffee|brunch|supper|table for/i.test(title)) hide = 'Food event';
    if (!hide && full) hide = 'Waitlist / sold out';
    events.push({title, start: `${d}T${hm}`, end: `${d}T${addMin(hm, c.duration || 60)}`, venue: 'The Haven', url: 'https://www.thehavenwellness.co.uk/classes', price: null, note, hide});
  }
  return {events};
}

// the JSON array/object that starts right after `key` in a page (bracket-matched, string-aware)
function jsonAfter(text, key) {
  const i = text.indexOf(key); if (i < 0) return null;
  let k = i + key.length; const open = text[k], close = open === '[' ? ']' : open === '{' ? '}' : null; if (!close) return null;
  let depth = 0, inStr = false;
  for (let j = k; j < text.length; j++) {
    const ch = text[j];
    if (inStr) { if (ch === '\\') j++; else if (ch === '"') inStr = false; continue; }
    if (ch === '"') inStr = true; else if (ch === open) depth++; else if (ch === close && --depth === 0) { try { return JSON.parse(text.slice(k, j + 1)); } catch { return null; } }
  }
  return null;
}

async function craftfolks(S) {
  const site = 'https://www.craftfolks.co.uk';
  const list = await S.get(`${site}/whatson`, {text: true});
  const slugs = [...new Set([...list.matchAll(/craftfolks\.co\.uk\/product-page\/([a-z0-9-]+)/g)].map(m => m[1]))];
  if (!slugs.length) throw new Error('no product links on /whatson');
  const venue = 'Craft/Folks, Portland Square';
  const events = [], courses = [];
  await mapLimit(slugs, 3, async slug => {
    const url = `${site}/product-page/${slug}`;
    const html = await S.get(url, {text: true});
    const ldm = html.match(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/);
    if (!ldm) { S.log(`craftfolks: no product data on ${slug}`); return; }
    const ld = JSON.parse(ldm[1]);
    const name = decode(ld.name).replace(/\s+/g, ' ').trim();
    if (/gift ?card|voucher/i.test(name)) return;
    const desc = ld.description || '';
    const field = k => ((desc.match(new RegExp(`(?:^|\\n)${k}\\s*\\n([\\s\\S]*?)(?:\\n\\s*\\n|$)`)) || [])[1] || '').replace(/\s+/g, ' ').trim();
    const when = field('When'), priceTxt = field('Price');
    const price = (priceTxt.match(/£\s?\d+(?:\.\d\d)?/) || [])[0] || (ld.offers && ld.offers.price ? money(Math.round(+ld.offers.price * 100)) : null);
    const soldOut = ld.offers && /OutOfStock|SoldOut/i.test(ld.offers.availability || '');
    const title = name.replace(new RegExp(`\\s*-\\s*(\\d{1,2}(?:st|nd|rd|th)?\\b.*|${MONTH_RE}\\b.*)$`, 'i'), '').trim();
    const tr = amPmRange(when) || ((m => m && [`${pad(m[1])}:${m[2]}`, `${pad(m[3])}:${m[4]}`])(when.match(/(\d{1,2})[:.](\d\d)\s*(?:to|-|–)\s*(\d{1,2})[:.](\d\d)/)));
    const isClay = /ceramic|clay|pottery/i.test(name);
    const handOnly = isClay && clayKind(name + ' ' + desc) !== 'throwing' && clayKind(name + ' ' + desc) !== 'mixed';
    const baseHide = soldOut ? 'Waitlist / sold out' : handOnly ? 'Hand-building' : null;
    if (/open studio/i.test(name)) {
      // dates are dropdown choices; each choice has its own stock
      const opts = jsonAfter(html, '"options":') || [], items = jsonAfter(html, '"productItems":') || [];
      const dateOpt = opts.find(o => /date/i.test(o.title));
      for (const sel of (dateOpt ? dateOpt.selections : [])) {
        const dm = dayMonth(sel.value); if (!dm || !tr) continue;
        const it = items.find(x => (x.optionsSelections || []).includes(sel.id));
        const out = it && it.isTrackingInventory && it.inventory && (it.inventory.status === 'out_of_stock' || it.inventory.quantity === 0);
        events.push({title: name, start: `${dm.date}T${tr[0]}`, end: `${dm.date}T${tr[1]}`, venue, url, price,
          note: 'Bring a project · machines and overlockers · all levels · community rate £15', hide: out ? 'Waitlist / sold out' : baseHide});
      }
      return;
    }
    // dates: "12th & 13th December", "Tuesday evenings 12th, 19th & 26th January", "Saturday, 27th February"
    const src = new RegExp(`\\d{1,2}(?:st|nd|rd|th)?\\s+${MONTH_RE}`, 'i').test(when) ? when : name;
    const dm = src.match(new RegExp(`((?:\\d{1,2}(?:st|nd|rd|th)?(?:\\s*,\\s*|\\s*&\\s*|\\s+and\\s+)?)+)\\s+${MONTH_RE}`, 'i'));
    if (!dm) { S.log(`craftfolks: no dates for "${name}"`); return; }
    const days = [...dm[1].matchAll(/\d{1,2}/g)].map(x => ymdFor(monthNum(dm[2]), +x[0])).sort();
    const wdm = src.match(new RegExp(`^\\s*${WEEKDAY_RE}\\b`, 'i'));
    if (wdm && weekday(days[0]) !== weekdayNum(wdm[1])) { S.log(`craftfolks: skipped "${name}" (weekday doesn't match date)`); return; }
    if (!tr && days.length < 2) { S.log(`craftfolks: no time for "${name}"`); return; }
    const intro = (field('Experience') || '').toLowerCase();
    if (days.length === 1) {
      events.push({title, start: `${days[0]}T${tr[0]}`, end: `${days[0]}T${tr[1]}`, venue, url, price, hide: baseHide});
    } else if (days.length === 2 && days[0] <= END && tr) {
      events.push({title, start: `${days[0]}T${tr[0]}`, end: `${days[0]}T${tr[1]}`, venue, url, price, hide: baseHide,
        note: `Two-day workshop: ${shortDate(days[0])} and ${shortDate(days[1])}, ${timeRange(tr[0], tr[1])}`});
    } else {
      const sameWd = days.every(d => weekday(d) === weekday(days[0]));
      const dayList = days.length === 2 ? `${+days[0].slice(8)} & ${shortDate(days[1])}` : `${days.slice(0, -1).map(d => +d.slice(8)).join(', ')} & ${shortDate(days[days.length - 1])}`;
      const lead = days.length === 2 && !sameWd ? 'Weekend workshop' : `${WEEKDAYS[weekday(days[0])]}s`;
      courses.push({title, start: days[0], last: days[days.length - 1], venue: 'Craft/Folks', price, places: null, url,
        when: `${lead}${lead.startsWith('Weekend') ? ',' : ''} ${dayList}${tr ? ', ' + timeRange(tr[0], tr[1]) : ''}${/absolute beginner/.test(intro) ? ' · absolute beginners' : ''}`,
        hide: baseHide || (tr && isWeekdayDaytime(days[0], tr[0]) ? 'Weekday daytime' : null)});
    }
  });
  return {events, courses};
}

async function wildclay(S) {
  // the Events Calendar widget's public JSON (plugin.eventscalendar.co iframe on /potteryworkshops)
  const j = await S.get('https://inffuse.eventscalendar.co/api/v0.1/projects/proj_UUeCbBargNMeirQacL1HK/data/public/events?user=user_bEVpQ5O6Zg41rBOBG8pjr&app=calendar');
  const list = Array.isArray(j.value) ? j.value : [];
  if (!list.length) throw new Error('no events in the calendar data');
  const events = [];
  for (const e of list) {
    const title = e.title.replace(/\s*\/\s*/g, ' / ').replace(/\s*&\s*/g, ' & ').replace(/\s+/g, ' ').trim();
    const a = `${pad(e.startHour)}:${pad(e.startMinutes || 0)}`, b = e.endHour != null ? `${pad(e.endHour)}:${pad(e.endMinutes || 0)}` : null;
    let dates = [e.startDate];
    if (e.repeat && e.repeat.period === 'week' && e.repeat.week && Array.isArray(e.repeat.week.days)) {
      dates = [];
      for (const wd of e.repeat.week.days) for (const d of windowDays(wd)) if (d >= e.startDate && (!e.repeat.until || d <= e.repeat.until)) dates.push(d);
    }
    const wheel = /wheel throwing workshop/i.test(title);
    for (const d of dates) {
      if (d < TODAY || d > END) continue;
      events.push({title, start: `${d}T${a}`, end: b ? `${d}T${b}` : null, venue: 'Wild Clay Studios', url: 'https://www.wildclaystudios.com/potteryworkshops',
        price: wheel ? '£55' : null, hide: wheel ? null : (commonHide(title) || 'Hand-building')});
    }
  }
  // "listed to": the calendar's last dated event
  return {events, until: list.filter(e => !e.repeat).map(e => e.startDate).sort().pop()};
}

async function potstop(S) {
  // holding page (served with HTTP 503 while the new site is built)
  const L = htmlLines(await S.get('https://potstop-pottery.co.uk/', {text: true, anyStatus: true}));
  const text = L.join('\n');
  if (!/coming soon|being created/i.test(text)) throw new Error('holding page has changed: check for a timetable');
  const email = (text.match(/[\w.+-]+@[\w-]+\.[\w.]+/) || ['potstop@hotmail.co.uk'])[0];
  if (/term/i.test(text) && /\d{1,2}(st|nd|rd|th)? \w+ to/i.test(text)) S.log('potstop: holding page now lists term dates and class times; consider building courses from it');
  return {events: [], courses: [], allowEmpty: true, until: `website being rebuilt, bookings by email (${email})`};
}

// "15th Feb", "22nd March 2027", "11 March 2027" -> YYYY-MM-DD (year from the text, else the next one)
function dmy(s, fallbackYear) {
  const m = String(s).match(new RegExp(`(\\d{1,2})(?:st|nd|rd|th)?\\s+${MONTH_RE}(?:\\s+(20\\d\\d))?`, 'i'));
  return m ? (m[3] || fallbackYear ? `${m[3] || fallbackYear}-${pad(monthNum(m[2]))}-${pad(m[1])}` : ymdFor(monthNum(m[2]), +m[1])) : null;
}

async function commpottery(S) {
  const base = 'https://www.thecommunitypottery.co.uk/collections/classes-and-workshops';
  const venue = "The Community Pottery, St Anne's House";
  const products = (await S.get(`${base}/products.json`)).products || [];
  if (!products.length) throw new Error('no products');
  const courses = [];
  for (const p of products) {
    if (!/course/i.test(p.product_type || '') && !(p.tags || []).includes('courses')) continue;
    const text = stripTags(p.body_html).replace(/\s+/g, ' ');
    const available = (p.variants || []).some(v => v.available);
    const kind = clayKind(p.title + ' ' + text.slice(0, 400));
    const yr = (text.match(/\b(20\d\d)\b/) || p.title.match(/\b(20\d\d)\b/) || [])[1];
    const wm = text.match(new RegExp(`When:\\s*${WEEKDAY_RE}\\w*\\s+(?:evenings?|mornings?|afternoons?)?,?\\s*(.+?)(?:Duration:|Materials:|$)`, 'i'));
    let c = null;
    if (wm) {
      // weekly course: "Monday evenings, 15th Feb to 22nd March 2027 6:00pm-9:00pm"
      const range = wm[2];
      const [d1s, d2s] = range.split(/\s+(?:to|-|–)\s+(?=\d)/);
      const end = dmy(d2s, yr), start = dmy(d1s, (end || '').slice(0, 4) || yr);
      const tr = amPmRange(range);
      if (!start || !end) { S.log(`commpottery: no dates in "${p.title}"`); continue; }
      const wd = WEEKDAYS[weekdayNum(wm[1])] || WEEKDAYS[weekday(start)];
      const slot = (p.title.match(/-\s*(\w+ (?:Evenings?|Mornings?|Afternoons?))\s*-/i) || [])[1];
      const name = p.title.replace(/^\d+-Week Pottery Course:\s*/i, '').split(/\s+-\s+/)[0].trim();
      c = {title: slot ? `${name} (${slot.toLowerCase().replace(/^./, x => x.toUpperCase())})` : name, start, last: end,
        when: `${wd}s${tr ? ' ' + timeRange(tr[0], tr[1]) : ''}, ${shortDate(start)} to ${shortDate(end)}`};
    } else {
      // dated workshop sessions: "Thursday 11 March 2027, 6–9pm ... Thursday 25 March 2027, 6–9pm"
      const ds = [...text.matchAll(new RegExp(`${WEEKDAY_RE}\\w*\\s+(\\d{1,2}(?:st|nd|rd|th)?\\s+${MONTH_RE}(?:\\s+20\\d\\d)?),?\\s*([^.]*?(?:am|pm))`, 'gi'))];
      if (!ds.length) { S.log(`commpottery: no dates in "${p.title}"`); continue; }
      const dates = ds.map(m => dmy(m[2], yr)), tr = amPmRange(ds[0][4]);
      const wd = WEEKDAYS[weekday(dates[0])];
      const sameWd = dates.every(d => weekday(d) === weekday(dates[0]));
      const lead = dates.length === 2 ? (sameWd ? `Two ${wd}s` : 'Two days') : dates.length > 2 ? `${wd}s` : wd;
      c = {title: p.title.replace(/\s+/g, ' ').trim().replace(/^([A-Z\s#\d]+)$/, t => titleCase(t).replace(/#\s*/, '#')), start: dates[0], last: dates[dates.length - 1],
        when: `${lead}, ${dates.length > 1 ? dates.slice(0, -1).map(d => +d.slice(8)).join(', ') + ' & ' : ''}${shortDate(dates[dates.length - 1])}${tr ? ', ' + timeRange(tr[0], tr[1]) : ''}`};
    }
    courses.push({...c, venue, price: null, places: null, url: base, mixed: kind === 'mixed' || undefined,
      hide: !available ? 'Waitlist / sold out' : kind === 'hand' ? 'Hand-building' : null});
  }
  return {courses, until: 'only multi-week courses and private sessions'};
}

async function rwa(S) {
  const coll = 'https://www.rwa.org.uk/collections/drawing-school-course';
  const products = ((await S.get(`${coll}/products.json`)).products || []).filter(p => /^untutored-life-drawing-featuring-portrait-club/.test(p.handle));
  if (!products.length) throw new Error('Untutored Life Drawing products not found');
  const venue = "RWA, Queen's Road, Clifton";
  const events = [], courses = [], seen = new Set();
  let last = null;
  for (const p of products) {
    const text = stripTags(p.body_html).replace(/\s+/g, ' ');
    const st = text.match(new RegExp(`Starts\\s+${WEEKDAY_RE}\\w*\\s+(\\d{1,2}\\s+${MONTH_RE}\\s+20\\d\\d)`, 'i'));
    if (!st) { S.log(`rwa: no start date in ${p.handle}`); continue; }
    const start = dmy(st[2]), weeks = +((text.match(/all\s+(\d+)\s+weeks/i) || text.match(/(\d+)\s+weeks/i) || [])[1] || 10);
    const tr = amPmRange(text) || ['18:30', '20:30'];
    const skip = new Set([...text.matchAll(new RegExp(`no (?:untutored life drawing )?session[^.]*?${WEEKDAY_RE}\\w*\\s+(\\d{1,2}\\s+${MONTH_RE}(?:\\s+20\\d\\d)?)`, 'gi'))].map(m => dmy(m[2], start.slice(0, 4))));
    const sessions = [];
    for (let d = start; sessions.length < weeks; d = addDays(d, 7)) if (!skip.has(d)) sessions.push(d);
    const termEnd = sessions[sessions.length - 1];
    if (termEnd > (last || '')) last = termEnd;
    const drop = (text.match(/£\s?(\d+(?:\.\d\d)?) to attend on an ad hoc basis/i) || [])[1];
    const block = (text.match(/BLOCK BOOK\s*:?\s*£\s?(\d+(?:\.\d\d)?)/i) || [])[1];
    const available = (p.variants || []).some(v => v.available);
    const isDropIn = /drop-in/.test(p.handle);
    if (isDropIn) {
      for (const d of sessions) if (!seen.has(d)) {
        seen.add(d);
        events.push({title: 'Untutored Life Drawing featuring Portrait Club', start: `${d}T${tr[0]}`, end: `${d}T${tr[1]}`, venue, url: `${coll}/products/${p.handle}`,
          price: drop ? `£${drop}` : '£16', note: 'Untutored, live model · drop in and pay on the night · basic materials provided'});
      }
    } else {
      const m = +start.slice(5, 7), term = m <= 3 ? 'spring' : m <= 7 ? 'summer' : 'autumn';
      courses.push({title: `Untutored Life Drawing featuring Portrait Club (${term} term)`, start, last: termEnd, venue, places: null, url: `${coll}/products/${p.handle}`,
        price: block ? `£${block}` : null, hide: available ? null : 'Waitlist / sold out',
        when: `${WEEKDAYS[weekday(start)]}s ${timeRange(tr[0], tr[1])}, ${weeks} weeks to ${shortDate(termEnd)}${skip.size ? ` (no session ${[...skip].map(shortDate).join(', ')})` : ''}${drop ? ` · or £${drop} drop-in on the night` : ''}`});
    }
  }
  return {events, courses, allowEmpty: true, until: last || undefined};
}

// ---- Eventbrite (official API; needs EVENTBRITE_TOKEN, a private token from the user's Eventbrite account) ----
async function eventbriteDates(S, eventId) {
  const api = 'https://www.eventbriteapi.com/v3';
  const get = async path => {
    const r = await fetch(api + path, {headers: {Authorization: `Bearer ${process.env.EVENTBRITE_TOKEN}`, Accept: 'application/json'}});
    if (!r.ok) throw new Error(`Eventbrite API HTTP ${r.status} for ${path.split('?')[0]}`);
    const body = await r.text();
    if (process.env.DUMP) { fs.mkdirSync(process.env.DUMP, {recursive: true}); fs.writeFileSync(`${process.env.DUMP}/eventbrite-${path.replace(/[^\w.-]+/g, '_').slice(0, 120)}`, body); }
    return JSON.parse(body);
  };
  const ev = await get(`/events/${eventId}/?expand=ticket_availability,venue`);
  let dates = [ev];
  const seriesId = ev.is_series_parent ? ev.id : ev.series_id;
  if (seriesId) {
    dates = [];
    let cont = null;
    for (let i = 0; i < 10; i++) {
      const page = await get(`/series/${seriesId}/events/?time_filter=current_future&expand=ticket_availability,venue${cont ? `&continuation=${cont}` : ''}`);
      dates.push(...(page.events || []));
      if (!page.pagination || !page.pagination.has_more_items) break;
      cont = page.pagination.continuation;
    }
  }
  // price incl. fees, from the first date that has tickets on sale ("General Admission" total)
  let price = null;
  const sample = dates.find(d => d.ticket_availability && d.ticket_availability.has_available_tickets);
  if (sample) {
    const tc = await get(`/events/${sample.id}/ticket_classes/`);
    const t = (tc.ticket_classes || []).find(t => /general/i.test(t.name)) || (tc.ticket_classes || [])[0];
    if (t && t.free) price = 'Free';
    else if (t && t.cost) price = money(t.cost.value + (t.fee ? t.fee.value : 0));
  }
  // the long description (special sessions are usually announced there)
  let description = '';
  try { description = stripTags((await get(`/events/${eventId}/description/`)).description || ''); } catch (e) { S.log(`eventbrite: no description for ${eventId}`); }
  return {parent: ev, price, description, dates: dates.filter(d => d.status !== 'canceled' && d.status !== 'draft').map(d => ({
    date: d.start.local.slice(0, 10), start: d.start.local.slice(11, 16), end: d.end && d.end.local.slice(0, 10) === d.start.local.slice(0, 10) ? d.end.local.slice(11, 16) : null,
    full: !!(d.ticket_availability && (d.ticket_availability.is_sold_out || d.ticket_availability.has_available_tickets === false)),
    free: d.is_free, name: d.name && d.name.text, venue: d.venue && d.venue.name}))};
}

async function lifedrawing(S) {
  const url = 'https://www.eventbrite.co.uk/e/life-drawing-in-bristol-tickets-1362812842899';
  const {dates, price, description} = await eventbriteDates(S, '1362812842899');
  // sentences in the description that announce a special session on a given date, e.g. "Thursday 17th December is our Christmas party ..."
  const special = {};
  for (const sentence of description.split(/(?<=[.!?])\s+|\n+/)) {
    if (!/christmas|party|special|festive|costume|theme/i.test(sentence)) continue;
    for (const d of dates) {
      const day = +d.date.slice(8), mon = MONTHS[+d.date.slice(5, 7) - 1];
      if (new RegExp(`\\b${day}(?:st|nd|rd|th)?\\s+(?:of\\s+)?${mon.slice(0, 3)}|${mon.slice(0, 3)}\\w*\\s+${day}(?:st|nd|rd|th)?\\b`, 'i').test(sentence)) special[d.date] = sentence.trim().replace(/\s+/g, ' ').slice(0, 140);
    }
  }
  const events = dates.map(d => ({title: 'Life Drawing in Bristol', start: `${d.date}T${d.start}`, end: d.end ? `${d.date}T${d.end}` : null, venue: 'Hamilton House, Stokes Croft', url,
    price: d.free ? 'Free' : price, note: special[d.date] ? `${special[d.date]} · untutored, live model` : 'Untutored, live model · all abilities · materials provided',
    hide: d.full ? 'Waitlist / sold out' : null}));
  // monthly portrait sessions at the Whitmore Tap (often between series)
  try {
    const p = await eventbriteDates(S, '1980567768511');
    for (const d of p.dates) events.push({title: 'Portrait Life Drawing', start: `${d.date}T${d.start}`, end: d.end ? `${d.date}T${d.end}` : null, venue: 'The Whitmore Tap, Whiteladies Road',
      url: 'https://www.eventbrite.co.uk/e/portrait-life-drawing-in-bristol-tickets-1980567768511', price: d.free ? 'Free' : p.price, note: 'Portrait session · live model', hide: d.full ? 'Waitlist / sold out' : null});
  } catch (e) { S.log(`lifedrawing: Whitmore Tap series not read (${e.message})`); }
  return {events, allowEmpty: true};
}

async function drawingclub(S) {
  const url = 'https://www.eventbrite.co.uk/e/weekly-drawing-club-bristol-free-central-tickets-1013863301427';
  const {dates} = await eventbriteDates(S, '1013863301427');
  return {allowEmpty: true, events: dates.map(d => ({title: 'Weekly Drawing Club Bristol', start: `${d.date}T${d.start}`, end: d.end ? `${d.date}T${d.end}` : null,
    venue: "The Robin Hood, St Michael's Hill", url, price: 'Free', note: 'Chat and draw, upstairs in the pub · free · bring your own materials', hide: d.full ? 'Waitlist / sold out' : null}))};
}

const SOURCES = {bpw, terra, mudworks, artspace, albany, bendy, crc, chancecounters, ae, haven, craftfolks, wildclay, potstop, commpottery, rwa,
  // Eventbrite sources run only once the token secret exists; until then they keep their current items
  ...(process.env.EVENTBRITE_TOKEN ? {lifedrawing, drawingclub} : {})};

const ORDER = ['ae', 'artspace', 'albany', 'bendy', 'haven', 'crc', 'lifedrawing', 'rwa', 'drawingclub', 'arnolfini', 'chancecounters', 'knitclub', 'craftfolks', 'fishponds', 'wildclay', 'bpw', 'terra', 'mudworks', 'potstop', 'commpottery'];
const WEEKLY = ['albany', 'bendy', 'crc', 'chancecounters'];

// MANUAL=<file>: items read by hand (the cloud task that browses Headfirst and Bookeo), as
// {"<source id>": {"events":[{title,start,end,venue,url,price,note?,full?,hide?}], "courses":[{title,start,when,venue,price,places,url,mixed?,full?,hide?}], "until"?: "..."}}.
// They go through the same hide rules, tags and beginner flags as scraped items. Run with ONLY=<those ids>.
if (process.env.MANUAL) {
  const manual = JSON.parse(fs.readFileSync(process.env.MANUAL, 'utf8'));
  for (const [id, m] of Object.entries(manual)) {
    if (!ORDER.includes(id)) throw new Error(`MANUAL: unknown source "${id}"`);
    SOURCES[id] = async () => ({
      allowEmpty: true, until: m.until,
      events: (m.events || []).map(e => ({...e, hide: e.hide || (e.full ? 'Waitlist / sold out' : POTTERY.includes(id) && clayKind(e.title) === 'hand' ? 'Hand-building' : null)})),
      courses: (m.courses || []).map(c => ({...c, mixed: c.mixed || (POTTERY.includes(id) && clayKind(c.title) === 'mixed') || undefined,
        hide: c.hide || (c.full ? 'Waitlist / sold out' : POTTERY.includes(id) && clayKind(c.title) === 'hand' ? 'Hand-building' : null)})),
    });
  }
}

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
const lastDate = (evs, cs) => [...evs.filter(e => !e.hide && e.start.slice(0, 10) >= TODAY && e.start.slice(0, 10) <= END).map(e => e.start.slice(0, 10)),
  ...cs.filter(c => !c.hide && c.start >= TODAY && c.start <= COURSE_END).map(c => c.last || c.start)].sort().pop() || null;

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
      get: async (url, {text = false, anyStatus = false} = {}) => {
        const res = await fetch(url, {headers: {'Accept': text ? 'text/html,*/*' : 'application/json,*/*'}});
        if (!res.ok && !anyStatus) throw new Error(`HTTP ${res.status} for ${url}`);
        const body = await res.text();
        if (process.env.DUMP) { // testing: keep raw responses
          fs.mkdirSync(process.env.DUMP, {recursive: true});
          fs.writeFileSync(`${process.env.DUMP}/${id}-${url.replace(/^https?:\/\//, '').replace(/[^\w.-]+/g, '_').slice(0, 150)}`, body);
        }
        return text ? body : JSON.parse(body);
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

  // cross-source: Artspace lists AE's "Commercial (Beginners)" class at The Island; keep only the AE listing
  if (fresh.artspace) {
    const aeStarts = new Set(all.ae.events.filter(e => /commercial \(beginners\)/i.test(e.title)).map(e => e.start));
    const dup = all.artspace.events.filter(e => /^commercial \(beginners\)$/i.test(e.title) && aeStarts.has(e.start));
    all.artspace.events = all.artspace.events.filter(e => !dup.includes(e));
    all.artspace.hidden.push(...dup.map(e => ({title: e.title, source: 'artspace', start: e.start, reason: 'Same class as AE listing'})));
  }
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
