# What's on Bristol

A private "things to do" picker for Bristol: tonight and calendar views of classes,
plus sauna availability. Everything runs in the cloud:

| Part | Where | What it does |
|---|---|---|
| `scrapers/sauna.js` | GitHub Actions (`sauna.yml`) | Reads 8 sauna venues every morning, writes `site/sauna.json` |
| listings scraper (coming next) | GitHub Actions | Reads the class/event sources, writes `site/data.json` |
| `scrapers/alerts.js` | GitHub Actions | Opens an issue (GitHub emails you) when a source can't be read; closes it when it works again |
| `worker/index.js` | Cloudflare Worker | Serves `site/` only at the secret link, and runs the Recheck button with a 30-minute cooldown and a daily cap |
| `site/` | Cloudflare (static assets) | The page and its JSON data |

Every refresh commits new data and redeploys the Worker (`deploy.yml`).

## The link

`https://whats-on-bristol.<your-subdomain>.workers.dev/<SITE_KEY>/`

Anyone with the link can view it; everything else on that address returns 404, and the page asks
search engines not to index it. To "change the locks", change the `SITE_KEY` secret and run
**Deploy site** from the Actions tab.

## Repo secrets (Settings → Secrets and variables → Actions)

- `CLOUDFLARE_API_TOKEN`: Cloudflare token from the "Edit Cloudflare Workers" template
- `CLOUDFLARE_ACCOUNT_ID`: from the Cloudflare dashboard
- `SITE_KEY`: the secret part of the link (24+ random characters)
- `WORKER_GH_TOKEN`: fine-grained GitHub token, this repo only, permission **Actions: Read and write**,
  used by the Worker to start a sauna refresh

## When an alert arrives

The issue names the source and links to the failed run. The page keeps showing that source's
previous data meanwhile. Ask Claude in the What's on Bristol project to fix that scraper.
