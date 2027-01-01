import { describe as group, expect, test } from 'bun:test'
import { rotation } from '@profullstack/cross-promo'
import { chooseFeatured, clean, describe, featuredMarkdown, insertFeatured, pageText, rejectReason } from '../src/featured.ts'
import { sponsorMarkdown } from '../src/profullstack-send.ts'

group('featured projects', () => {
  test('code picks 1-3 projects per date, stable, changing daily, never the footer ones', () => {
    const a = chooseFeatured('2027-01-02', 2).map((p) => p.id)
    expect(a).toEqual(chooseFeatured('2027-01-02', 2).map((p) => p.id))
    expect(a).toHaveLength(2)
    expect(chooseFeatured('2027-01-03', 2).map((p) => p.id)).not.toEqual(a)
    const footer = rotation({ site: 'bl0ggers.com', rotate: '2027-01-02', limit: 5 }).map((p) => p.id)
    expect(a.some((id) => footer.includes(id))).toBe(false)
    expect(chooseFeatured('2027-01-02', 3)).toHaveLength(3)
    for (const p of chooseFeatured('2027-01-02', 3)) expect(p.pitch.length).toBeGreaterThanOrEqual(40)
  })

  test('the check refuses links, invented numbers, hype and other languages', () => {
    const facts = 'Get a private US phone number for $5 a month and read SMS verification codes.'
    const ok = 'smshub gives you a private US phone number for $5 a month. It is for people who need to read SMS verification codes without using their own number.'
    expect(rejectReason(ok, facts)).toBeNull()
    expect(rejectReason(ok.replace('$5', '$3'), facts)).toContain('numbers not in the facts')
    expect(rejectReason(`${ok} See https://smshub.dev`, facts)).toBe('has a link')
    expect(rejectReason(`${ok} A revolutionary tool.`, facts)).toBe('hype word')
    expect(rejectReason('短い説明です。'.repeat(10), facts)).not.toBeNull()
    expect(rejectReason('Too short.', facts)).toBe('too short')
    expect(clean('"It works — fast."')).toBe('It works, fast.')
    expect(clean('**From our workshop** Infernet is a **GPU** market.')).toBe('Infernet is a GPU market.')
    expect(clean('**Infernet Protocol** Infernet Protocol is a GPU market.', 'Infernet Protocol')).toBe('Infernet Protocol is a GPU market.')
    expect(rejectReason(`${ok} Use code GEORGE10 to start.`, `${facts} GEORGE10`)).toBe('sales pitch or code')
  })

  test('falls back to the site description when the model fails the check', async () => {
    const p = chooseFeatured('2027-01-02', 1)[0]!
    const bad = async () => ({ text: 'Here is a revolutionary note with 999 users: https://x.y', provider: 'c0mpute', model: 'm' })
    const f = await describe({ ...p, href: 'http://127.0.0.1:9/' }, { write: bad as any, tries: 2 })
    expect(f.by).toBe('description')
    expect(f.paragraph).toBe(clean(p.pitch))
    const good = async () => ({ text: 'A short, plain note about what this site does for the people who use it every day.', provider: 'c0mpute', model: 'qwen' })
    const g = await describe({ ...p, href: 'http://127.0.0.1:9/' }, { write: good as any })
    expect(g.by).toBe('model')
  })

  test('section goes right after the top story, links carry utm', () => {
    const md = featuredMarkdown([{ id: 'x.com', name: 'X', href: 'https://x.com', pitch: 'p', paragraph: 'Does a thing.', by: 'description' }])
    expect(md).toContain('## From our workshop\n- **[X](https://x.com/?utm_source=ai-news-daily')
    const issue = '## Top story\nBig news [[a.com]](https://a.com)\n\n## New models\n- **M**: thing'
    const out = insertFeatured(issue, md)
    expect(out.indexOf('From our workshop')).toBeGreaterThan(out.indexOf('Top story'))
    expect(out.indexOf('From our workshop')).toBeLessThan(out.indexOf('New models'))
    expect(insertFeatured('## Only\ntext', md).endsWith(md)).toBe(true)
  })

  test('pageText keeps readable text only', () => {
    const t = pageText('<title>T</title><script>x=1</script><h1>Hello &amp; hi</h1><p>One <b>two</b></p><p>One <b>two</b></p>')
    expect(t).toBe('T\nHello & hi\nOne two')
  })

  test('sponsor line links to the $9 checkout and thanks named sponsors', () => {
    expect(sponsorMarkdown([])).toContain('[Sponsor us ($9)](https://bl0ggers.com/sponsor/ai?')
    expect(sponsorMarkdown(['Ada', '[x](y)'])).toStartWith('Thanks to our sponsors: Ada, xy.')
  })
})
