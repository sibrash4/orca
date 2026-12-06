import { describe, expect, it } from 'vitest'
import { ConnectorActionResponseSchema } from './action-messages.js'

describe('read message reactions', () => {
  it('keeps each reaction name, count, and users and drops other fields', () => {
    expect(
      ConnectorActionResponseSchema.parse({
        ok: true,
        result: {
          messages: [
            {
              ref: 'slack:T1:C1::1.0',
              label: 'Ada: Ship it',
              author: 'Ada',
              text: 'Ship it',
              at: 1_700_000_000_000,
              extra: 'no',
              reactions: [
                { name: '+1', count: 2, users: ['U1', 'U2'], url: 'https://emoji.test/+1.png' },
                { name: 'eyes', count: 1 }
              ]
            }
          ]
        }
      })
    ).toEqual({
      ok: true,
      result: {
        messages: [
          {
            ref: 'slack:T1:C1::1.0',
            label: 'Ada: Ship it',
            author: 'Ada',
            text: 'Ship it',
            at: 1_700_000_000_000,
            reactions: [
              { name: '+1', count: 2, users: ['U1', 'U2'] },
              { name: 'eyes', count: 1 }
            ]
          }
        ]
      }
    })
  })
})
