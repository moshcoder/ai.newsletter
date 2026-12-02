import { expect, test } from 'bun:test'
import { oncePerParagraph } from '../src/blog.ts'

test('oncePerParagraph keeps the last link per source in each paragraph', () => {
  const md =
    'One [[a.com]](https://a.com/x). Two [[a.com]](https://a.com/x). Three [[b.com]](https://b.com/y).\n\nFour [[a.com]](https://a.com/x).'
  const out = oncePerParagraph(md)
  const [p1, p2] = out.split('\n\n')
  expect(p1).toBe('One. Two [[a.com]](https://a.com/x). Three [[b.com]](https://b.com/y).')
  expect(p2).toBe('Four [[a.com]](https://a.com/x).')
})
