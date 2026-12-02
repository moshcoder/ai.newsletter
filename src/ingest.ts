/**
 * What a bl0ggers post becomes on the mirror. Shared by the webhook receiver
 * and the sync (pull) path so both store exactly the same thing.
 */
import { removeIssue, saveIssue, type StoredIssue } from './site.ts'

export const PUBLICATION = process.env.BL0GGERS_PUBLICATION ?? 'ai'

export type BlPost = {
  id: string
  slug: string
  title: string
  excerpt?: string | null
  html?: string | null
  channel?: string
  status?: string
  url: string
  published_at?: string | null
  tags?: string[]
}

export function toIssue(post: BlPost): StoredIssue | null {
  if (post.channel && post.channel !== 'newsletter' && post.channel !== 'blog') return null
  if (post.status && post.status !== 'published') return null
  if (!post.id || !post.slug || !post.title || !post.html) return null
  return {
    channel: post.channel === 'blog' ? 'blog' : 'newsletter',
    id: post.id,
    slug: post.slug,
    title: post.title,
    excerpt: post.excerpt ?? '',
    html: post.html,
    url: post.url,
    published_at: post.published_at ?? new Date().toISOString(),
    tags: post.tags ?? [],
  }
}

/** Apply one CloudEvent from bl0ggers. Returns true when the site needs a rebuild. */
export function applyEvent(event: { type: string; data?: any }): boolean {
  const pub = event.data?.publication
  const post = event.data?.post as BlPost | undefined
  if (!post || pub?.slug !== PUBLICATION) return false
  if (event.type === 'post.deleted') return removeIssue(post.id)
  if (event.type !== 'post.published' && event.type !== 'post.updated') return false
  const issue = toIssue(post)
  if (!issue) return removeIssue(post.id) // unpublished or moved off the newsletter: take it down
  saveIssue(issue)
  return true
}
