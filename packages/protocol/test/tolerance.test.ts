import { describe, expect, it } from 'vitest'
import { countPromptTokens, countTokens, withinTolerance } from '../src'

describe('tolerance', () => {
  it('allows 8 tokens or 2%, whichever is larger', () => {
    expect(withinTolerance(108, 100)).toBe(true)
    expect(withinTolerance(109, 100)).toBe(false)
    expect(withinTolerance(1020, 1000)).toBe(true)
    expect(withinTolerance(1021, 1000)).toBe(false)
    expect(withinTolerance(110, 100)).toBe(false) // 10% over-report
    expect(withinTolerance(50, 100)).toBe(true)
  })
})

describe('tokenizer', () => {
  it('counts deterministically', () => {
    expect(countTokens('')).toBe(0)
    expect(countTokens('hello world')).toBe(countTokens('hello world'))
    expect(countPromptTokens([{ role: 'user', content: 'hi' }])).toBe(4 + countTokens('hi'))
    expect(countPromptTokens([{ role: 'user', content: [{ type: 'text', text: 'hi' }] }])).toBe(4 + countTokens('hi'))
  })
})
