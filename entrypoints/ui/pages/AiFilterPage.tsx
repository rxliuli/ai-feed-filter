import { useRef, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import {
  SparklesIcon,
  PlusIcon,
  CheckIcon,
  Trash2Icon,
  KeyRoundIcon,
  EyeIcon,
  EyeOffIcon,
  FlaskConicalIcon,
  XIcon,
  PencilIcon,
  LogInIcon,
  ShieldCheckIcon,
  ChevronDownIcon,
  ChevronUpIcon,
} from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Switch } from '@/components/ui/switch'
import { Badge } from '@/components/ui/badge'
import { Input } from '@/components/ui/input'
import { Textarea } from '@/components/ui/textarea'
import { Label } from '@/components/ui/label'
import { Progress } from '@/components/ui/progress'
import {
  ResponsiveDialog,
  ResponsiveDialogContent,
  ResponsiveDialogFooter,
  ResponsiveDialogHeader,
  ResponsiveDialogTitle,
} from '@/components/ui/responsive-dialog'
import { useAuth } from '@/entrypoints/ui/hooks/useAuth'
import { useSubscription } from '@/entrypoints/ui/hooks/useSubscription'
import { useLoginDialog } from '@/entrypoints/ui/components/LoginDialog'
import { notifyChange } from '@/lib/storage'
import { getAiUsage } from '@/lib/api/filter-server'
import {
  applyByokSettingsChange,
  getAiSettings,
  getCachedAiUsage,
  hasActiveByok,
  saveAiSettings,
  setCachedAiUsage,
} from '@/lib/ai/settings'
import {
  BYOK_PROVIDER_PRESETS,
  DEFAULT_BYOK_ENDPOINT,
  DEFAULT_BYOK_MODEL,
  getByokTargetSummary,
  matchByokPreset,
  normalizeByokEndpoint,
  type ByokProviderPreset,
} from '@/lib/ai/byok'
import {
  BUILTIN_AI_PRESETS,
  CUSTOM_TOPIC_TEMPLATES,
  DEFAULT_AI_THRESHOLD,
  MAX_FREE_CUSTOM_AI_TOPICS,
  type CustomTopicTemplate,
} from '@/lib/ai/presets'
import {
  FREE_DAILY_AI_CREDITS,
  PRO_DAILY_AI_CREDITS,
  estimatePostsFromCredits,
  getAiUsagePercent,
  resolveAiCreditUsage,
} from '@/lib/ai/quota'
import { testSingleTweetWithAi } from '@/lib/ai/provider'
import type { AiDisplayMode, AiFilterSettings, AiTopicConfig } from '@/lib/ai/types'

const DISPLAY_MODE_OPTIONS: Array<{ value: AiDisplayMode; label: string; hint: string }> = [
  {
    value: 'collapsed',
    label: 'Collapse',
    hint: 'Compact one-line banner with Show and Not <Topic> buttons (counted as Collapsed)',
  },
  {
    value: 'hidden',
    label: 'Hide',
    hint: 'Completely remove matching tweets from your timeline (counted as Hidden)',
  },
]

function formatResetCountdown(resetAt: string): string {
  const diffMs = new Date(resetAt).getTime() - Date.now()
  if (!Number.isFinite(diffMs) || diffMs <= 0) return 'soon'
  const totalMinutes = Math.ceil(diffMs / 60_000)
  const hours = Math.floor(totalMinutes / 60)
  const minutes = totalMinutes % 60
  if (hours <= 0) return `in ${minutes}m`
  return `in ${hours}h ${minutes}m`
}

interface TopicEditorDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  initialTopic: AiTopicConfig | null
  initialTemplate?: CustomTopicTemplate | null
  settings: AiFilterSettings
  canTest: boolean
  onSave: (topic: AiTopicConfig) => void
}

function TopicEditorDialog({
  open,
  onOpenChange,
  initialTopic,
  initialTemplate,
  settings,
  canTest,
  onSave,
}: TopicEditorDialogProps) {
  const [name, setName] = useState(initialTopic?.name ?? initialTemplate?.name ?? '')
  const [prompt, setPrompt] = useState(initialTopic?.prompt ?? initialTemplate?.prompt ?? '')
  const [selectedTemplateId, setSelectedTemplateId] = useState<string | null>(
    !initialTopic && initialTemplate ? initialTemplate.id : null,
  )
  const [sampleTweet, setSampleTweet] = useState('')
  const [testResult, setTestResult] = useState<{ score: number; matched: boolean } | null>(null)
  const [testError, setTestError] = useState<string | null>(null)
  const [testing, setTesting] = useState(false)

  const handleSelectTemplate = (tpl: CustomTopicTemplate) => {
    setSelectedTemplateId(tpl.id)
    setName(tpl.name)
    setPrompt(tpl.prompt)
    setTestResult(null)
    setTestError(null)
  }

  const handleTest = async () => {
    if (!prompt.trim() || !sampleTweet.trim()) return
    setTesting(true)
    setTestError(null)
    setTestResult(null)
    try {
      const draft: AiTopicConfig = {
        id: initialTopic?.id ?? 'draft-topic',
        name: name.trim() || 'Custom Topic',
        description: prompt.trim(),
        prompt: prompt.trim(),
        enabled: true,
        threshold: DEFAULT_AI_THRESHOLD,
        negativeExamples: initialTopic?.negativeExamples ?? [],
        matched: initialTopic?.matched ?? 0,
      }
      const res = await testSingleTweetWithAi(sampleTweet.trim(), draft, settings)
      if (res.authRequired) {
        setTestError('Sign in or configure a BYOK API key to test.')
      } else if (res.quotaExhausted) {
        setTestError('Daily quota reached. Try again after reset or use your own API key.')
      } else if (res.error) {
        setTestError(res.error)
      } else {
        setTestResult({ score: res.score, matched: res.score >= DEFAULT_AI_THRESHOLD })
      }
    } catch (err) {
      setTestError(err instanceof Error ? err.message : 'Test failed')
    } finally {
      setTesting(false)
    }
  }

  const handleSubmit = (e?: React.FormEvent) => {
    e?.preventDefault()
    const trimmedName = name.trim()
    const trimmedPrompt = prompt.trim()
    if (!trimmedName || !trimmedPrompt) return

    const topic: AiTopicConfig = {
      id: initialTopic?.id ?? `custom_${Date.now().toString(36)}`,
      name: trimmedName,
      description: trimmedPrompt,
      prompt: trimmedPrompt,
      enabled: initialTopic?.enabled ?? true,
      threshold: DEFAULT_AI_THRESHOLD,
      negativeExamples: initialTopic?.negativeExamples ?? [],
      matched: initialTopic?.matched ?? 0,
    }
    onSave(topic)
    onOpenChange(false)
  }

  return (
    <ResponsiveDialog open={open} onOpenChange={onOpenChange}>
      <ResponsiveDialogContent className="sm:max-w-lg">
        <form onSubmit={handleSubmit}>
          <ResponsiveDialogHeader>
            <ResponsiveDialogTitle>{initialTopic ? 'Edit Custom Topic' : 'Add Custom Topic'}</ResponsiveDialogTitle>
            <p className="text-sm text-muted-foreground">
              Describe what you want filtered in plain language. TypeSafe AI evaluates meaning, not just exact keywords.
            </p>
          </ResponsiveDialogHeader>

          <div className="space-y-4 py-3">
            {!initialTopic && (
              <div className="space-y-1.5">
                <p id="ai-quick-templates-label" className="text-xs font-medium text-muted-foreground">
                  Quick templates <span className="font-normal">(click to prefill)</span>
                </p>
                <div role="group" aria-labelledby="ai-quick-templates-label" className="flex flex-wrap gap-1.5">
                  {CUSTOM_TOPIC_TEMPLATES.map((tpl) => {
                    const isSelected = selectedTemplateId === tpl.id
                    return (
                      <button
                        key={tpl.id}
                        type="button"
                        aria-pressed={isSelected}
                        onClick={() => handleSelectTemplate(tpl)}
                        className={`inline-flex items-center gap-1 min-h-7 rounded-full border px-2.5 py-1 text-xs font-medium transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring ${
                          isSelected
                            ? 'border-primary bg-primary/10 text-primary'
                            : 'border-border bg-background text-foreground hover:bg-muted/60'
                        }`}
                      >
                        {isSelected ? (
                          <CheckIcon className="h-3 w-3 shrink-0" aria-hidden="true" />
                        ) : (
                          <PlusIcon className="h-3 w-3 shrink-0 text-muted-foreground" aria-hidden="true" />
                        )}
                        {tpl.name}
                      </button>
                    )
                  })}
                </div>
              </div>
            )}

            <div className="space-y-1.5">
              <Label htmlFor="ai-topic-name">Topic name</Label>
              <Input
                id="ai-topic-name"
                name="topicName"
                placeholder="e.g. GTA 6 Spoilers"
                value={name}
                onChange={(e) => {
                  setName(e.target.value)
                  setSelectedTemplateId(null)
                }}
                maxLength={48}
                required
              />
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="ai-topic-prompt">What should be filtered?</Label>
              <Textarea
                id="ai-topic-prompt"
                name="topicPrompt"
                placeholder="e.g. Spoilers, leaks, or plot details about GTA 6 story, map, or characters"
                aria-describedby="ai-topic-prompt-hint"
                value={prompt}
                onChange={(e) => {
                  setPrompt(e.target.value)
                  setSelectedTemplateId(null)
                }}
                rows={3}
                maxLength={300}
                required
              />
              <div className="flex items-start justify-between gap-3 text-[11px] text-muted-foreground">
                <p id="ai-topic-prompt-hint">
                  Evaluates post text only. For author, bio, or blocked accounts, use Rules or Ask AI.
                </p>
                <span className="shrink-0 tabular-nums">{prompt.length}/300</span>
              </div>
            </div>

            {/* Live sample tweet tester */}
            <div className="rounded-md border bg-muted/30 p-3 space-y-2">
              <div className="flex items-center justify-between">
                <Label htmlFor="ai-sample-tweet" className="text-xs flex items-center gap-1.5">
                  <FlaskConicalIcon className="h-3.5 w-3.5" aria-hidden="true" />
                  Test on a sample post
                </Label>
                {testResult && (
                  <Badge variant={testResult.matched ? 'destructive' : 'secondary'} className="text-xs">
                    {Math.round(testResult.score * 100)}% · {testResult.matched ? 'Would filter' : 'Would keep'}
                  </Badge>
                )}
              </div>
              <div className="flex gap-2">
                <Input
                  id="ai-sample-tweet"
                  name="sampleTweet"
                  placeholder="Paste a sample post to preview the AI confidence score..."
                  value={sampleTweet}
                  onChange={(e) => setSampleTweet(e.target.value)}
                  className="text-base md:text-xs h-9 md:h-8"
                />
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  className="h-8 shrink-0"
                  disabled={!canTest || !prompt.trim() || !sampleTweet.trim() || testing}
                  onClick={handleTest}
                >
                  {testing ? 'Testing...' : 'Test'}
                </Button>
              </div>
              {!canTest && (
                <p className="text-xs text-muted-foreground">Sign in or add a BYOK API key to run live tests.</p>
              )}
              {testError && (
                <p role="alert" className="text-xs text-destructive">
                  {testError}
                </p>
              )}
            </div>
          </div>

          <ResponsiveDialogFooter>
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
              Cancel
            </Button>
            <Button type="submit" disabled={!name.trim() || !prompt.trim()}>
              {initialTopic ? 'Save Changes' : 'Add Topic'}
            </Button>
          </ResponsiveDialogFooter>
        </form>
      </ResponsiveDialogContent>
    </ResponsiveDialog>
  )
}

export function AiFilterPage() {
  const qc = useQueryClient()
  const { user, isLoading: authLoading } = useAuth()
  const { isPro, subscription } = useSubscription()
  const { openLoginDialog } = useLoginDialog()

  const [editorOpen, setEditorOpen] = useState(false)
  const [editingTopic, setEditingTopic] = useState<AiTopicConfig | null>(null)
  const [draftTemplate, setDraftTemplate] = useState<CustomTopicTemplate | null>(null)
  const [expandedCorrections, setExpandedCorrections] = useState<Record<string, boolean>>({})
  const [byokOpen, setByokOpen] = useState(false)
  const [byokInput, setByokInput] = useState<string | null>(null)
  const [byokEndpointInput, setByokEndpointInput] = useState<string | null>(null)
  const [byokModelInput, setByokModelInput] = useState<string | null>(null)
  const [endpointError, setEndpointError] = useState<string | null>(null)
  const [modelError, setModelError] = useState<string | null>(null)
  const [showKey, setShowKey] = useState(false)
  const endpointInputRef = useRef<HTMLInputElement>(null)
  const modelInputRef = useRef<HTMLInputElement>(null)
  const byokSectionRef = useRef<HTMLDivElement>(null)

  const { data: settings } = useQuery({
    queryKey: ['ai-settings'],
    queryFn: getAiSettings,
  })

  const byokActive = Boolean(settings && hasActiveByok(settings))
  const canUseAi = Boolean(user) || byokActive

  const { data: usage } = useQuery({
    queryKey: ['ai-usage'],
    enabled: Boolean(user) && !byokActive,
    queryFn: async () => {
      try {
        const fresh = await getAiUsage()
        await setCachedAiUsage(fresh)
        return fresh
      } catch {
        return await getCachedAiUsage()
      }
    },
    staleTime: 15_000,
  })

  const updateMutation = useMutation({
    mutationFn: async (next: AiFilterSettings) => {
      await saveAiSettings(next)
      await notifyChange('ai')
      return next
    },
    onSuccess: (next) => {
      qc.setQueryData(['ai-settings'], next)
    },
  })

  if (!settings) {
    return (
      <div className="space-y-4">
        <h2 className="text-base font-semibold">AI Filter</h2>
        <p className="text-sm text-muted-foreground">Loading AI filter settings...</p>
      </div>
    )
  }

  const presetCategoryById = new Map(BUILTIN_AI_PRESETS.map((p) => [p.id, p.category]))
  const builtinTopics = settings.topics.filter((t) => Boolean(t.presetId))
  const noiseTopics = builtinTopics.filter((t) => presetCategoryById.get(t.id) !== 'topic')
  const mutedTopics = builtinTopics.filter((t) => presetCategoryById.get(t.id) === 'topic')
  const customTopics = settings.topics.filter((t) => !t.presetId)
  const featuredTemplates = CUSTOM_TOPIC_TEMPLATES.filter((t) => t.featured)
  const enabledCustomCount = customTopics.filter((t) => t.enabled).length
  const maxCustomTopics = byokActive
    ? Infinity
    : (subscription?.entitlements.maxCustomAiTopics ?? (isPro ? 10 : MAX_FREE_CUSTOM_AI_TOPICS))
  const customTopicLimitReached = !byokActive && customTopics.length >= maxCustomTopics
  const enabledCount = settings.topics.filter((t) => t.enabled).length

  const updateTopic = (id: string, patch: Partial<AiTopicConfig>) => {
    updateMutation.mutate({
      ...settings,
      topics: settings.topics.map((t) => (t.id === id ? { ...t, ...patch } : t)),
    })
  }

  const removeNegativeExample = (topicId: string, index: number) => {
    const topic = settings.topics.find((t) => t.id === topicId)
    if (!topic) return
    updateTopic(topicId, {
      negativeExamples: topic.negativeExamples.filter((_, i) => i !== index),
    })
    toast.success('Removed correction example')
  }

  const enableTopicAfterLogin = async (topicId: string, topicName: string) => {
    const latest = await getAiSettings()
    const next: AiFilterSettings = {
      ...latest,
      topics: latest.topics.map((t) => (t.id === topicId ? { ...t, enabled: true } : t)),
    }
    updateMutation.mutate(next, {
      onSuccess: () => {
        toast.success(`Enabled "${topicName}"`)
      },
    })
  }

  const saveCustomTopic = (topic: AiTopicConfig) => {
    const exists = settings.topics.some((t) => t.id === topic.id)
    if (!exists && customTopicLimitReached) {
      toast.error(
        import.meta.env.SAFARI && !isPro
          ? `Up to ${MAX_FREE_CUSTOM_AI_TOPICS} custom topic is supported. Delete the existing one or use your own API key (BYOK).`
          : `Free plan supports up to ${MAX_FREE_CUSTOM_AI_TOPICS} custom topic. Delete the existing one or use your own API key (BYOK).`,
      )
      return
    }
    const shouldIntercept = !exists && topic.enabled && !canUseAi
    const exceedsActiveCustomLimit = !exists && topic.enabled && !byokActive && enabledCustomCount >= maxCustomTopics
    const topicToSave = shouldIntercept || exceedsActiveCustomLimit ? { ...topic, enabled: false } : topic
    const nextTopics = exists
      ? settings.topics.map((t) => (t.id === topicToSave.id ? topicToSave : t))
      : [...settings.topics, topicToSave]
    updateMutation.mutate({ ...settings, topics: nextTopics })
    toast.success(exists ? `Updated "${topicToSave.name}"` : `Added "${topicToSave.name}"`)
    if (shouldIntercept) {
      openLoginDialog({
        onSuccess: () => {
          void enableTopicAfterLogin(topicToSave.id, topicToSave.name)
        },
      })
    }
  }

  const deleteCustomTopic = (topic: AiTopicConfig) => {
    updateMutation.mutate({
      ...settings,
      topics: settings.topics.filter((t) => t.id !== topic.id),
    })
    toast.success(`Deleted "${topic.name}"`)
  }

  const effectiveByokInput = byokInput ?? settings.byokApiKey
  const effectiveByokEndpoint = byokEndpointInput ?? settings.byokEndpoint ?? ''
  const effectiveByokModel = byokModelInput ?? settings.byokModel ?? ''
  const savedByokTarget = getByokTargetSummary(settings)
  const matchedByokPreset = matchByokPreset(effectiveByokEndpoint)
  const endpointPreview = normalizeByokEndpoint(effectiveByokEndpoint)
  const privacyHost = endpointPreview.ok ? endpointPreview.host : savedByokTarget.host
  const isCustomEndpointDraft = endpointPreview.ok
    ? !endpointPreview.isDefault
    : effectiveByokEndpoint.trim().length > 0

  const openByokPanel = () => {
    setByokOpen(true)
    requestAnimationFrame(() => {
      byokSectionRef.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' })
    })
  }

  const handleSelectByokPreset = (preset: ByokProviderPreset) => {
    setByokEndpointInput(preset.endpoint)
    setByokModelInput(preset.defaultModel)
    setEndpointError(null)
    setModelError(null)
  }

  const handleSaveByok = (e: React.FormEvent) => {
    e.preventDefault()
    const normalized = normalizeByokEndpoint(effectiveByokEndpoint)
    if (!normalized.ok) {
      setEndpointError(normalized.error)
      endpointInputRef.current?.focus()
      return
    }
    setEndpointError(null)

    const matchedOnSave = matchByokPreset(normalized.url)
    const trimmedModel = effectiveByokModel.trim() || undefined
    if (matchedOnSave?.requiresExplicitModel && !trimmedModel) {
      setModelError(
        `${matchedOnSave.label} requires an explicit model ID (for example, ${matchedOnSave.defaultModel}).`,
      )
      modelInputRef.current?.focus()
      return
    }
    setModelError(null)

    const trimmedKey = effectiveByokInput.trim()
    const nextEndpoint = normalized.isDefault ? undefined : normalized.url
    const nextModel = normalized.isDefault && trimmedModel === DEFAULT_BYOK_MODEL ? undefined : trimmedModel

    const { next, disabledTopics, trimmedCustomTopics } = applyByokSettingsChange(
      settings,
      {
        byokApiKey: trimmedKey,
        useByok: trimmedKey.length > 0,
        byokEndpoint: nextEndpoint,
        byokModel: nextModel,
      },
      Boolean(user),
    )
    updateMutation.mutate(next)
    setByokInput(null)
    setByokEndpointInput(null)
    setByokModelInput(null)

    const hadKey = settings.byokApiKey.trim().length > 0
    if (trimmedKey) {
      const targetLabel =
        normalized.isDefault && !nextModel
          ? 'BYOK API key saved'
          : `BYOK settings saved (${normalized.host} · ${nextModel ?? DEFAULT_BYOK_MODEL})`
      toast.success(targetLabel)
    } else if (disabledTopics) {
      toast.info('API key cleared and AI topics disabled.')
    } else if (trimmedCustomTopics) {
      toast.info(`API key cleared — extra custom topics were disabled (Free limit: ${MAX_FREE_CUSTOM_AI_TOPICS}).`)
    } else if (hadKey) {
      toast.success('API key cleared')
    } else {
      toast.success('BYOK settings saved')
    }
  }
  const fallbackLimitCredits =
    subscription?.entitlements.dailyAiCreditLimit ?? (isPro ? PRO_DAILY_AI_CREDITS : FREE_DAILY_AI_CREDITS)
  const creditUsage = resolveAiCreditUsage(usage, fallbackLimitCredits)
  const effectiveTopicCount = Math.max(1, enabledCount)
  const quotaPct = getAiUsagePercent(usage, fallbackLimitCredits)
  const estimatedRemainingPosts = estimatePostsFromCredits(
    creditUsage.remaining,
    effectiveTopicCount,
    creditUsage.baseCostPerPost,
    creditUsage.costPerTopic,
  )
  const estimatedDailyCapacity = estimatePostsFromCredits(
    creditUsage.limit,
    effectiveTopicCount,
    creditUsage.baseCostPerPost,
    creditUsage.costPerTopic,
  )
  const estimatedSingleTopicRemaining = estimatePostsFromCredits(
    creditUsage.remaining,
    1,
    creditUsage.baseCostPerPost,
    creditUsage.costPerTopic,
  )
  const estimatedEightTopicCapacity = estimatePostsFromCredits(
    creditUsage.limit,
    8,
    creditUsage.baseCostPerPost,
    creditUsage.costPerTopic,
  )
  const isQuotaExhausted = Boolean(usage) && estimatedRemainingPosts <= 0
  const canFallbackToFewerTopics = isQuotaExhausted && enabledCount > 1 && estimatedSingleTopicRemaining > 0

  const renderTopicCard = (topic: AiTopicConfig, isCustom: boolean) => {
    const showCorrections = Boolean(expandedCorrections[topic.id])
    return (
      <div key={topic.id} className="rounded-lg border px-4 py-3 space-y-2.5">
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0 space-y-0.5">
            <div className="flex items-center gap-2 flex-wrap">
              <span className="text-sm font-medium">{topic.name}</span>
              {topic.matched > 0 && (
                <Badge variant="secondary" className="text-[11px] font-normal px-1.5 py-0">
                  {topic.matched.toLocaleString()} filtered
                </Badge>
              )}
              {topic.negativeExamples.length > 0 && (
                <button
                  type="button"
                  onClick={() => setExpandedCorrections((prev) => ({ ...prev, [topic.id]: !prev[topic.id] }))}
                  className="inline-flex items-center gap-0.5 text-[11px] text-muted-foreground hover:text-foreground underline-offset-2 hover:underline"
                >
                  {topic.negativeExamples.length} correction{topic.negativeExamples.length > 1 ? 's' : ''}
                  {showCorrections ? <ChevronUpIcon className="h-3 w-3" /> : <ChevronDownIcon className="h-3 w-3" />}
                </button>
              )}
            </div>
            <p className="text-xs text-muted-foreground line-clamp-2">{topic.description}</p>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            {isCustom && (
              <>
                <Button
                  variant="ghost"
                  size="icon"
                  className="h-7 w-7 text-muted-foreground"
                  aria-label={`Edit ${topic.name}`}
                  onClick={() => {
                    setEditingTopic(topic)
                    setDraftTemplate(null)
                    setEditorOpen(true)
                  }}
                >
                  <PencilIcon className="h-3.5 w-3.5" />
                </Button>
                <Button
                  variant="ghost"
                  size="icon"
                  className="h-7 w-7 text-muted-foreground hover:text-destructive"
                  aria-label={`Delete ${topic.name}`}
                  onClick={() => deleteCustomTopic(topic)}
                >
                  <Trash2Icon className="h-3.5 w-3.5" />
                </Button>
              </>
            )}
            <Switch
              checked={topic.enabled}
              onCheckedChange={(checked) => {
                if (checked && !canUseAi) {
                  // Do not flip to enabled before auth/BYOK is ready; enable automatically after sign-in.
                  openLoginDialog({
                    onSuccess: () => {
                      void enableTopicAfterLogin(topic.id, topic.name)
                    },
                  })
                  return
                }
                if (checked && isCustom && !byokActive && enabledCustomCount >= maxCustomTopics) {
                  toast.error(
                    import.meta.env.SAFARI
                      ? `Up to ${maxCustomTopics} active custom topic${maxCustomTopics > 1 ? 's are' : ' is'} supported. Disable another one or use BYOK.`
                      : `Current plan allows ${maxCustomTopics} active custom topic${maxCustomTopics > 1 ? 's' : ''}. Disable another one, upgrade to Pro, or use BYOK.`,
                  )
                  return
                }
                updateTopic(topic.id, { enabled: checked })
              }}
              aria-label={`Toggle ${topic.name}`}
            />
          </div>
        </div>

        {showCorrections && topic.negativeExamples.length > 0 && (
          <div className="rounded-md bg-muted/40 p-2.5 space-y-1.5">
            <p className="text-[11px] font-medium text-muted-foreground">
              Learned &ldquo;Not {topic.name}&rdquo; examples (excluded from future matches):
            </p>
            {topic.negativeExamples.map((ex, idx) => (
              <div key={idx} className="flex items-start justify-between gap-2 text-xs">
                <span className="text-muted-foreground line-clamp-2">&ldquo;{ex}&rdquo;</span>
                <button
                  type="button"
                  onClick={() => removeNegativeExample(topic.id, idx)}
                  className="text-muted-foreground hover:text-destructive shrink-0 mt-0.5"
                  aria-label="Remove correction"
                >
                  <XIcon className="h-3.5 w-3.5" />
                </button>
              </div>
            ))}
          </div>
        )}
      </div>
    )
  }

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="space-y-1">
        <div className="flex items-center gap-2">
          <SparklesIcon className="h-4 w-4 text-primary" />
          <h2 className="text-base font-semibold">AI Filter</h2>
          <Badge variant="secondary" className="text-[11px] font-normal">
            TypeSafe AI
          </Badge>
        </div>
        <p className="text-sm text-muted-foreground">
          Enable any topic below to contextually filter posts across enabled sites — not just keywords. Followed &amp;
          protected accounts on X are never sent.
        </p>
      </div>

      {/* Account / Quota / BYOK Status Card */}
      <div className="rounded-lg border px-4 py-3.5 space-y-3">
        {byokActive ? (
          <div className="flex items-center justify-between gap-3">
            <div className="flex items-center gap-2 text-sm min-w-0">
              <KeyRoundIcon className="h-4 w-4 text-emerald-500 shrink-0" />
              <span className="font-medium shrink-0">BYOK Mode Active</span>
              <span className="text-muted-foreground text-xs truncate">
                {savedByokTarget.isCustom
                  ? `· Direct calls to ${savedByokTarget.host} (${savedByokTarget.model})`
                  : '· Unlimited direct calls to TypeSafe AI'}
              </span>
            </div>
            <Button variant="ghost" size="sm" className="h-7 text-xs shrink-0" onClick={openByokPanel}>
              Configure
            </Button>
          </div>
        ) : !authLoading && !user ? (
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="space-y-0.5">
              <p className="text-sm font-medium">
                {import.meta.env.SAFARI
                  ? 'Sign in to get up to 1,000 AI-filtered posts/day'
                  : 'Sign in to get up to 1,000 free AI-filtered posts/day'}
              </p>
              <p className="text-xs text-muted-foreground">
                {import.meta.env.SAFARI
                  ? 'Included with your AI Feed Filter account (varies with active topics), or plug in your own API key for unlimited use.'
                  : 'Free with your AI Feed Filter account (varies with active topics), or plug in your own API key for unlimited use.'}
              </p>
            </div>
            <div className="flex items-center gap-2 shrink-0">
              <Button size="sm" onClick={() => openLoginDialog()}>
                <LogInIcon className="h-3.5 w-3.5 mr-1.5" />
                Sign in
              </Button>
              <Button variant="outline" size="sm" onClick={openByokPanel}>
                Use API Key
              </Button>
            </div>
          </div>
        ) : (
          <div className="space-y-2">
            <div className="flex items-center justify-between gap-2 text-xs">
              <span className="font-medium">
                {isPro
                  ? 'Daily Pro allowance: '
                  : import.meta.env.SAFARI
                    ? 'Daily allowance: '
                    : 'Daily free allowance: '}
                <span className="tabular-nums">
                  {isQuotaExhausted ? '0' : `~${estimatedRemainingPosts.toLocaleString()}`}
                </span>{' '}
                posts left{' '}
                <span className="font-normal text-muted-foreground tabular-nums">
                  ({enabledCount > 0 ? `${enabledCount} active ${enabledCount === 1 ? 'topic' : 'topics'} · ` : ''}
                  {quotaPct}% used)
                </span>
              </span>
              <span className="text-muted-foreground shrink-0">
                {usage?.resetAt ? `Resets ${formatResetCountdown(usage.resetAt)}` : 'Resets daily (UTC)'}
              </span>
            </div>
            <Progress value={quotaPct} className="h-1.5" />
            {canFallbackToFewerTopics ? (
              <p className="text-xs text-amber-600 dark:text-amber-400">
                Not enough daily allowance left for {enabledCount} active topics. Disable some topics to filter{' '}
                <span className="tabular-nums">~{estimatedSingleTopicRemaining.toLocaleString()}</span> more{' '}
                {estimatedSingleTopicRemaining === 1 ? 'post' : 'posts'} today, or add a personal API key below.
              </p>
            ) : isQuotaExhausted ? (
              <p className="text-xs text-amber-600 dark:text-amber-400">
                {isPro
                  ? "Today's daily Pro allowance is reached."
                  : import.meta.env.SAFARI
                    ? "Today's daily allowance is reached."
                    : "Today's free allowance is reached."}{' '}
                Local expression rules remain active — add a personal API key below for unlimited AI filtering.
              </p>
            ) : (
              <p className="text-[11px] text-muted-foreground">
                {enabledCount > 0 ? (
                  <>
                    Estimated capacity: <span className="tabular-nums">~{estimatedDailyCapacity.toLocaleString()}</span>{' '}
                    posts/day with {enabledCount} active {enabledCount === 1 ? 'topic' : 'topics'}. Enabling more topics
                    uses more allowance per post.
                  </>
                ) : (
                  <>
                    Up to <span className="tabular-nums">{estimatedDailyCapacity.toLocaleString()}</span> posts/day with
                    1 topic (<span className="tabular-nums">~{estimatedEightTopicCapacity.toLocaleString()}</span>/day
                    with 8). Enabling more topics uses more allowance per post.
                  </>
                )}
              </p>
            )}
          </div>
        )}

        {/* Default Display Style */}
        <div className="pt-2 border-t flex flex-col sm:flex-row sm:items-center justify-between gap-2">
          <div>
            <Label className="text-xs font-medium">When AI filters a post</Label>
            <p className="text-xs text-muted-foreground">
              {DISPLAY_MODE_OPTIONS.find((m) => m.value === settings.defaultDisplayMode)?.hint}
            </p>
          </div>
          <div className="inline-flex rounded-md border p-0.5 bg-muted/40 self-start sm:self-auto shrink-0">
            {DISPLAY_MODE_OPTIONS.map((opt) => (
              <button
                key={opt.value}
                type="button"
                onClick={() => updateMutation.mutate({ ...settings, defaultDisplayMode: opt.value })}
                className={`px-2.5 py-1 rounded text-xs font-medium transition-colors ${
                  settings.defaultDisplayMode === opt.value
                    ? 'bg-background text-foreground shadow-xs'
                    : 'text-muted-foreground hover:text-foreground'
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>
        </div>
      </div>

      {/* Built-in Topics */}
      <div className="space-y-4">
        <div className="flex items-center justify-between">
          <h3 className="text-sm font-medium">Built-in Topics</h3>
          <div className="flex items-center gap-2.5 text-xs text-muted-foreground">
            <span>{enabledCount} active</span>
            {enabledCount > 0 && (
              <button
                type="button"
                onClick={() =>
                  updateMutation.mutate({
                    ...settings,
                    topics: settings.topics.map((t) => ({ ...t, enabled: false })),
                  })
                }
                className="hover:text-foreground underline-offset-2 hover:underline"
              >
                Disable all
              </button>
            )}
          </div>
        </div>

        <div className="space-y-2.5">
          <h4 className="text-[11px] font-medium uppercase tracking-wider text-muted-foreground">Feed Noise</h4>
          {noiseTopics.map((topic) => renderTopicCard(topic, false))}
        </div>

        <div className="space-y-2.5">
          <h4 className="text-[11px] font-medium uppercase tracking-wider text-muted-foreground">Topics to Mute</h4>
          {mutedTopics.map((topic) => renderTopicCard(topic, false))}
        </div>
      </div>

      {/* Custom Topics */}
      <div className="space-y-3">
        <div className="flex items-center justify-between gap-2">
          <div>
            <div className="flex items-center gap-2">
              <h3 className="text-sm font-medium">Custom Topics</h3>
              {!byokActive && (
                <span className="text-xs text-muted-foreground tabular-nums">
                  {customTopics.length}/{maxCustomTopics}
                  {!import.meta.env.SAFARI || isPro ? ` (${isPro ? 'Pro' : 'Free'})` : ''}
                </span>
              )}
            </div>
            <p className="text-xs text-muted-foreground">
              {byokActive
                ? 'Describe any topic in plain English, Chinese, or any language.'
                : isPro
                  ? `Pro plan includes up to ${maxCustomTopics} custom topics across all supported sites.`
                  : import.meta.env.SAFARI
                    ? `Includes ${MAX_FREE_CUSTOM_AI_TOPICS} custom topic — add your own API key below for more.`
                    : `Free plan includes ${MAX_FREE_CUSTOM_AI_TOPICS} custom topic — upgrade to Pro or add your own API key below for more.`}
            </p>
          </div>
          <Button
            size="sm"
            variant="outline"
            disabled={customTopicLimitReached}
            onClick={() => {
              setEditingTopic(null)
              setDraftTemplate(null)
              setEditorOpen(true)
            }}
          >
            <PlusIcon className="h-3.5 w-3.5 mr-1.5" aria-hidden="true" />
            Add Topic
          </Button>
        </div>

        {customTopics.length === 0 ? (
          <div className="rounded-lg border border-dashed px-4 py-5 text-center space-y-3">
            <div className="space-y-1">
              <p className="text-sm text-muted-foreground">No custom topics yet</p>
              <p className="text-xs text-muted-foreground">
                Start from a quick template below, or write your own filter in plain language:
              </p>
            </div>
            <div className="flex flex-wrap items-center justify-center gap-1.5">
              {featuredTemplates.map((tpl) => (
                <button
                  key={tpl.id}
                  type="button"
                  disabled={customTopicLimitReached}
                  onClick={() => {
                    setEditingTopic(null)
                    setDraftTemplate(tpl)
                    setEditorOpen(true)
                  }}
                  className="inline-flex items-center gap-1 min-h-7 rounded-full border border-border bg-background px-2.5 py-1 text-xs font-medium text-foreground hover:bg-muted/60 disabled:opacity-50 disabled:pointer-events-none transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
                >
                  <PlusIcon className="h-3 w-3 shrink-0 text-muted-foreground" aria-hidden="true" />
                  {tpl.name}
                </button>
              ))}
            </div>
          </div>
        ) : (
          <div className="space-y-2.5">{customTopics.map((topic) => renderTopicCard(topic, true))}</div>
        )}
      </div>

      {/* BYOK Collapsible Card */}
      <div ref={byokSectionRef} className="rounded-lg border">
        <button
          type="button"
          aria-expanded={byokOpen}
          aria-controls="ai-byok-panel"
          onClick={() => setByokOpen((v) => !v)}
          className="w-full flex items-center justify-between px-4 py-3 text-left"
        >
          <div className="flex items-center gap-2">
            <KeyRoundIcon className="h-4 w-4 text-muted-foreground shrink-0" aria-hidden="true" />
            <div>
              <span className="text-sm font-medium">Bring Your Own API Key (Optional)</span>
              <p className="text-xs text-muted-foreground">
                {import.meta.env.SAFARI
                  ? 'Bypass the daily cap via TypeSafe AI or any System One compatible endpoint (e.g. OpenCode Go).'
                  : 'Bypass the daily free cap via TypeSafe AI or any System One compatible endpoint (e.g. OpenCode Go).'}
              </p>
            </div>
          </div>
          {byokOpen ? (
            <ChevronUpIcon className="h-4 w-4 text-muted-foreground shrink-0" aria-hidden="true" />
          ) : (
            <ChevronDownIcon className="h-4 w-4 text-muted-foreground shrink-0" aria-hidden="true" />
          )}
        </button>

        {byokOpen && (
          <form
            id="ai-byok-panel"
            aria-label="BYOK System One configuration"
            onSubmit={handleSaveByok}
            noValidate
            className="border-t px-4 py-3.5 space-y-4"
          >
            <div className="flex items-center justify-between">
              <Label htmlFor="ai-byok-toggle" className="text-xs">
                Use my own API key
              </Label>
              <Switch
                id="ai-byok-toggle"
                checked={settings.useByok}
                onCheckedChange={(checked) => {
                  const { next, disabledTopics, trimmedCustomTopics } = applyByokSettingsChange(
                    settings,
                    { useByok: checked },
                    Boolean(user),
                  )
                  updateMutation.mutate(next)
                  if (disabledTopics) {
                    toast.info('AI topics disabled — sign in or re-enable BYOK to resume.')
                  } else if (trimmedCustomTopics) {
                    toast.info(
                      import.meta.env.SAFARI
                        ? `Up to ${MAX_FREE_CUSTOM_AI_TOPICS} active custom topic is allowed — extra custom topics were disabled.`
                        : `Free plan allows ${MAX_FREE_CUSTOM_AI_TOPICS} active custom topic — extra custom topics were disabled.`,
                    )
                  }
                }}
              />
            </div>

            {/* Provider quick presets */}
            <div className="space-y-1.5">
              <p id="ai-byok-presets-label" className="text-xs font-medium text-muted-foreground">
                Provider preset
              </p>
              <div role="group" aria-labelledby="ai-byok-presets-label" className="flex flex-wrap gap-1.5">
                {BYOK_PROVIDER_PRESETS.map((preset) => {
                  const isSelected = matchedByokPreset?.id === preset.id
                  return (
                    <button
                      key={preset.id}
                      type="button"
                      aria-pressed={isSelected}
                      onClick={() => handleSelectByokPreset(preset)}
                      className={`inline-flex items-center gap-1 min-h-7 rounded-full border px-2.5 py-1 text-xs font-medium transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring ${
                        isSelected
                          ? 'border-primary bg-primary/10 text-primary'
                          : 'border-border bg-background text-foreground hover:bg-muted/60'
                      }`}
                    >
                      {isSelected && <CheckIcon className="h-3 w-3 shrink-0" aria-hidden="true" />}
                      {preset.label}
                    </button>
                  )
                })}
              </div>
            </div>

            {/* API Key */}
            <div className="space-y-1.5">
              <Label htmlFor="ai-byok-api-key" className="text-xs">
                API key
              </Label>
              <div className="relative">
                <Input
                  id="ai-byok-api-key"
                  name="byokApiKey"
                  type={showKey ? 'text' : 'password'}
                  autoComplete="off"
                  autoCorrect="off"
                  autoCapitalize="none"
                  spellCheck={false}
                  placeholder={matchedByokPreset?.keyPlaceholder ?? 'Enter API key...'}
                  value={effectiveByokInput}
                  onChange={(e) => setByokInput(e.target.value)}
                  className="pr-9 text-base md:text-xs font-mono"
                />
                <button
                  type="button"
                  onClick={() => setShowKey((v) => !v)}
                  aria-pressed={showKey}
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground"
                  aria-label={showKey ? 'Hide API key' : 'Show API key'}
                >
                  {showKey ? (
                    <EyeOffIcon className="h-3.5 w-3.5" aria-hidden="true" />
                  ) : (
                    <EyeIcon className="h-3.5 w-3.5" aria-hidden="true" />
                  )}
                </button>
              </div>
            </div>

            {/* Optional Custom Endpoint */}
            <div className="space-y-1.5">
              <Label htmlFor="ai-byok-endpoint" className="text-xs">
                System One endpoint <span className="font-normal text-muted-foreground">(optional)</span>
              </Label>
              <Input
                ref={endpointInputRef}
                id="ai-byok-endpoint"
                name="byokEndpoint"
                type="url"
                inputMode="url"
                autoComplete="off"
                autoCorrect="off"
                autoCapitalize="none"
                spellCheck={false}
                placeholder={DEFAULT_BYOK_ENDPOINT}
                value={effectiveByokEndpoint}
                aria-invalid={endpointError ? 'true' : 'false'}
                aria-describedby={
                  endpointError ? 'ai-byok-endpoint-hint ai-byok-endpoint-error' : 'ai-byok-endpoint-hint'
                }
                onChange={(e) => {
                  const nextVal = e.target.value
                  setByokEndpointInput(nextVal)
                  if (endpointError) {
                    const check = normalizeByokEndpoint(nextVal)
                    if (check.ok) setEndpointError(null)
                  }
                  if (modelError && !matchByokPreset(nextVal)?.requiresExplicitModel) {
                    setModelError(null)
                  }
                }}
                onBlur={() => {
                  const check = normalizeByokEndpoint(effectiveByokEndpoint)
                  setEndpointError(check.ok ? null : check.error)
                }}
                className={`text-base md:text-xs font-mono ${endpointError ? 'border-destructive focus-visible:ring-destructive/40' : ''}`}
              />
              <p id="ai-byok-endpoint-hint" className="text-[11px] text-muted-foreground">
                Leave blank for TypeSafe AI. Accepts a full <code>/systemone</code> endpoint or base URL (auto-appends{' '}
                <code>/systemone</code>).
              </p>
              {endpointError && (
                <p id="ai-byok-endpoint-error" role="alert" className="text-xs text-destructive">
                  {endpointError}
                </p>
              )}
            </div>

            {/* Optional Custom Model */}
            <div className="space-y-1.5">
              <Label htmlFor="ai-byok-model" className="text-xs">
                Model ID{' '}
                <span className="font-normal text-muted-foreground">
                  {matchedByokPreset?.requiresExplicitModel
                    ? `(required for ${matchedByokPreset.label})`
                    : '(optional)'}
                </span>
              </Label>
              <Input
                ref={modelInputRef}
                id="ai-byok-model"
                name="byokModel"
                type="text"
                autoComplete="off"
                autoCorrect="off"
                autoCapitalize="none"
                spellCheck={false}
                placeholder={matchedByokPreset?.defaultModel || DEFAULT_BYOK_MODEL}
                value={effectiveByokModel}
                aria-invalid={modelError ? 'true' : 'false'}
                aria-describedby={modelError ? 'ai-byok-model-hint ai-byok-model-error' : 'ai-byok-model-hint'}
                onChange={(e) => {
                  const nextVal = e.target.value
                  setByokModelInput(nextVal)
                  if (modelError && nextVal.trim()) {
                    setModelError(null)
                  }
                }}
                onBlur={() => {
                  if (matchedByokPreset?.requiresExplicitModel && !effectiveByokModel.trim()) {
                    setModelError(
                      `${matchedByokPreset.label} requires an explicit model ID (for example, ${matchedByokPreset.defaultModel}).`,
                    )
                  } else {
                    setModelError(null)
                  }
                }}
                className={`text-base md:text-xs font-mono ${modelError ? 'border-destructive focus-visible:ring-destructive/40' : ''}`}
              />
              {matchedByokPreset && matchedByokPreset.suggestedModels.length > 1 && (
                <div className="flex flex-wrap gap-1 pt-0.5">
                  {matchedByokPreset.suggestedModels.map((modelId) => {
                    const active = effectiveByokModel.trim() === modelId
                    return (
                      <button
                        key={modelId}
                        type="button"
                        aria-pressed={active}
                        onClick={() => {
                          setByokModelInput(modelId)
                          setModelError(null)
                        }}
                        className={`rounded border px-2 py-0.5 text-[11px] font-mono transition-colors focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-ring ${
                          active
                            ? 'border-primary bg-primary/10 text-primary'
                            : 'border-border bg-background text-muted-foreground hover:text-foreground hover:bg-muted/60'
                        }`}
                      >
                        {modelId}
                      </button>
                    )
                  })}
                </div>
              )}
              <p id="ai-byok-model-hint" className="text-[11px] text-muted-foreground">
                {matchedByokPreset?.requiresExplicitModel ? (
                  <>
                    {matchedByokPreset.label} does not support <code>{DEFAULT_BYOK_MODEL}</code>; choose a model above
                    or enter a supported model ID.
                  </>
                ) : isCustomEndpointDraft && !effectiveByokModel.trim() ? (
                  <>
                    Defaults to <code>{DEFAULT_BYOK_MODEL}</code>. Managed hosts like OpenCode require an explicit model
                    ID (e.g. <code>jev-1.16</code>).
                  </>
                ) : (
                  <>
                    Leave blank to use <code>{DEFAULT_BYOK_MODEL}</code>.
                  </>
                )}
              </p>
              {modelError && (
                <p id="ai-byok-model-error" role="alert" className="text-xs text-destructive">
                  {modelError}
                </p>
              )}
            </div>

            <div className="flex items-center justify-between gap-2 pt-0.5">
              <div className="flex items-start gap-2 text-xs text-muted-foreground min-w-0">
                <ShieldCheckIcon className="h-3.5 w-3.5 mt-0.5 shrink-0" aria-hidden="true" />
                <span>
                  Your key is stored only in extension storage and sent directly to{' '}
                  <code className="text-[11px]">{privacyHost}</code> — never to our servers.
                  {matchedByokPreset && (
                    <>
                      {' '}
                      Get a key at{' '}
                      <a
                        href={matchedByokPreset.docsUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="underline hover:text-foreground"
                      >
                        {matchedByokPreset.docsLabel}
                      </a>
                      .
                    </>
                  )}
                </span>
              </div>
              <Button type="submit" size="sm" variant="secondary" className="shrink-0">
                Save
              </Button>
            </div>
          </form>
        )}
      </div>

      {editorOpen && (
        <TopicEditorDialog
          open={editorOpen}
          onOpenChange={(nextOpen) => {
            setEditorOpen(nextOpen)
            if (!nextOpen) setDraftTemplate(null)
          }}
          initialTopic={editingTopic}
          initialTemplate={draftTemplate}
          settings={settings}
          canTest={canUseAi}
          onSave={saveCustomTopic}
        />
      )}
    </div>
  )
}
