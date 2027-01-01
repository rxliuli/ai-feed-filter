import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { getAiSettings } from '@/lib/ai/settings'
import { AiFilterPage } from './AiFilterPage'

vi.mock('@/entrypoints/ui/hooks/useAuth', () => ({
  useAuth: () => ({ user: null, isLoading: false }),
}))

vi.mock('@/entrypoints/ui/hooks/useSubscription', () => ({
  useSubscription: () => ({ isPro: false, subscription: null }),
}))

vi.mock('@/entrypoints/ui/components/LoginDialog', () => ({
  useLoginDialog: () => ({ openLoginDialog: vi.fn() }),
}))

vi.mock('@/lib/storage', () => ({
  notifyChange: vi.fn(async () => {}),
}))

function createMemoryBrowserStorage() {
  const store = new Map<string, unknown>()
  return {
    store,
    storage: {
      local: {
        get: vi.fn(async (keys?: string | string[] | null) => {
          if (!keys) return Object.fromEntries(store.entries())
          const list = Array.isArray(keys) ? keys : [keys]
          const out: Record<string, unknown> = {}
          for (const k of list) {
            if (store.has(k)) out[k] = store.get(k)
          }
          return out
        }),
        set: vi.fn(async (items: Record<string, unknown>) => {
          for (const [k, v] of Object.entries(items)) {
            store.set(k, structuredClone(v))
          }
        }),
        remove: vi.fn(async (keys: string | string[]) => {
          const list = Array.isArray(keys) ? keys : [keys]
          for (const k of list) store.delete(k)
        }),
      },
    },
  }
}

function setNativeInputValue(input: HTMLInputElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set
  setter?.call(input, value)
  input.dispatchEvent(new Event('input', { bubbles: true }))
}

async function waitFor(assertion: () => void | Promise<void>, timeoutMs = 3000) {
  const start = Date.now()
  let lastError: unknown
  while (Date.now() - start < timeoutMs) {
    try {
      await assertion()
      return
    } catch (err) {
      lastError = err
      await new Promise((r) => setTimeout(r, 20))
    }
  }
  throw lastError
}

describe('AiFilterPage BYOK custom endpoint & model UI', () => {
  let container: HTMLDivElement
  let root: Root
  let mem: ReturnType<typeof createMemoryBrowserStorage>

  beforeEach(() => {
    mem = createMemoryBrowserStorage()
    ;(globalThis as any).browser = { storage: mem.storage }
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
  })

  afterEach(async () => {
    await act(async () => {
      root.unmount()
    })
    container.remove()
  })

  async function renderPage() {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    await act(async () => {
      root.render(
        <QueryClientProvider client={qc}>
          <AiFilterPage />
        </QueryClientProvider>,
      )
    })
    await waitFor(() => {
      expect(container.textContent).toContain('Bring Your Own API Key (Optional)')
    })
  }

  it('fills OpenCode Go / Console presets, updates privacy host dynamically, validates invalid endpoints, and persists normalized endpoint + model', async () => {
    await renderPage()

    // Expand BYOK card
    const toggleCardBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('Bring Your Own API Key (Optional)'),
    )!
    await act(async () => {
      toggleCardBtn.click()
    })

    // Default privacy notice shows api.typesafe.ai
    expect(container.textContent).toContain('api.typesafe.ai')
    expect(container.textContent).toContain('typesafe.ai')

    // Click OpenCode Go preset -> fills endpoint, model, suggested models, and updates privacy host to opencode.ai
    const openCodeGoBtn = Array.from(container.querySelectorAll('button')).find(
      (b) => b.textContent?.trim() === 'OpenCode Go',
    )!
    await act(async () => {
      openCodeGoBtn.click()
    })

    const endpointInput = container.querySelector('#ai-byok-endpoint') as HTMLInputElement
    const modelInput = container.querySelector('#ai-byok-model') as HTMLInputElement
    const apiKeyInput = container.querySelector('#ai-byok-api-key') as HTMLInputElement

    expect(endpointInput.value).toBe('https://opencode.ai/inference/go/systemone/v1/systemone')
    expect(modelInput.value).toBe('jev-1.16')
    expect(container.textContent).toContain('sent directly to opencode.ai')
    expect(container.textContent).not.toContain('sent directly to api.typesafe.ai')

    // Click suggested model chip jev-1.14
    const jev14Chip = Array.from(container.querySelectorAll('button')).find(
      (b) => b.textContent?.trim() === 'jev-1.14',
    )!
    await act(async () => {
      jev14Chip.click()
    })
    expect(modelInput.value).toBe('jev-1.14')

    // Enter an invalid non-localhost http endpoint and submit -> blocked with inline error
    await act(async () => {
      setNativeInputValue(apiKeyInput, 'oc_live_key')
      setNativeInputValue(endpointInput, 'http://example.com/v1')
    })
    const form = container.querySelector('#ai-byok-panel') as HTMLFormElement
    await act(async () => {
      form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
    })
    expect(container.querySelector('#ai-byok-endpoint-error')?.textContent).toContain('https://')
    expect(endpointInput.getAttribute('aria-invalid')).toBe('true')
    expect((await getAiSettings()).byokApiKey).toBe('')

    // Enter OpenCode Console base URL (without /systemone), clear model, and verify requiresExplicitModel blocks submit
    await act(async () => {
      setNativeInputValue(endpointInput, 'https://opencode.ai/inference/systemone/v1')
      setNativeInputValue(modelInput, '')
    })
    expect(container.querySelector('#ai-byok-endpoint-error')).toBeNull()

    await act(async () => {
      form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
    })
    expect(container.querySelector('#ai-byok-model-error')?.textContent).toContain('OpenCode Console')
    expect(modelInput.getAttribute('aria-invalid')).toBe('true')
    expect((await getAiSettings()).byokApiKey).toBe('')

    // Pick jev-1.13-free -> clears model error and saves normalized endpoint + model
    const jev13FreeChip = Array.from(container.querySelectorAll('button')).find(
      (b) => b.textContent?.trim() === 'jev-1.13-free',
    )!
    await act(async () => {
      jev13FreeChip.click()
    })
    expect(modelInput.value).toBe('jev-1.13-free')
    expect(container.querySelector('#ai-byok-model-error')).toBeNull()

    await act(async () => {
      form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
    })

    // Persisted settings have normalized /systemone URL and chosen model
    await waitFor(() => {
      expect(container.textContent).toContain('BYOK Mode Active')
      expect(container.textContent).toContain('Direct calls to opencode.ai (jev-1.13-free)')
    })
    const saved = await getAiSettings()
    expect(saved.useByok).toBe(true)
    expect(saved.byokApiKey).toBe('oc_live_key')
    expect(saved.byokEndpoint).toBe('https://opencode.ai/inference/systemone/v1/systemone')
    expect(saved.byokModel).toBe('jev-1.13-free')

    // Click TypeSafe AI preset and save -> resets endpoint & model back to defaults
    const typeSafeBtn = Array.from(container.querySelectorAll('button')).find(
      (b) => b.textContent?.trim() === 'TypeSafe AI',
    )!
    await act(async () => {
      typeSafeBtn.click()
    })
    expect(endpointInput.value).toBe('')
    expect(modelInput.value).toBe('')
    await act(async () => {
      form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
    })
    await waitFor(() => {
      expect(container.textContent).toContain('Unlimited direct calls to TypeSafe AI')
    })
    const resetSaved = await getAiSettings()
    expect(resetSaved.byokEndpoint).toBeUndefined()
    expect(resetSaved.byokModel).toBeUndefined()
  })
})
