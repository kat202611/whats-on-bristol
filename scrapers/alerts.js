// Opens a GitHub issue when a venue/source can't be read (likely a layout change),
// and closes it again once that source works. GitHub emails the repo owner about new issues.
// Usage: node scrapers/alerts.js <kind: sauna|listings> <report file> <step outcome>
const fs = require('fs');
const [,, KIND, REPORT, OUTCOME] = process.argv;
const REPO = process.env.GITHUB_REPOSITORY, TOKEN = process.env.GH_TOKEN;
const RUN = `${process.env.GITHUB_SERVER_URL}/${REPO}/actions/runs/${process.env.GITHUB_RUN_ID}`;
const LABEL = 'source-broken';
const today = new Date().toLocaleDateString('en-GB', {timeZone: 'Europe/London', day: 'numeric', month: 'short', year: 'numeric'});

async function api(path, method = 'GET', body) {
  const r = await fetch(`https://api.github.com/repos/${REPO}${path}`, {
    method, body: body && JSON.stringify(body),
    headers: {Authorization: `Bearer ${TOKEN}`, Accept: 'application/vnd.github+json', 'User-Agent': 'wob-alerts'},
  });
  if (!r.ok && r.status !== 422) throw new Error(`${method} ${path}: ${r.status} ${await r.text()}`);
  return r.status === 204 ? null : r.json();
}

function names() {
  try {
    if (KIND === 'sauna') return Object.fromEntries(JSON.parse(fs.readFileSync('site/sauna.json', 'utf8')).venues.map(v => [v.id, v.name + (v.area ? ` (${v.area})` : '')]));
    return Object.fromEntries(JSON.parse(fs.readFileSync('site/data.json', 'utf8')).sources.map(s => [s.id, s.name]));
  } catch { return {}; }
}

(async () => {
  await api('/labels', 'POST', {name: LABEL, color: 'd93f0b', description: 'A scraper could not read a venue/source'});
  const open = await api(`/issues?state=open&labels=${LABEL}&per_page=100`);
  const titleFor = id => `[${KIND}] ${id}: couldn't read the site`;
  const N = names();

  let report = null;
  try { const lines = fs.readFileSync(REPORT, 'utf8').trim().split('\n'); report = JSON.parse(lines[lines.length - 1]); } catch {}

  if (!report) {
    // The whole scraper crashed: one issue for the run.
    const t = `[${KIND}] the whole refresh failed`;
    if (!open.some(i => i.title === t)) await api('/issues', 'POST', {title: t, labels: [LABEL], body:
      `The ${KIND} refresh crashed on ${today} (step outcome: ${OUTCOME}). Nothing was changed, so the site still shows the previous data.\n\nRun log: ${RUN}\n\nTo fix: in the What's on Bristol project, ask Claude to "fix the ${KIND} refresh" and paste this link.`});
    console.log('opened/kept whole-run issue');
    return;
  }
  // A clean run closes any whole-run issue.
  for (const i of open.filter(i => i.title === `[${KIND}] the whole refresh failed`))
    await api(`/issues/${i.number}`, 'PATCH', {state: 'closed', state_reason: 'completed'});

  const failed = new Set(report.failed || []);
  for (const id of failed) {
    const err = (report.errors || {})[id] || 'no detail';
    const existing = open.find(i => i.title === titleFor(id));
    if (existing) { console.log('still broken:', id); continue; }
    await api('/issues', 'POST', {title: titleFor(id), labels: [LABEL], body:
      `**${N[id] || id}** couldn't be read on ${today}. The site has probably changed its layout or booking system.\n\nError: \`${err.replace(/`/g, "'")}\`\n\nUntil it's fixed, the page keeps showing that source's previous ${KIND === 'sauna' ? 'future slots' : 'sessions'}. This issue closes itself once a refresh reads it again.\n\nRun log: ${RUN}\n\nTo fix: in the What's on Bristol project, ask Claude to "fix the ${id} scraper" and paste this link.`});
    console.log('opened issue:', id);
  }
  for (const i of open) {
    const m = i.title.match(new RegExp(`^\\[${KIND}\\] (\\S+): couldn't read the site$`));
    if (m && !failed.has(m[1])) {
      await api(`/issues/${i.number}/comments`, 'POST', {body: `Working again as of ${today}. ${RUN}`});
      await api(`/issues/${i.number}`, 'PATCH', {state: 'closed', state_reason: 'completed'});
      console.log('closed issue:', m[1]);
    }
  }
})().catch(e => { console.error(e); process.exit(1); });
