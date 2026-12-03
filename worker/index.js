// What's on Bristol: the site's mini-server (Cloudflare Worker).
// - Serves the site only under a secret path: https://<worker>/<SITE_KEY>/
// - POST api/recheck starts the sauna refresh on GitHub, at most once per
//   COOLDOWN_MIN minutes and MAX_PER_DAY times a day, so the venues' sites
//   never get more than a trickle of traffic however often the button is pressed.
// - GET api/status says whether the latest sauna refresh has finished.
// Secrets (set by the deploy workflow): SITE_KEY, GH_TOKEN.

const WORKFLOW = 'sauna.yml';
const ACTIVE = ['queued', 'in_progress', 'waiting', 'requested', 'pending'];

const json = (obj, status = 200) =>
  new Response(JSON.stringify(obj), {status, headers: {'content-type': 'application/json', 'cache-control': 'no-store'}});

async function gh(env, path, init = {}) {
  return fetch(`https://api.github.com/repos/${env.GH_REPO}${path}`, {
    ...init,
    headers: {
      'Authorization': `Bearer ${env.GH_TOKEN}`,
      'Accept': 'application/vnd.github+json',
      'X-GitHub-Api-Version': '2022-11-28',
      'User-Agent': 'whats-on-bristol-worker',
      ...(init.headers || {}),
    },
  });
}

async function recentRuns(env) {
  const r = await gh(env, `/actions/workflows/${WORKFLOW}/runs?per_page=20`);
  if (!r.ok) throw new Error('GitHub ' + r.status);
  return (await r.json()).workflow_runs || [];
}

async function recheck(env) {
  const cooldown = +(env.COOLDOWN_MIN || 30), maxPerDay = +(env.MAX_PER_DAY || 8);
  let runs;
  try { runs = await recentRuns(env); } catch (e) { return json({status: 'error', detail: String(e.message)}, 502); }
  const latest = runs[0];
  if (latest && ACTIVE.includes(latest.status)) return json({status: 'running'});
  if (latest) {
    const mins = Math.floor((Date.now() - Date.parse(latest.run_started_at || latest.created_at)) / 60000);
    if (mins < cooldown) return json({status: 'cooldown', minutes: mins, wait: cooldown - mins});
  }
  const dayAgo = Date.now() - 864e5;
  const manualToday = runs.filter(r => r.event === 'workflow_dispatch' && Date.parse(r.created_at) > dayAgo).length;
  if (manualToday >= maxPerDay) return json({status: 'cooldown', minutes: 0, wait: 60 * 3});
  const d = await gh(env, `/actions/workflows/${WORKFLOW}/dispatches`, {method: 'POST', body: JSON.stringify({ref: 'main'})});
  if (d.status !== 204) return json({status: 'error', detail: 'dispatch ' + d.status}, 502);
  return json({status: 'started'});
}

async function status(env) {
  try {
    const latest = (await recentRuns(env))[0];
    if (!latest) return json({state: 'none'});
    if (ACTIVE.includes(latest.status)) return json({state: 'running'});
    return json({state: 'done', ok: latest.conclusion === 'success', finished: latest.updated_at});
  } catch (e) { return json({state: 'unknown'}, 502); }
}

export default {
  async fetch(req, env) {
    const url = new URL(req.url);
    const pre = '/' + env.SITE_KEY;
    if (!env.SITE_KEY || env.SITE_KEY.length < 16) return new Response('Not configured', {status: 503});
    if (url.pathname === pre) return Response.redirect(url.origin + pre + '/', 301);
    if (!url.pathname.startsWith(pre + '/')) return new Response('Not found', {status: 404});
    const rest = url.pathname.slice(pre.length);

    if (rest === '/api/recheck') return req.method === 'POST' ? recheck(env) : json({error: 'POST only'}, 405);
    if (rest === '/api/status') return status(env);
    if (rest.startsWith('/api/')) return json({error: 'not found'}, 404);

    const assetUrl = new URL(url); assetUrl.pathname = rest;
    const res = await env.ASSETS.fetch(new Request(assetUrl, req));
    const h = new Headers(res.headers);
    h.set('X-Robots-Tag', 'noindex, nofollow');
    h.set('Referrer-Policy', 'no-referrer'); // don't leak the secret link to venue sites
    if (/(\.json|\.html|\/)$/.test(rest)) h.set('Cache-Control', 'no-cache');
    return new Response(res.body, {status: res.status, headers: h});
  },
};
