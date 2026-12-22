import { describe, expect, it } from 'vitest'
import { isClearTextCommand } from './recipient-allowlist'

describe('isClearTextCommand', () => {
  it('matches the exact command case-insensitively', () => {
    expect(isClearTextCommand('clear text')).toBe(true)
    expect(isClearTextCommand('Clear Text')).toBe(true)
    expect(isClearTextCommand('  clear   text  ')).toBe(true)
    expect(isClearTextCommand('clear text.')).toBe(true)
    expect(isClearTextCommand('CLEAR TEXT!')).toBe(true)
  })

  it('does not match ordinary messages', () => {
    expect(isClearTextCommand('please clear the text')).toBe(false)
    expect(isClearTextCommand('clear texts')).toBe(false)
    expect(isClearTextCommand('clear')).toBe(false)
    expect(isClearTextCommand('hello')).toBe(false)
    expect(isClearTextCommand('')).toBe(false)
    expect(isClearTextCommand(null)).toBe(false)
    expect(isClearTextCommand(undefined)).toBe(false)
  })
})
