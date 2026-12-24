import { expect, test } from 'bun:test'
import { chunk, recentDays, sentDeliveries } from '../src/profullstack-send'

test('reads deliveries keyed by address and keeps only sent, tracked ones', () => {
  const at = '2026-12-24T17:07:15.267Z'
  expect(sentDeliveries({
    'a@x.co': { state: 'sent', msgId: 'e7692c3e29a33484', variant: 'A', at },
    'b@x.co': { state: 'pending', msgId: 'e7692c3e29a33485', variant: 'A' },
    'c@x.co': { state: 'sent' },
  })).toEqual([{ message_id: 'e7692c3e29a33484', variant: 'A', sent_at: at }])
  expect(sentDeliveries(undefined)).toEqual([])
})

test('splits past the 2,000 per call limit and looks back over skipped days', () => {
  expect(chunk(Array(6111).fill(0)).map((c) => c.length)).toEqual([2000, 2000, 2000, 111])
  expect(chunk([])).toEqual([])
  expect(recentDays('2027-01-01', 3)).toEqual(['2027-01-01', '2026-12-31', '2026-12-30'])
})
