import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { chromium, type BrowserContext, type Page, type Worker } from 'playwright'

export const EXTENSION_DIR = path.resolve(import.meta.dirname, '../../.output/chrome-mv3')

export interface ExtensionDiagnostics {
  consoleErrors: string[]
  pageErrors: string[]
  failedApiRequests: Array<{ method: string; url: string; status: number }>
}

export interface ExtensionHarness {
  context: BrowserContext
  serviceWorker: Worker
  extensionId: string
  userDataDir: string
  diagnostics: ExtensionDiagnostics
  openOptions: (tab?: string) => Promise<Page>
  openSidePanel: () => Promise<Page>
  setAuthToken: (token: string | null) => Promise<void>
  setStorage: (items: Record<string, unknown>) => Promise<void>
  getStorage: <T = Record<string, unknown>>(keys?: string | string[] | null) => Promise<T>
  clearStorage: () => Promise<void>
  resetDiagnostics: () => void
  attachPageDiagnostics: (page: Page) => void
  close: () => Promise<void>
}

export async function launchExtension(options?: {
  extensionDir?: string
  headless?: boolean
}): Promise<ExtensionHarness> {
  const extensionDir = options?.extensionDir ?? EXTENSION_DIR
  const manifestPath = path.join(extensionDir, 'manifest.json')
  if (!fs.existsSync(manifestPath)) {
    throw new Error(
      `Built Chrome MV3 extension not found at ${extensionDir}. Run "pnpm --filter twitter-filter build" first.`,
    )
  }

  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tf-mv3-e2e-'))
  const headless = options?.headless ?? process.env.E2E_HEADED !== '1'

  const context = await chromium.launchPersistentContext(userDataDir, {
    channel: 'chromium',
    headless,
    args: [
      `--disable-extensions-except=${extensionDir}`,
      `--load-extension=${extensionDir}`,
      '--no-first-run',
      '--no-default-browser-check',
      '--use-mock-keychain',
      '--password-store=basic',
    ],
  })

  try {
    let serviceWorker = context.serviceWorkers()[0]
    if (!serviceWorker) {
      serviceWorker = await context.waitForEvent('serviceworker', { timeout: 15_000 })
    }
    const extensionId = new URL(serviceWorker.url()).host

    const diagnostics: ExtensionDiagnostics = {
      consoleErrors: [],
      pageErrors: [],
      failedApiRequests: [],
    }

    const trackedPages = new WeakSet<Page>()

    const attachPageDiagnostics = (page: Page) => {
      if (trackedPages.has(page)) return
      trackedPages.add(page)

      page.on('console', (msg) => {
        if (msg.type() === 'error') {
          diagnostics.consoleErrors.push(`[${page.url()}] ${msg.text()}`)
        }
      })
      page.on('pageerror', (err) => {
        diagnostics.pageErrors.push(`[${page.url()}] ${err.message}`)
      })
      page.on('response', (res) => {
        const url = res.url()
        if (url.startsWith('https://twitter-filter.rxliuli.com/api/') && res.status() >= 400) {
          diagnostics.failedApiRequests.push({
            method: res.request().method(),
            url,
            status: res.status(),
          })
        }
      })
    }

    context.on('page', attachPageDiagnostics)
    for (const existing of context.pages()) {
      attachPageDiagnostics(existing)
    }

    const openOptions = async (tab?: string) => {
      const page = await context.newPage()
      attachPageDiagnostics(page)
      const hash = tab ? `#/${tab.replace(/^#?\/?/, '')}` : ''
      await page.goto(`chrome-extension://${extensionId}/options.html${hash}`, {
        waitUntil: 'domcontentloaded',
      })
      return page
    }

    const openSidePanel = async () => {
      const page = await context.newPage()
      attachPageDiagnostics(page)
      await page.goto(`chrome-extension://${extensionId}/sidepanel.html`, {
        waitUntil: 'domcontentloaded',
      })
      return page
    }

    const setStorage = async (items: Record<string, unknown>) => {
      await serviceWorker.evaluate(async (payload) => {
        await (globalThis as any).chrome.storage.local.set(payload)
      }, items)
    }

    const getStorage = async <T = Record<string, unknown>>(keys?: string | string[] | null): Promise<T> => {
      return serviceWorker.evaluate(async (k) => {
        return (await (globalThis as any).chrome.storage.local.get(k ?? null)) as T
      }, keys ?? null)
    }

    const clearStorage = async () => {
      await serviceWorker.evaluate(async () => {
        await (globalThis as any).chrome.storage.local.clear()
      })
    }

    const setAuthToken = async (token: string | null) => {
      await serviceWorker.evaluate(async (nextToken) => {
        const storage = (globalThis as any).chrome.storage.local
        if (nextToken === null) {
          await storage.remove('filter-auth-token')
        } else {
          await storage.set({ 'filter-auth-token': nextToken })
        }
      }, token)
    }

    const resetDiagnostics = () => {
      diagnostics.consoleErrors.length = 0
      diagnostics.pageErrors.length = 0
      diagnostics.failedApiRequests.length = 0
    }

    const close = async () => {
      try {
        await context.close()
      } finally {
        fs.rmSync(userDataDir, { recursive: true, force: true })
      }
    }

    return {
      context,
      serviceWorker,
      extensionId,
      userDataDir,
      diagnostics,
      openOptions,
      openSidePanel,
      setAuthToken,
      setStorage,
      getStorage,
      clearStorage,
      resetDiagnostics,
      attachPageDiagnostics,
      close,
    }
  } catch (err) {
    await context.close().catch(() => {})
    fs.rmSync(userDataDir, { recursive: true, force: true })
    throw err
  }
}
