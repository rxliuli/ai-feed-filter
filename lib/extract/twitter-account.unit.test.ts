import { describe, it, expect } from 'vitest'
import { readFile } from 'fs/promises'
import { resolve } from 'path'
import { parseTwitterAccountInfo } from './twitter-account'

describe('parseTwitterAccountInfo', () => {
  it('should extract account info from __INITIAL_STATE__ text', async () => {
    const text = await readFile(resolve(__dirname, 'assets/__INITIAL_STATE__.txt'), 'utf-8')
    const info = parseTwitterAccountInfo(text)
    expect(info).not.toBeNull()
    expect(info!.createdAt).toBe('2023-09-15T00:28:12.000Z')
    expect(info!.followersCount).toBe(207)
  })

  it('should return null for text without __INITIAL_STATE__', () => {
    expect(parseTwitterAccountInfo('some random text')).toBeNull()
  })

  it('should return null when created_at is missing', () => {
    const text = 'window.__INITIAL_STATE__={"followers_count":100}'
    expect(parseTwitterAccountInfo(text)).toBeNull()
  })

  it('should return null when followers_count is missing', () => {
    const text = 'window.__INITIAL_STATE__={"created_at":"2023-01-01T00:00:00.000Z"}'
    expect(parseTwitterAccountInfo(text)).toBeNull()
  })
})
