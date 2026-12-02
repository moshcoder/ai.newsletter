/**
 * The ai.newsletter.pit.world mirror: a static site built from the issues the
 * bl0ggers webhook delivered (or `sync` pulled), then published to c0mpute
 * hosting. bl0ggers stays the source of truth: every page's canonical link
 * points at the ai.bl0ggers.com copy and subscribing happens there.
 */
import { mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import { homedir } from 'node:os'
import { footerHtml } from '@profullstack/footer'

export const SITE = 'https://ai.newsletter.pit.world'
export const NAME = 'AI News Daily'
export const TAGLINE = 'What shipped in AI today. Every morning, 6am Pacific.'
export const JOIN = 'https://ai.bl0ggers.com/join?utm_source=ai.newsletter.pit.world&utm_medium=site&utm_campaign=ai-daily'

export type StoredIssue = {
  channel?: 'newsletter' | 'blog' // missing = newsletter (stored before the blog existed)
  id: string
  slug: string
  title: string
  excerpt: string
  html: string
  url: string // canonical, on bl0ggers
  published_at: string
  tags?: string[]
}

export function dataDir(): string {
  return process.env.AI_NEWSLETTER_DATA ?? `${homedir()}/.local/share/ai-newsletter`
}

const issuesDir = () => join(dataDir(), 'issues')

export function saveIssue(issue: StoredIssue): void {
  mkdirSync(issuesDir(), { recursive: true })
  const tmp = join(issuesDir(), `.${issue.id}.json.tmp`)
  writeFileSync(tmp, JSON.stringify(issue, null, 2))
  renameSync(tmp, join(issuesDir(), `${safe(issue.id)}.json`))
}

export function removeIssue(id: string): boolean {
  const f = join(issuesDir(), `${safe(id)}.json`)
  if (!existsSync(f)) return false
  rmSync(f)
  return true
}

export function loadIssues(): StoredIssue[] {
  if (!existsSync(issuesDir())) return []
  return readdirSync(issuesDir())
    .filter((f) => f.endsWith('.json') && !f.startsWith('.'))
    .map((f) => JSON.parse(readFileSync(join(issuesDir(), f), 'utf8')) as StoredIssue)
    .sort((a, b) => b.published_at.localeCompare(a.published_at))
}

/** The post's art on the mirror, if it has any: /img/<slug>.jpg (made by art.ts). */
function imgPath(slug: string): string | null {
  return existsSync(join(dataDir(), 'images', `${safe(slug)}.jpg`)) ? `/img/${safe(slug)}.jpg` : null
}

function safe(s: string): string {
  return s.replace(/[^a-zA-Z0-9_-]/g, '_')
}

export function esc(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!)
}

function day(iso: string): string {
  return new Intl.DateTimeFormat('en-US', { timeZone: 'America/Los_Angeles', weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' }).format(new Date(iso))
}

/** The pit.world global footer fragment, baked in at build (static sites bake it at deploy). */
async function pitFooter(): Promise<string> {
  try {
    const r = await fetch('https://pit.world/snippets/footer.html?site=ai.newsletter.pit.world', { signal: AbortSignal.timeout(5000) })
    const t = r.ok ? await r.text() : ''
    return t.includes('data-pit-footer') ? t.trim() : ''
  } catch {
    return ''
  }
}

async function ringFooter(): Promise<string> {
  try {
    return await footerHtml({
      site: `${SITE}/`,
      links: [
        { label: 'Archive', href: '/#archive' },
        { label: 'Blog', href: '/blog/' },
        { label: 'RSS', href: '/feed.xml' },
        { label: 'Subscribe', href: JOIN },
        { label: 'ai.bl0ggers.com', href: 'https://ai.bl0ggers.com/' },
      ],
      since: 2026,
    } as Parameters<typeof footerHtml>[0])
  } catch (e) {
    console.error(`[site] ring footer failed: ${(e as Error).message}`)
    return ''
  }
}

const CSS = `
:root{color-scheme:light dark;--bg:#fbfaf7;--fg:#16161a;--mute:#6b6b76;--line:#e4e2dc;--accent:#5b3df5;--card:#fff}
@media (prefers-color-scheme:dark){:root{--bg:#0f0f13;--fg:#ececf1;--mute:#9a9aa6;--line:#26262e;--accent:#9d8cff;--card:#17171d}}
*{box-sizing:border-box}html{-webkit-text-size-adjust:100%}
body{margin:0;background:var(--bg);color:var(--fg);font:17px/1.65 ui-sans-serif,system-ui,-apple-system,"Segoe UI",Roboto,sans-serif}
a{color:var(--accent);text-underline-offset:2px}
.wrap{max-width:720px;margin:0 auto;padding:0 20px}
header.top{border-bottom:1px solid var(--line);padding:18px 0}
header.top .wrap{display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap}
.brand{font-weight:800;font-size:20px;letter-spacing:-.02em;color:var(--fg);text-decoration:none}
.brand span{color:var(--accent)}
.btn{display:inline-block;background:var(--accent);color:#fff;border-radius:999px;padding:9px 18px;font-weight:700;text-decoration:none;font-size:15px}
.hero{padding:34px 0 8px}.hero h1{font-size:clamp(28px,5vw,40px);line-height:1.15;letter-spacing:-.03em;margin:0 0 8px}
.hero p{color:var(--mute);margin:0 0 18px}
.meta{color:var(--mute);font-size:14px;margin:0 0 6px;text-transform:uppercase;letter-spacing:.06em}
article{padding:12px 0 28px;border-bottom:1px solid var(--line)}
article h1{font-size:clamp(26px,4.5vw,34px);line-height:1.2;letter-spacing:-.02em;margin:6px 0 14px}
article h2{font-size:15px;text-transform:uppercase;letter-spacing:.08em;color:var(--mute);margin:30px 0 8px;border-top:1px solid var(--line);padding-top:18px}
article li{margin:6px 0}article ul{padding-left:20px}
article hr{border:0;border-top:1px solid var(--line);margin:28px 0}
.cta{background:var(--card);border:1px solid var(--line);border-radius:14px;padding:20px;margin:28px 0;display:flex;gap:14px;align-items:center;justify-content:space-between;flex-wrap:wrap}
.cta strong{font-size:18px}
ol.archive{list-style:none;padding:0;margin:0}
ol.archive li{padding:12px 0;border-bottom:1px solid var(--line);display:grid;grid-template-columns:120px 1fr;gap:12px}
ol.archive time{color:var(--mute);font-size:14px;padding-top:2px}
ol.archive a{color:var(--fg);font-weight:650;text-decoration:none}ol.archive a:hover{color:var(--accent)}
ol.archive p{margin:2px 0 0;color:var(--mute);font-size:15px}
footer.site{padding:28px 0;color:var(--mute);font-size:14px}
img.art{display:block;width:100%;height:auto;aspect-ratio:1200/630;object-fit:cover;border-radius:14px;margin:10px 0 14px;background:#1a1530}
.banner{display:block;width:100%;height:auto;aspect-ratio:1200/630;max-height:280px;object-fit:cover;border-radius:16px;margin:20px 0 6px;background:#1a1530}
ol.archive li:has(.thumb){grid-template-columns:160px 1fr}
.thumb img{display:block;width:160px;height:84px;object-fit:cover;border-radius:8px;background:#1a1530}
@media (max-width:560px){ol.archive li{grid-template-columns:1fr;gap:2px}}
`

function page(o: { title: string; description: string; canonical: string; path: string; body: string; footers: string; jsonLd?: object; image?: string | null }): string {
  const image = `${SITE}${o.image ?? (imgPath('_banner') ?? '/img/_banner.jpg')}`
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(o.title)}</title>
<meta name="description" content="${esc(o.description)}">
<link rel="canonical" href="${esc(o.canonical)}">
<link rel="alternate" type="application/rss+xml" title="${NAME}" href="${SITE}/feed.xml">
<meta property="og:type" content="${o.path === '/' ? 'website' : 'article'}">
<meta property="og:site_name" content="${NAME}">
<meta property="og:title" content="${esc(o.title)}">
<meta property="og:description" content="${esc(o.description)}">
<meta property="og:url" content="${SITE}${o.path}">
<meta property="og:image" content="${esc(image)}">
<meta property="og:image:width" content="1200">
<meta property="og:image:height" content="630">
<meta name="twitter:card" content="summary_large_image">
<meta name="twitter:image" content="${esc(image)}">
${o.jsonLd ? `<script type="application/ld+json">${JSON.stringify(o.jsonLd).replace(/</g, '\\u003c')}</script>` : ''}
<style>${CSS}</style>
</head>
<body>
<header class="top"><div class="wrap"><a class="brand" href="/">AI News <span>Daily</span></a><span><a href="/blog/" style="margin-right:14px;font-weight:600">Blog</a><a class="btn" href="${JOIN}">Subscribe free</a></span></div></header>
<main class="wrap">
${o.body}
</main>
<footer class="site"><div class="wrap">${NAME}: ${esc(TAGLINE)} Published on <a href="https://ai.bl0ggers.com/">ai.bl0ggers.com</a>, mirrored here on <a href="https://c0mpute.com/hosting">c0mpute hosting</a>.</div></footer>
${o.footers}
</body>
</html>
`
}

function cta(): string {
  return `<div class="cta"><div><strong>Get it every morning.</strong><br>One email at 6am Pacific with what shipped in AI. Free.</div><a class="btn" href="${JOIN}">Subscribe</a></div>`
}

const isBlog = (i: StoredIssue) => i.channel === 'blog'
const pathOf = (i: StoredIssue) => `/${isBlog(i) ? 'blog' : 'issues'}/${safe(i.slug)}/`

function articleHtml(i: StoredIssue, h: 'h1' | 'h2' = 'h1'): string {
  const title = h === 'h1' ? `<h1>${esc(i.title)}</h1>` : `<h1><a href="${pathOf(i)}" style="color:inherit;text-decoration:none">${esc(i.title)}</a></h1>`
  const img = imgPath(i.slug)
  const art = img ? `<img class="art" src="${img}" alt="" width="1200" height="630" loading="${h === 'h1' ? 'eager' : 'lazy'}">` : ''
  return `<article>${art}<p class="meta"><time datetime="${esc(i.published_at)}">${day(i.published_at)}</time>${isBlog(i) ? ' · Long read' : ''}</p>${title}${i.html}</article>`
}

function listHtml(items: StoredIssue[]): string {
  return `<ol class="archive">${items
    .map((i) => {
      const img = imgPath(i.slug)
      return `<li>${img ? `<a href="${pathOf(i)}" class="thumb"><img src="${img}" alt="" width="240" height="126" loading="lazy"></a>` : `<time datetime="${esc(i.published_at)}">${day(i.published_at)}</time>`}<div>${img ? `<time datetime="${esc(i.published_at)}">${day(i.published_at)}</time><br>` : ''}<a href="${pathOf(i)}">${esc(i.title)}</a>${i.excerpt ? `<p>${esc(i.excerpt)}</p>` : ''}</div></li>`
    })
    .join('')}</ol>`
}

/** Copy the art (not the procedural markers) into the built site's /img. */
function copyArt(tmp: string) {
  const src = join(dataDir(), 'images')
  mkdirSync(join(tmp, 'img'), { recursive: true })
  if (!existsSync(src)) return
  for (const f of readdirSync(src)) if (f.endsWith('.jpg') && !f.includes('.tmp.')) writeFileSync(join(tmp, 'img', f), readFileSync(join(src, f)))
}

export function rss(issues: StoredIssue[], title = NAME, self = '/feed.xml'): string {
  const items = issues
    .slice(0, 50)
    .map(
      (i) => `<item><title>${esc(i.title)}</title><link>${SITE}${pathOf(i)}</link><guid isPermaLink="false">${esc(i.id)}</guid><pubDate>${new Date(i.published_at).toUTCString()}</pubDate><description>${esc(i.excerpt)}</description><content:encoded><![CDATA[${i.html.replace(/]]>/g, ']]&gt;')}]]></content:encoded></item>`,
    )
    .join('\n')
  return `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:atom="http://www.w3.org/2005/Atom" xmlns:content="http://purl.org/rss/1.0/modules/content/">
<channel><title>${esc(title)}</title><link>${SITE}/</link><description>${esc(TAGLINE)}</description><language>en</language>
<atom:link href="${SITE}${self}" rel="self" type="application/rss+xml"/>
${items}
</channel></rss>
`
}

/** Build the whole site into `out` (replaced atomically). Returns the number of issues. */
export async function build(out = join(dataDir(), 'site')): Promise<number> {
  const all = loadIssues()
  const issues = all.filter((i) => !isBlog(i))
  const posts = all.filter(isBlog)
  const [ring, pit] = await Promise.all([ringFooter(), pitFooter()])
  const footers = `${ring}\n${pit}` // order: site footer, webring row, pit footer last
  const tmp = `${out}.build`
  rmSync(tmp, { recursive: true, force: true })
  mkdirSync(join(tmp, 'issues'), { recursive: true })
  mkdirSync(join(tmp, 'blog'), { recursive: true })

  const latest = issues[0]
  const blogBand = posts.length
    ? `<h2 style="margin-top:36px">The long read</h2>${listHtml(posts.slice(0, 5))}<p><a href="/blog/">Every long read →</a></p>`
    : ''
  const archive = issues.length ? `<h2 id="archive" style="margin-top:36px">Every issue</h2>${listHtml(issues)}` : ''
  copyArt(tmp)
  const banner = imgPath('_banner')
  const home = `${banner ? `<img class="banner" src="${banner}" alt="" width="1200" height="630">` : ''}<section class="hero"><h1>${NAME}</h1><p>${esc(TAGLINE)} New models, features spotted before the launch post, tools and research, with a link to every source. Plus a daily long read on the AI-agent incidents and stories that matter.</p><a class="btn" href="${JOIN}">Subscribe free</a> <a href="/blog/" style="margin-left:12px">Read the blog</a></section>
${latest ? articleHtml(latest, 'h2') : '<p>The first issue lands at 6am Pacific.</p>'}
${cta()}
${blogBand}
${archive}`
  writeFileSync(
    join(tmp, 'blog', 'index.html'),
    page({
      title: `The long read · ${NAME}`,
      description: 'Daily long reads on AI-agent incidents and the AI stories that matter, with every source linked.',
      canonical: 'https://ai.bl0ggers.com/blog',
      path: '/blog/',
      body: `<section class="hero"><h1>The long read</h1><p>One subject a day, 800 to 1,200 words: AI-agent incidents and the stories behind the headlines. <a href="/blog/feed.xml">RSS</a></p></section>${posts.length ? listHtml(posts) : '<p>The first long read lands later today.</p>'}${cta()}`,
      footers,
    }),
  )
  writeFileSync(join(tmp, 'blog', 'feed.xml'), rss(posts, `${NAME}: the long read`, '/blog/feed.xml'))
  for (const i of posts) {
    mkdirSync(join(tmp, 'blog', safe(i.slug)), { recursive: true })
    writeFileSync(
      join(tmp, 'blog', safe(i.slug), 'index.html'),
      page({
        title: `${i.title} · ${NAME}`,
        description: i.excerpt || TAGLINE,
        canonical: i.url,
        path: pathOf(i),
        image: imgPath(i.slug),
        body: `${articleHtml(i)}${cta()}<p><a href="/blog/">← Every long read</a></p>`,
        footers,
        jsonLd: {
          '@context': 'https://schema.org',
          '@type': 'NewsArticle',
          headline: i.title,
          datePublished: i.published_at,
          url: i.url,
          publisher: { '@type': 'Organization', name: NAME, url: `${SITE}/` },
        },
      }),
    )
  }
  writeFileSync(
    join(tmp, 'index.html'),
    page({
      title: `${NAME}: what shipped in AI today`,
      description: TAGLINE,
      canonical: 'https://ai.bl0ggers.com/',
      path: '/',
      body: home,
      footers,
      jsonLd: { '@context': 'https://schema.org', '@type': 'WebSite', name: NAME, url: `${SITE}/`, description: TAGLINE },
    }),
  )
  for (const i of issues) {
    mkdirSync(join(tmp, 'issues', safe(i.slug)), { recursive: true })
    writeFileSync(
      join(tmp, 'issues', safe(i.slug), 'index.html'),
      page({
        title: `${i.title} · ${NAME}`,
        description: i.excerpt || TAGLINE,
        canonical: i.url,
        path: `/issues/${i.slug}/`,
        image: imgPath(i.slug),
        body: `${articleHtml(i)}${cta()}<p><a href="/">← All issues</a></p>`,
        footers,
        jsonLd: {
          '@context': 'https://schema.org',
          '@type': 'NewsArticle',
          headline: i.title,
          datePublished: i.published_at,
          url: i.url,
          publisher: { '@type': 'Organization', name: NAME, url: `${SITE}/` },
        },
      }),
    )
  }
  writeFileSync(join(tmp, 'feed.xml'), rss(issues))
  writeFileSync(join(tmp, 'robots.txt'), `User-agent: *\nAllow: /\nSitemap: ${SITE}/sitemap.xml\n`)
  writeFileSync(
    join(tmp, 'sitemap.xml'),
    `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"><url><loc>${SITE}/</loc></url><url><loc>${SITE}/blog/</loc></url>${all
      .map((i) => `<url><loc>${SITE}${pathOf(i)}</loc><lastmod>${i.published_at.slice(0, 10)}</lastmod></url>`)
      .join('')}</urlset>\n`,
  )
  // keep the folder's .c0mpute/site.json so republishing updates the same site
  const keep = join(out, '.c0mpute')
  if (existsSync(keep)) renameSync(keep, join(tmp, '.c0mpute'))
  rmSync(out, { recursive: true, force: true })
  renameSync(tmp, out)
  return all.length
}
