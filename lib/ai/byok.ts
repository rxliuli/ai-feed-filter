import type { AiFilterSettings } from './types'

export const DEFAULT_BYOK_ENDPOINT = 'https://api.typesafe.ai/v1/systemone'
export const DEFAULT_BYOK_MODEL = 'jev-latest'
export const DEFAULT_BYOK_HOST = 'api.typesafe.ai'

export type ByokPresetId = 'typesafe' | 'opencode-go' | 'opencode-console'

export interface ByokProviderPreset {
  id: ByokPresetId
  label: string
  /** Stored endpoint value (empty string means default TypeSafe AI endpoint) */
  endpoint: string
  /** Normalized full endpoint URL used for matching */
  normalizedEndpoint: string
  /** Default model filled when choosing this preset (empty string means default jev-latest) */
  defaultModel: string
  /** Common supported model IDs for quick selection */
  suggestedModels: readonly string[]
  docsUrl: string
  docsLabel: string
  keyPlaceholder: string
  requiresExplicitModel?: boolean
}

export const BYOK_PROVIDER_PRESETS: readonly ByokProviderPreset[] = [
  {
    id: 'typesafe',
    label: 'TypeSafe AI',
    endpoint: '',
    normalizedEndpoint: DEFAULT_BYOK_ENDPOINT,
    defaultModel: '',
    suggestedModels: [DEFAULT_BYOK_MODEL],
    docsUrl: 'https://typesafe.ai',
    docsLabel: 'typesafe.ai',
    keyPlaceholder: 'apikey_...',
  },
  {
    id: 'opencode-go',
    label: 'OpenCode Go',
    endpoint: 'https://opencode.ai/inference/go/systemone/v1/systemone',
    normalizedEndpoint: 'https://opencode.ai/inference/go/systemone/v1/systemone',
    defaultModel: 'jev-1.16',
    suggestedModels: ['jev-1.16', 'jev-1.14', 'gemini-decision-1', 'gemini-decision-2', 'gpt-6-luna-decision'],
    docsUrl: 'https://opencode.ai',
    docsLabel: 'opencode.ai',
    keyPlaceholder: 'Enter OpenCode API key...',
    requiresExplicitModel: true,
  },
  {
    id: 'opencode-console',
    label: 'OpenCode Console',
    endpoint: 'https://opencode.ai/inference/systemone/v1/systemone',
    normalizedEndpoint: 'https://opencode.ai/inference/systemone/v1/systemone',
    defaultModel: 'jev-1.16',
    suggestedModels: [
      'jev-1.16',
      'jev-1.14',
      'jev-1.13',
      'jev-1.13-free',
      'gemini-decision-1',
      'gemini-decision-2',
      'gpt-6-luna-decision',
    ],
    docsUrl: 'https://opencode.ai',
    docsLabel: 'opencode.ai',
    keyPlaceholder: 'Enter OpenCode API key...',
    requiresExplicitModel: true,
  },
]

export type NormalizeByokEndpointResult =
  | { ok: true; url: string; host: string; isDefault: boolean }
  | { ok: false; error: string }

function isLocalProxyHost(hostname: string): boolean {
  const lower = hostname.toLowerCase()
  return lower === 'localhost' || lower === '127.0.0.1' || lower === '[::1]' || lower === '::1'
}

/**
 * Normalize and validate a custom System One endpoint URL.
 * - Blank/omitted values resolve to the default TypeSafe AI endpoint.
 * - Accepts both full endpoints (`.../systemone`) and base URLs (`.../v1`, auto-appending `/systemone`).
 * - Allows only `https://`, plus `http://localhost` / `http://127.0.0.1` for local self-hosted proxies.
 */
export function normalizeByokEndpoint(raw?: string): NormalizeByokEndpointResult {
  const trimmed = raw?.trim() ?? ''
  if (!trimmed) {
    return {
      ok: true,
      url: DEFAULT_BYOK_ENDPOINT,
      host: DEFAULT_BYOK_HOST,
      isDefault: true,
    }
  }

  let parsed: URL
  try {
    parsed = new URL(trimmed)
  } catch {
    return {
      ok: false,
      error:
        'Enter a valid URL starting with https:// (for example, https://opencode.ai/inference/go/systemone/v1/systemone).',
    }
  }

  if (parsed.username || parsed.password) {
    return {
      ok: false,
      error: 'Endpoint URL must not include embedded credentials.',
    }
  }

  const isHttps = parsed.protocol === 'https:'
  const isLocalHttp = parsed.protocol === 'http:' && isLocalProxyHost(parsed.hostname)
  if (!isHttps && !isLocalHttp) {
    return {
      ok: false,
      error: 'Endpoint must use https:// (or http://localhost / http://127.0.0.1 for local proxies).',
    }
  }

  if (!parsed.hostname) {
    return {
      ok: false,
      error: 'Enter a valid endpoint hostname.',
    }
  }

  const trimmedPath = parsed.pathname.replace(/\/+$/, '')
  parsed.pathname = trimmedPath.endsWith('/systemone') ? trimmedPath : `${trimmedPath}/systemone`
  parsed.hash = ''

  const url = parsed.toString()
  return {
    ok: true,
    url,
    host: parsed.host,
    isDefault: url === DEFAULT_BYOK_ENDPOINT,
  }
}

export function resolveByokModel(raw?: string): string {
  const trimmed = raw?.trim() ?? ''
  return trimmed || DEFAULT_BYOK_MODEL
}

export function matchByokPreset(endpoint?: string): ByokProviderPreset | null {
  const normalized = normalizeByokEndpoint(endpoint)
  if (!normalized.ok) return null
  return BYOK_PROVIDER_PRESETS.find((preset) => preset.normalizedEndpoint === normalized.url) ?? null
}

export interface ByokTargetSummary {
  url: string
  host: string
  model: string
  isDefaultEndpoint: boolean
  isDefaultModel: boolean
  isCustom: boolean
}

export function getByokTargetSummary(
  settings: Pick<AiFilterSettings, 'byokEndpoint' | 'byokModel'>,
): ByokTargetSummary {
  const normalized = normalizeByokEndpoint(settings.byokEndpoint)
  const url = normalized.ok ? normalized.url : DEFAULT_BYOK_ENDPOINT
  const host = normalized.ok ? normalized.host : DEFAULT_BYOK_HOST
  const isDefaultEndpoint = normalized.ok ? normalized.isDefault : true
  const model = resolveByokModel(settings.byokModel)
  const isDefaultModel = model === DEFAULT_BYOK_MODEL
  return {
    url,
    host,
    model,
    isDefaultEndpoint,
    isDefaultModel,
    isCustom: !isDefaultEndpoint || !isDefaultModel,
  }
}

/**
 * Deterministic cache scope for AI score caching.
 * Returns `undefined` for shared-server and default TypeSafe AI (`api.typesafe.ai` + `jev-latest`)
 * to preserve existing cache keys, and scopes custom BYOK endpoints/models to avoid cross-model collisions.
 */
export function getAiProviderCacheScope(
  settings: Pick<AiFilterSettings, 'useByok' | 'byokApiKey' | 'byokEndpoint' | 'byokModel'>,
): string | undefined {
  if (!settings.useByok || settings.byokApiKey.trim().length === 0) {
    return undefined
  }
  const normalized = normalizeByokEndpoint(settings.byokEndpoint)
  const model = resolveByokModel(settings.byokModel)
  if (!normalized.ok) {
    return `byok::invalid::${settings.byokEndpoint?.trim() ?? ''}::${model}`
  }
  if (normalized.isDefault && model === DEFAULT_BYOK_MODEL) {
    return undefined
  }
  return `byok::${normalized.url}::${model}`
}
