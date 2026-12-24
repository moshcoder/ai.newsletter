import type { Issue } from './profullstack-send.ts'
import { BUILT_HEADING, type BuiltItem } from './built.ts'

export type Layout = { id: 'editorial' | 'split' | 'midnight'; name: string; html: string; text: string }
export type Tracking = { origin: string; experimentId: string; linkMap: Record<string, string> }

const STYLE = {
  editorial: { canvas: '#faf7f2', surface: '#fffdf9', ink: '#141414', muted: '#5a5550', edge: '#e9e1d7', accent: '#c8102e', raised: '#f3ece3', serif: 'Georgia,Times New Roman,serif' },
  split: { canvas: '#f8fafc', surface: '#ffffff', ink: '#111827', muted: '#4b5563', edge: '#dbe3f0', accent: '#4f46e5', raised: '#eef2ff', serif: 'Arial,Helvetica,sans-serif' },
  midnight: { canvas: '#08090a', surface: '#111214', ink: '#f7f8f8', muted: '#a1a1aa', edge: '#303238', accent: '#a78bfa', raised: '#1a1b20', serif: 'Georgia,Times New Roman,serif' },
} as const

type Story = { section: string; title: string; body: string; image?: string }

function esc(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;')
}

function safeUrl(value: string): string | null {
  try { const url = new URL(value); return url.protocol === 'https:' ? url.toString() : null } catch { return null }
}

function inline(value: string): string {
  const links: string[] = []
  let source = value.replace(/!\[([^\]]*)\]\(([^)\s]+)\)/g, (_m, alt: string, url: string) => {
    const safe = safeUrl(url)
    return safe ? ` ${esc(alt || 'Image')}` : ''
  })
  source = source.replace(/\[\[([^\]]+)\]\]\(([^)\s]+)\)/g, (_m, label: string, url: string) => {
    const safe = safeUrl(url)
    if (!safe) return esc(label)
    links.push(`<a href="${esc(safe)}" style="color:{{ACCENT}};text-decoration:underline">${esc(label)}</a>`)
    return `\u0000${links.length - 1}\u0000`
  })
  source = source.replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (_m, label: string, url: string) => {
    const safe = safeUrl(url)
    if (!safe) return esc(label)
    links.push(`<a href="${esc(safe)}" style="color:{{ACCENT}};text-decoration:underline">${esc(label)}</a>`)
    return `\u0000${links.length - 1}\u0000`
  })
  return esc(source).replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>').replace(/\*([^*]+)\*/g, '<em>$1</em>')
    .replace(/\u0000(\d+)\u0000/g, (_m, index: string) => links[Number(index)]!)
}

function parseStories(markdown: string): Story[] {
  const stories: Story[] = []
  let section = 'Today in AI'
  let current: Story | null = null
  let started = false
  for (const line of markdown.split(/\r?\n/)) {
    const heading = /^##\s+(.+)/.exec(line)
    if (heading) { started = true; section = heading[1]!.trim(); current = null; continue }
    if (!started) continue
    const image = /^\s*!\[([^\]]*)\]\((https?:[^)\s]+)\)/.exec(line)
    if (image && current) { current.image = safeUrl(image[2]!); continue }
    const bullet = /^\s*(?:[-*+]\s+|\d+[.)]\s+)(.+)$/.exec(line)
    if (bullet) {
      current = { section, title: '', body: bullet[1]!.trim() }
      const marker = /<!--\s*newsletter-image:(https?:[^\s>]+)\s*-->/.exec(current.body)
      if (marker?.[1]) { current.image = safeUrl(marker[1]); current.body = current.body.replace(marker[0], '').trim() }
      const inlineImage = /!\[([^\]]*)\]\((https?:[^)\s]+)\)/.exec(current.body)
      if (inlineImage?.[2]) { current.image = safeUrl(inlineImage[2]); current.body = current.body.replace(inlineImage[0], '').trim() }
      const title = /^\*\*(.+?)\*\*\s*[:—-]\s*(.*)$/.exec(current.body)
      if (title) { current.title = title[1]!.trim(); current.body = title[2]!.trim() }
      else current.title = current.body.replace(/\s*\[\[[^\]]+\]\]\([^)]+\)/g, '').replace(/[*_`]/g, '').slice(0, 95)
      stories.push(current)
      continue
    }
    if (line.trim() && !line.startsWith('#')) {
      if (current) current.body += ` ${line.trim()}`
      else { current = { section, title: section, body: line.trim() }; stories.push(current) }
      const marker = /<!--\s*newsletter-image:(https?:[^\s>]+)\s*-->/.exec(current.body)
      if (marker?.[1]) { current.image = safeUrl(marker[1]); current.body = current.body.replace(marker[0], '').trim() }
      const inlineImage = /!\[([^\]]*)\]\((https?:[^)\s]+)\)/.exec(current.body)
      if (inlineImage?.[2]) { current.image = safeUrl(inlineImage[2]); current.body = current.body.replace(inlineImage[0], '').trim() }
    }
  }
  return stories.filter((story) => story.body.trim()).slice(0, 12)
}

function tracked(html: string, variantKey: string, tracking?: Tracking): string {
  if (!tracking) return html
  const output = html.replace(/href="(https:\/\/[^\"]+)"/g, (whole, escaped: string) => {
    const raw = escaped.replace(/&amp;/g, '&')
    const linkId = tracking.linkMap[raw]
    if (!linkId) return whole
    return `href="${esc(`${tracking.origin}/api/email-experiments/click?l=${linkId}&v=${variantKey}&m={{newsletter.messageId}}`)}"`
  })
  const pixel = `<tr><td style="font-size:0;line-height:0"><img src="${esc(`${tracking.origin}/api/email-experiments/open?e=${tracking.experimentId}&v=${variantKey}&m={{newsletter.messageId}}`)}" width="1" height="1" alt="" style="display:block;border:0;width:1px;height:1px"></td></tr>`
  const lastTable = output.lastIndexOf('</table>')
  return lastTable < 0 ? output : `${output.slice(0, lastTable)}${pixel}${output.slice(lastTable)}`
}

function storyCard(story: Story, index: number, style: typeof STYLE[keyof typeof STYLE]): string {
  const image = story.image
    ? `<tr><td style="padding:0 0 12px"><img src="${esc(story.image)}" alt="" width="540" style="display:block;width:100%;max-width:540px;height:auto;border:0;border-radius:8px"></td></tr>`
    : ''
  return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border-collapse:collapse"><tr><td width="42" valign="top" style="padding:2px 12px 22px 0;color:${style.accent};font:700 22px/1 ${style.serif}">${String(index).padStart(2, '0')}</td><td style="padding:0 0 22px"><table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr><td style="padding:0 0 6px;color:${style.muted};font:700 10px/1.4 Arial,sans-serif;letter-spacing:1.3px;text-transform:uppercase">${esc(story.section)}</td></tr>${image}<tr><td style="color:${style.ink};font:700 19px/1.35 ${style.serif}">${inline(story.title)}</td></tr><tr><td style="padding-top:7px;color:${style.muted};font:15px/1.6 Arial,Helvetica,sans-serif">${inline(story.body)}</td></tr></table></td></tr></table>`
}

function promoSection(markdown: string, accent: string, ink: string, muted: string): string {
  const blocks = markdown.trim().split(/\n\s*\n/).map((block) => block.trim()).filter(Boolean)
  if (!blocks.length) return ''
  const content = blocks.map((block) => {
    const heading = /^#{1,4}\s+(.+)/.exec(block)
    const rest = heading ? block.slice(heading[0].length).trim().split('\n').filter(Boolean) : block.split('\n').filter(Boolean)
    const title = heading ? `<div style="padding:4px 0;color:${accent};font:700 10px/1.4 Arial,sans-serif;letter-spacing:1.2px;text-transform:uppercase">${inline(heading[1]!)}</div>` : ''
    const lines = rest.map((line) => {
      const bullet = /^[-*+]\s+/.test(line)
      return `<p style="margin:7px 0 0;color:${muted};font:14px/1.5 Arial,sans-serif">${bullet ? '· ' : ''}${inline(line.replace(/^[-*+]\s+/, ''))}</p>`
    }).join('')
    return title + lines
  }).join('')
  return `<tr><td style="padding:22px 26px;border-top:1px solid ${muted}"><div style="color:${ink};font:700 16px/1.3 Arial,sans-serif">From Profullstack</div>${content}</td></tr>`
}

function builtSection(items: BuiltItem[], style: typeof STYLE[keyof typeof STYLE]): string {
  const safe = items.map((item) => ({ ...item, url: safeUrl(item.url) })).filter((item) => item.url)
  if (!safe.length) return ''
  const groups = new Map<string, typeof safe>()
  for (const item of safe) groups.set(item.product, [...(groups.get(item.product) ?? []), item])
  const rows = [...groups.entries()].map(([product, list]) => `<p style="margin:12px 0 0;color:${style.ink};font:700 14px/1.4 Arial,sans-serif">${esc(product)}</p>${list.map((item) => `<p style="margin:4px 0 0;color:${style.muted};font:14px/1.5 Arial,sans-serif">· <a href="${esc(item.url!)}" style="color:${style.ink};text-decoration:underline">${esc(item.title)}</a></p>`).join('')}`).join('')
  return `<tr><td style="padding:24px 26px 4px"><div style="color:${style.accent};font:700 10px/1.3 Arial,sans-serif;letter-spacing:1.2px;text-transform:uppercase">Since the last issue</div><div style="padding-top:6px;color:${style.ink};font:700 19px/1.35 ${style.serif}">${esc(BUILT_HEADING)}</div><p style="margin:6px 0 0;color:${style.muted};font:14px/1.55 Arial,sans-serif">What the Profullstack team shipped since yesterday's email, straight from our public repos.</p>${rows}</td></tr>`
}

export function builtText(items: BuiltItem[]): string {
  if (!items.length) return ''
  return `${BUILT_HEADING}:\n${items.map((item) => `• ${item.product}: ${item.title} (${item.url})`).join('\n')}`
}

export function buildEmailLayouts(issue: Issue, tracking?: Tracking, promoMarkdown = ''): Layout[] {
  const stories = parseStories(issue.markdown)
  const tool = stories.find((story) => /tools|mcp/i.test(story.section))
  const trending = issue.trending ?? []
  const teaser = stories.slice(0, 3).map((story) => `<li style="margin:0 0 7px;color:{{MUTED}};font:14px/1.45 Arial,sans-serif">${inline(story.title || story.body.slice(0, 90))}</li>`).join('')
  const variants = (Object.keys(STYLE) as Layout['id'][]).map((id, index) => {
    const style = STYLE[id]
    const hero = issue.image_url && safeUrl(issue.image_url)
      ? `<tr><td><img src="${esc(issue.image_url)}" alt="" width="560" style="display:block;width:100%;max-width:560px;height:auto;border:0"></td></tr>`
      : ''
    const storyHtml = stories.map((story, i) => storyCard(story, i + 1, style)).join('')
    const toolHtml = tool ? `<tr><td style="padding:22px;background:${style.raised};border-left:3px solid ${style.accent}"><div style="color:${style.accent};font:700 10px/1.3 Arial,sans-serif;letter-spacing:1.2px;text-transform:uppercase">A practical starting point</div><div style="padding-top:6px;color:${style.ink};font:700 18px/1.35 ${style.serif}">${inline(tool.title)}</div><div style="padding-top:5px;color:${style.muted};font:14px/1.55 Arial,sans-serif">${inline(tool.body)} Open the linked project notes, follow its setup steps, then try one small task before adding it to a larger workflow.</div></td></tr>` : ''
    const safeTrending = trending.map((item) => ({ ...item, url: safeUrl(item.url) })).filter((item) => item.url)
    const trendHtml = safeTrending.length ? `<tr><td style="padding-top:24px"><div style="color:${style.accent};font:700 10px/1.3 Arial,sans-serif;letter-spacing:1.2px;text-transform:uppercase">More from the archive</div>${safeTrending.map((item) => `<p style="margin:10px 0 0;font:15px/1.45 Arial,sans-serif"><a href="${esc(item.url!)}" style="color:${style.ink};text-decoration:underline">${esc(item.title)}</a></p>`).join('')}</td></tr>` : ''
    const builtHtml = builtSection(issue.built ?? [], style)
    const promoHtml = promoSection(promoMarkdown, style.accent, style.ink, style.muted)
    const online = `https://ai.bl0ggers.com/issues/${encodeURIComponent(issue.slug)}`
    let html = `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" bgcolor="${style.surface}" style="width:100%;max-width:600px;margin:0 auto;border-collapse:collapse;background:${style.surface};color:${style.ink};font-family:Arial,Helvetica,sans-serif"><tr><td style="padding:16px 22px;border-bottom:1px solid ${style.edge};color:${style.muted};font:12px/1.4 Arial,sans-serif"><strong style="color:${style.ink}">AI NEWS DAILY</strong><span style="padding:0 8px">·</span>${new Intl.DateTimeFormat('en-US',{month:'long',day:'numeric',year:'numeric',timeZone:'America/Los_Angeles'}).format(new Date(issue.published_at))}<span style="float:right"><a href="${online}" style="color:${style.accent}">Read online ↗</a></span></td></tr>${hero}<tr><td style="padding:28px 26px 10px"><div style="color:${style.accent};font:700 10px/1.3 Arial,sans-serif;letter-spacing:1.5px;text-transform:uppercase">The daily briefing</div><h1 style="margin:8px 0 12px;color:${style.ink};font:700 30px/1.15 ${style.serif}">${esc(issue.title)}</h1><p style="margin:0;color:${style.muted};font:15px/1.55 Arial,Helvetica,sans-serif">Welcome back. ${esc(issue.excerpt ?? 'Here are the shifts worth your time today.')}</p></td></tr><tr><td style="padding:14px 26px 24px"><table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:${style.raised};border-collapse:collapse"><tr><td style="padding:16px 18px"><div style="margin-bottom:8px;color:${style.accent};font:700 10px/1.3 Arial,sans-serif;letter-spacing:1.2px;text-transform:uppercase">In today’s newsletter</div><ul style="margin:0;padding-left:18px">${teaser}</ul></td></tr></table></td></tr><tr><td style="padding:0 26px 8px"><div style="padding-bottom:14px;border-bottom:2px solid ${style.ink};color:${style.ink};font:700 21px/1.25 ${style.serif}">Today in AI</div></td></tr><tr><td style="padding:18px 26px 8px">${storyHtml}</td></tr>${toolHtml}${builtHtml}${trendHtml}${promoHtml}<tr><td style="padding:22px 26px 28px;border-top:1px solid ${style.edge};color:${style.muted};font:12px/1.5 Arial,sans-serif">AI News Daily · Public sources, selected for builders.<br><a href="${online}" style="color:${style.accent}">Read this issue online</a></td></tr></table>`
    html = html.replaceAll('{{ACCENT}}', style.accent).replaceAll('{{MUTED}}', style.muted)
    const promoText = promoMarkdown.trim().replace(/\[([^\]]+)\]\(([^)]+)\)/g, '$1 ($2)').replace(/\[\[([^\]]+)\]\]\(([^)]+)\)/g, '$1 ($2)')
    const text = `${issue.title}\n\nWelcome back. ${issue.excerpt ?? ''}\n\nIn today's newsletter:\n${stories.slice(0, 3).map((s) => `• ${s.title || s.body}`).join('\n')}\n\n${stories.map((s, i) => `${i + 1}. ${s.title}\n${s.body}`).join('\n\n')}${issue.built?.length ? `\n\n${builtText(issue.built)}` : ''}\n\nRead online: ${online}${promoText ? `\n\n${promoText}` : ''}`
    const wrapper = `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" bgcolor="${style.canvas}" style="width:100%;border-collapse:collapse;background:${style.canvas}"><tr><td align="center" style="padding:12px 0">${html}</td></tr></table>`
    return { id, name: id === 'editorial' ? 'Editorial Notes' : id === 'split' ? 'Signal Split' : 'Midnight Brief', html: tracked(wrapper, String.fromCharCode(65 + index), tracking), text }
  })
  return variants
}
