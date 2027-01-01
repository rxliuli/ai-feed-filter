import fs from 'node:fs'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { launchExtension, type ExtensionHarness } from './helpers/extension'

const IS_LIVE = process.env.E2E_LIVE === '1'

function resolveLiveAuthToken(): string {
  const fromEnv = process.env.E2E_AUTH_TOKEN?.trim()
  if (fromEnv) return fromEnv

  const envLocalPath = path.resolve(import.meta.dirname, '../.env.local')
  if (fs.existsSync(envLocalPath)) {
    for (const line of fs.readFileSync(envLocalPath, 'utf8').split(/\r?\n/)) {
      const m = line.match(/^\s*E2E_AUTH_TOKEN\s*=\s*(.*)\s*$/)
      if (!m) continue
      const val = m[1]!.trim().replace(/^(['"])(.*)\1$/, '$2')
      if (val) return val
    }
  }
  return ''
}

describe.runIf(IS_LIVE)('twitter-filter live production smoke E2E', () => {
  let ext: ExtensionHarness | null = null

  afterEach(async () => {
    if (ext) {
      await ext.close()
      ext = null
    }
  })

  it('verifies production auth, Pro subscription, and real Ask AI generation with zero mocks', async () => {
    const authToken = resolveLiveAuthToken()
    if (!authToken) {
      throw new Error(
        'E2E_AUTH_TOKEN is required when running with E2E_LIVE=1. Set E2E_AUTH_TOKEN in env or packages/twitter-filter/.env.local.',
      )
    }

    ext = await launchExtension()
    await ext.setAuthToken(authToken)

    const page = await ext.openOptions('ask-ai')

    // Verify real /api/auth/me + /api/billing/subscription?refresh=1 succeed and unlock Pro Ask AI
    await page.getByText('Pro plan').waitFor({ state: 'visible', timeout: 20_000 })
    const composer = page.getByPlaceholder('Ask AI to filter anything on any site...')
    await composer.waitFor({ state: 'visible', timeout: 20_000 })

    // Send a minimal deterministic prompt to real POST https://twitter-filter.rxliuli.com/api/ai/ask-rule
    const askResponsePromise = page.waitForResponse(
      (res) => res.url() === 'https://twitter-filter.rxliuli.com/api/ai/ask-rule' && res.request().method() === 'POST',
      { timeout: 45_000 },
    )

    await composer.fill('Collapse Hacker News posts with fewer than 5 points')
    await page.getByRole('button', { name: 'Send' }).click()

    const askResponse = await askResponsePromise
    expect(askResponse.status()).toBe(200)

    const payload = (await askResponse.json()) as {
      success?: boolean
      data?: {
        reply?: string
        cards?: Array<{ kind?: string; platform?: string }>
        retries?: number
      }
    }
    expect(payload.success).toBe(true)
    expect(payload.data?.reply?.length ?? 0).toBeGreaterThan(0)
    expect(payload.data?.cards?.length ?? 0).toBeGreaterThan(0)

    // Verify UI renders a valid actionable card with no error text
    await page.getByText('Expression Rule', { exact: true }).waitFor({ state: 'visible', timeout: 10_000 })
    await page.getByText('Valid', { exact: true }).waitFor({ state: 'visible' })
    expect(await page.getByText(/^Error:/).count()).toBe(0)

    expect(ext.diagnostics.consoleErrors).toEqual([])
    expect(ext.diagnostics.pageErrors).toEqual([])
    expect(ext.diagnostics.failedApiRequests).toEqual([])
  })
})
