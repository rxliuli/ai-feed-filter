import { useEffect, useMemo, useRef, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { ulid } from 'ulid'
import {
  AlertCircleIcon,
  CheckCircle2Icon,
  CheckIcon,
  ChevronDownIcon,
  ChevronUpIcon,
  CrownIcon,
  EyeIcon,
  EyeOffIcon,
  FilterIcon,
  FlaskConicalIcon,
  Loader2Icon,
  LogInIcon,
  PanelRightOpenIcon,
  PencilIcon,
  RefreshCwIcon,
  RotateCcwIcon,
  SaveIcon,
  SendIcon,
  SparklesIcon,
  ThumbsDownIcon,
  ThumbsUpIcon,
  Undo2Icon,
  Wand2Icon,
} from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { Input } from '@/components/ui/input'
import { Textarea } from '@/components/ui/textarea'
import { Label } from '@/components/ui/label'
import { PlatformIcon } from '@/entrypoints/ui/components/PlatformIcon'
import { useAuth } from '@/entrypoints/ui/hooks/useAuth'
import { useSubscription, SUBSCRIPTION_QUERY_KEY } from '@/entrypoints/ui/hooks/useSubscription'
import { useLoginDialog } from '@/entrypoints/ui/components/LoginDialog'
import { useUpgradeDialog } from '@/entrypoints/ui/components/UpgradeDialog'
import { canOpenSidePanel, isSidePanelSurface, switchToSidePanel } from '@/entrypoints/ui/utils/surface'
import { ACTIVE_PLATFORMS, PLATFORM_META, isActivePlatform, type ActivePlatformId } from '@/lib/sites/types'
import type { FilterAction } from '@/lib/rules/types'
import { getMergedRules } from '@/lib/db'
import { getAiSettings } from '@/lib/ai/settings'
import { previewTopicOnTexts } from '@/lib/ai/provider'
import { BUILTIN_AI_PRESETS, DEFAULT_AI_THRESHOLD } from '@/lib/ai/presets'
import type { AiTopicConfig } from '@/lib/ai/types'
import { messager } from '@/lib/message'
import {
  type AskAiBuiltinTopicCard,
  type AskAiCard,
  type AskAiCustomTopicCard,
  type AskAiMessage,
  type AskAiRuleCard,
  type AskAiSampleFeedbackItem,
} from '@/lib/api/filter-server'
import { validateRuleDraft } from '@/lib/ask-ai/validator'
import {
  BUILTIN_ASK_AI_SAMPLES,
  detectPlatformFromUrl,
  evaluateRuleOnSamples,
  extractSampleFeedbackItem,
  getRecentPlatformSamples,
  type AskAiSample,
} from '@/lib/ask-ai/samples'
import { runAskAiAgentLoop, type AgentStepLog } from '@/lib/ask-ai/agent'
import type { CollectedSamplesResult } from '@/lib/ask-ai/multipage'
import {
  applyBuiltinAiTopicCard,
  applyCustomAiTopicCard,
  applyRuleCard,
  rollbackAiTopicCard,
  rollbackRuleCard,
  type AiTopicRollbackSnapshot,
  type RuleCardRollbackSnapshot,
} from '@/lib/ask-ai/apply-card'

type SampleSource = 'agent' | 'recent' | 'builtin'

interface ChatEntry {
  id: string
  role: 'user' | 'assistant'
  content: string
  cards?: AskAiCard[]
  retries?: number
  steps?: AgentStepLog[]
}

const IS_SAFARI = import.meta.env.SAFARI
const ASK_AI_CHAT_STORAGE_KEY = 'ask-ai-chat-history'

const STARTER_PROMPTS = [
  'Show my currently enabled rules and AI filters',
  'Collapse Hacker News posts mentioning Claude or Anthropic (test on pages 1–3)',
  'Collapse Reddit posts in r/cryptocurrency with a score below 10',
  'Use AI to filter spam replies and promotional posts from blue-verified accounts on X',
]

function AgentStepsList({ steps, collapsible = false }: { steps: AgentStepLog[]; collapsible?: boolean }) {
  const [expanded, setExpanded] = useState(!collapsible)
  if (steps.length === 0) return null

  const completedCount = steps.filter((s) => s.status === 'done').length
  const errorCount = steps.filter((s) => s.status === 'error').length
  const lastDone = [...steps].reverse().find((s) => s.status === 'done') ?? steps[steps.length - 1]

  if (collapsible && !expanded) {
    return (
      <button
        type="button"
        onClick={() => setExpanded(true)}
        className="inline-flex items-center gap-1.5 rounded-md border bg-muted/30 hover:bg-muted/60 px-2.5 py-1 text-[11px] text-muted-foreground transition-colors"
      >
        <CheckCircle2Icon className="h-3 w-3 text-emerald-500 shrink-0" />
        <span>
          {steps.length} step{steps.length === 1 ? '' : 's'}
          {lastDone ? ` · ${lastDone.label}` : ''}
          {errorCount > 0 ? ` (${errorCount} warning${errorCount === 1 ? '' : 's'})` : ''}
        </span>
        <ChevronDownIcon className="h-3 w-3 shrink-0" />
      </button>
    )
  }

  return (
    <div className="rounded-lg border bg-muted/25 px-2.5 py-2 space-y-1.5 text-[11px]">
      {collapsible && (
        <button
          type="button"
          onClick={() => setExpanded(false)}
          className="w-full flex items-center justify-between gap-2 text-muted-foreground hover:text-foreground font-medium"
        >
          <span>
            Agent activity ({completedCount}/{steps.length} completed)
          </span>
          <ChevronUpIcon className="h-3 w-3 shrink-0" />
        </button>
      )}
      <ul className="space-y-1">
        {steps.map((step) => (
          <li key={step.id} className="flex items-start gap-1.5 text-muted-foreground">
            {step.status === 'running' ? (
              <Loader2Icon className="h-3.5 w-3.5 animate-spin text-primary shrink-0 mt-0.5" />
            ) : step.status === 'done' ? (
              <CheckCircle2Icon className="h-3.5 w-3.5 text-emerald-500 shrink-0 mt-0.5" />
            ) : (
              <AlertCircleIcon className="h-3.5 w-3.5 text-amber-500 shrink-0 mt-0.5" />
            )}
            <div className="min-w-0">
              <span className={step.status === 'running' ? 'text-foreground font-medium' : 'text-foreground/85'}>
                {step.label}
              </span>
              {step.detail && <p className="text-[10px] text-muted-foreground truncate">{step.detail}</p>}
            </div>
          </li>
        ))}
      </ul>
    </div>
  )
}

function ProGateCard({
  isSignedIn,
  onSignIn,
  onUpgrade,
  onRefresh,
  isRefreshing,
  billingConfigured,
}: {
  isSignedIn: boolean
  onSignIn: () => void
  onUpgrade: () => void
  onRefresh: () => void
  isRefreshing: boolean
  billingConfigured: boolean
}) {
  return (
    <div className="rounded-xl border bg-card p-5 sm:p-6 space-y-5">
      <div className="flex items-start gap-3">
        <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-primary/10 text-primary">
          <CrownIcon className="h-5 w-5" />
        </div>
        <div className="space-y-1">
          <div className="flex items-center gap-2 flex-wrap">
            <h3 className="text-base font-semibold">Ask AI Filter Assistant</h3>
            {!IS_SAFARI && <Badge className="text-[11px]">Pro</Badge>}
          </div>
          <p className="text-sm text-muted-foreground">
            Describe what you want to filter in plain language — Ask AI inspects your existing rules, collects
            multi-page real samples, dry-runs and refines rules automatically, and updates them in place with one-click
            undo.
          </p>
        </div>
      </div>

      <ul className="grid gap-2 text-xs text-muted-foreground sm:grid-cols-2">
        <li className="flex items-center gap-2 rounded-md border bg-muted/30 px-3 py-2">
          <SparklesIcon className="h-3.5 w-3.5 text-primary shrink-0" />
          Inspect &amp; update existing rules &amp; AI filters in place
        </li>
        <li className="flex items-center gap-2 rounded-md border bg-muted/30 px-3 py-2">
          <CheckCircle2Icon className="h-3.5 w-3.5 text-emerald-500 shrink-0" />
          Auto-tests on multi-page real site samples
        </li>
        <li className="flex items-center gap-2 rounded-md border bg-muted/30 px-3 py-2">
          <FlaskConicalIcon className="h-3.5 w-3.5 text-primary shrink-0" />
          Detects false negatives &amp; refines before delivery
        </li>
        <li className="flex items-center gap-2 rounded-md border bg-muted/30 px-3 py-2">
          <PanelRightOpenIcon className="h-3.5 w-3.5 text-primary shrink-0" />
          Side Panel mode to watch live filtering on any feed
        </li>
      </ul>

      {!isSignedIn ? (
        <div className="flex flex-wrap items-center gap-2 pt-1">
          <Button size="sm" onClick={onSignIn}>
            <LogInIcon className="h-3.5 w-3.5 mr-1.5" />
            {IS_SAFARI ? 'Sign in' : 'Sign in to upgrade to Pro'}
          </Button>
        </div>
      ) : IS_SAFARI ? (
        <div className="flex flex-wrap items-center gap-2 pt-1">
          <p className="w-full text-xs text-muted-foreground">Sign in with an eligible account to use Ask AI.</p>
          <Button size="sm" variant="outline" disabled={isRefreshing} onClick={onRefresh}>
            <RefreshCwIcon className={`h-3.5 w-3.5 mr-1.5 ${isRefreshing ? 'animate-spin' : ''}`} />
            Refresh status
          </Button>
        </div>
      ) : (
        <div className="flex flex-wrap items-center gap-2 pt-1">
          <Button size="sm" disabled={!billingConfigured} onClick={onUpgrade}>
            <CrownIcon className="h-3.5 w-3.5 mr-1.5" />
            Upgrade to Pro
          </Button>
          <Button size="sm" variant="ghost" disabled={isRefreshing} onClick={onRefresh}>
            <RefreshCwIcon className={`h-3.5 w-3.5 mr-1.5 ${isRefreshing ? 'animate-spin' : ''}`} />
            Refresh status
          </Button>
        </div>
      )}
    </div>
  )
}

/** Rich card for creating or updating an expression rule with live dry-run, diff & one-click undo */
function RichRuleCard({
  initialCard,
  agentSamplePool,
  disabled,
  onRefine,
}: {
  initialCard: AskAiRuleCard
  agentSamplePool?: CollectedSamplesResult
  disabled: boolean
  onRefine: (opts: {
    draft: AskAiRuleCard
    userMessage: string
    sampleFeedback: {
      falsePositives?: AskAiSampleFeedbackItem[]
      falseNegatives?: AskAiSampleFeedbackItem[]
    }
  }) => void
}) {
  const qc = useQueryClient()
  const initialPlatform: ActivePlatformId = isActivePlatform(initialCard.platform) ? initialCard.platform : 'x'
  const [card, setCard] = useState<AskAiRuleCard>({ ...initialCard, platform: initialPlatform })
  const [saved, setSaved] = useState(false)
  const [saving, setSaving] = useState(false)
  const [undoing, setUndoing] = useState(false)
  const [rollbackSnapshot, setRollbackSnapshot] = useState<RuleCardRollbackSnapshot | null>(null)
  const [previewing, setPreviewing] = useState(false)
  const [showDryRun, setShowDryRun] = useState(false)
  const [sampleSource, setSampleSource] = useState<SampleSource>(
    agentSamplePool && agentSamplePool.samples.length > 0 ? 'agent' : 'recent',
  )
  const [sampleTab, setSampleTab] = useState<'matched' | 'unmatched'>('matched')
  const [falsePositiveIds, setFalsePositiveIds] = useState<Set<string>>(new Set())
  const [falseNegativeIds, setFalseNegativeIds] = useState<Set<string>>(new Set())

  const platform: ActivePlatformId = isActivePlatform(card.platform) ? card.platform : 'x'
  const isUpdateMode = card.mode === 'update' && Boolean(card.targetId)

  const { data: savedRules = [] } = useQuery({
    queryKey: ['rules'],
    queryFn: getMergedRules,
  })
  const existingRule = useMemo(
    () => (isUpdateMode ? savedRules.find((r) => r.id === card.targetId) : undefined),
    [isUpdateMode, savedRules, card.targetId],
  )

  const { data: recentSamples = [], refetch: refetchRecent } = useQuery({
    queryKey: ['ask-ai-recent-samples', platform],
    queryFn: async () => {
      try {
        const live = await messager.sendMessage('getLivePageSamples', platform)
        if (Array.isArray(live) && live.length > 0) return live
      } catch {
        // Fall back to cached recent samples
      }
      return getRecentPlatformSamples(platform)
    },
    staleTime: 3_000,
  })

  // Sync preview button state with background when returning to Ask AI tab
  useEffect(() => {
    messager
      .sendMessage('getActiveRulePreview', undefined)
      .then((active) => {
        if (active && active.platform === platform && active.condition === card.condition.trim()) {
          setPreviewing(true)
        }
      })
      .catch(() => {})
  }, [platform, card.condition])

  const handleTogglePreview = async () => {
    if (previewing) {
      await messager.sendMessage('setRulePreview', null).catch(() => {})
      setPreviewing(false)
      return
    }
    if (!validation.valid) {
      toast.error('Fix validation errors before previewing')
      return
    }
    try {
      const res = await messager.sendMessage('setRulePreview', {
        platform,
        name: card.name,
        action: card.action,
        condition: card.condition.trim(),
      })
      if (res.total === 0) {
        toast.info(`Open a ${PLATFORM_META[platform].name} tab (or refresh it) to preview matches on the live page.`)
        return
      }
      setPreviewing(true)
      toast.success(`Highlighting ${res.matchedCount} of ${res.total} item(s) on the active page`)
    } catch {
      toast.error('Could not connect to the active tab — try refreshing the page.')
    }
  }

  const hasAgentSamples = Boolean(
    agentSamplePool && agentSamplePool.platform === platform && agentSamplePool.samples.length > 0,
  )
  const effectiveSource: SampleSource =
    sampleSource === 'agent' && hasAgentSamples
      ? 'agent'
      : sampleSource === 'recent' && recentSamples.length > 0
        ? 'recent'
        : hasAgentSamples && sampleSource !== 'builtin'
          ? 'agent'
          : recentSamples.length > 0 && sampleSource !== 'builtin'
            ? 'recent'
            : 'builtin'

  const activeSamples: AskAiSample[] = useMemo(() => {
    if (effectiveSource === 'agent' && agentSamplePool) return agentSamplePool.samples
    return effectiveSource === 'recent' ? recentSamples : BUILTIN_ASK_AI_SAMPLES[platform]
  }, [effectiveSource, agentSamplePool, recentSamples, platform])

  const validation = useMemo(
    () => validateRuleDraft(platform, card.condition, card.action),
    [platform, card.condition, card.action],
  )

  const evaluation = useMemo(() => {
    if (!validation.valid) return null
    return evaluateRuleOnSamples(platform, card.condition, activeSamples)
  }, [validation.valid, platform, card.condition, activeSamples])

  const supportsBlock = PLATFORM_META[platform].supportsBlock
  const availableActions: FilterAction[] = supportsBlock ? ['mark', 'hide', 'block'] : ['mark', 'hide']
  const feedbackCount = falsePositiveIds.size + falseNegativeIds.size

  const handleSave = async () => {
    if (!validation.valid) {
      toast.error(validation.errors[0] ?? 'Fix validation errors before saving')
      return
    }
    setSaving(true)
    try {
      const result = await applyRuleCard({ ...card, platform })
      if (previewing) {
        await messager.sendMessage('setRulePreview', null).catch(() => {})
        setPreviewing(false)
      }
      qc.invalidateQueries({ queryKey: ['rules'] })
      setRollbackSnapshot(result.rollback)
      setSaved(true)
      toast.success(
        result.mode === 'update'
          ? `Updated "${result.name}" on ${PLATFORM_META[platform].name}`
          : `Saved & enabled "${result.name}" on ${PLATFORM_META[platform].name}`,
      )
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to save rule')
    } finally {
      setSaving(false)
    }
  }

  const handleUndo = async () => {
    if (!rollbackSnapshot) return
    setUndoing(true)
    try {
      await rollbackRuleCard(rollbackSnapshot)
      qc.invalidateQueries({ queryKey: ['rules'] })
      setRollbackSnapshot(null)
      setSaved(false)
      toast.success(rollbackSnapshot.kind === 'updated' ? 'Reverted rule to previous version' : 'Removed saved rule')
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to undo')
    } finally {
      setUndoing(false)
    }
  }

  const handleRefine = () => {
    if (!evaluation || feedbackCount === 0) return
    const falsePositives = evaluation.matched.filter((s) => falsePositiveIds.has(s.id)).map(extractSampleFeedbackItem)
    const falseNegatives = evaluation.unmatched.filter((s) => falseNegativeIds.has(s.id)).map(extractSampleFeedbackItem)
    const parts: string[] = []
    if (falsePositives.length > 0) parts.push(`${falsePositives.length} false positive(s) to keep`)
    if (falseNegatives.length > 0) parts.push(`${falseNegatives.length} false negative(s) to match`)

    onRefine({
      draft: card,
      userMessage: `Please refine the ${PLATFORM_META[platform].name} rule "${card.name}" based on sample feedback: ${parts.join(' and ')}.`,
      sampleFeedback: {
        ...(falsePositives.length > 0 ? { falsePositives } : {}),
        ...(falseNegatives.length > 0 ? { falseNegatives } : {}),
      },
    })
  }

  const showDiff =
    isUpdateMode &&
    existingRule &&
    !saved &&
    (existingRule.condition !== card.condition.trim() ||
      existingRule.name !== card.name.trim() ||
      existingRule.action !== card.action ||
      (card.enabled !== undefined && existingRule.enabled !== card.enabled))

  const agentPagesLabel =
    agentSamplePool && agentSamplePool.pagesFetched.length > 1
      ? `Pages ${agentSamplePool.pagesFetched[0]}–${agentSamplePool.pagesFetched[agentSamplePool.pagesFetched.length - 1]}`
      : 'Agent'

  return (
    <div className="rounded-lg border bg-card p-3 space-y-2.5 shadow-2xs">
      <div className="flex items-center justify-between gap-2 flex-wrap">
        <div className="flex items-center gap-1.5 flex-wrap">
          {isUpdateMode ? (
            <PencilIcon className="h-3.5 w-3.5 text-amber-500 shrink-0" />
          ) : (
            <FilterIcon className="h-3.5 w-3.5 text-primary shrink-0" />
          )}
          <span className="text-xs font-semibold">{isUpdateMode ? 'Update Expression Rule' : 'Expression Rule'}</span>
          {isUpdateMode && (
            <Badge variant="outline" className="text-[10px] h-5 border-amber-500/50 text-amber-600 dark:text-amber-400">
              In-place update
            </Badge>
          )}
          <span className="inline-flex items-center gap-1 rounded border bg-muted/40 px-1.5 py-0.5 text-[11px]">
            <PlatformIcon platform={platform} className="size-3" />
            <select
              aria-label="Rule platform"
              value={platform}
              onChange={(e) => {
                const nextPlatform = e.target.value as ActivePlatformId
                const nextAction =
                  !PLATFORM_META[nextPlatform].supportsBlock && card.action === 'block' ? 'hide' : card.action
                setCard({ ...card, platform: nextPlatform, action: nextAction })
                setSaved(false)
              }}
              className="bg-transparent text-base md:text-[11px] font-medium focus:outline-none cursor-pointer"
            >
              {ACTIVE_PLATFORMS.map((id) => (
                <option key={id} value={id}>
                  {PLATFORM_META[id].shortName}
                </option>
              ))}
            </select>
          </span>
          {validation.valid ? (
            <Badge variant="secondary" className="text-[10px] h-5 text-emerald-600 dark:text-emerald-400">
              <CheckCircle2Icon className="h-3 w-3 mr-0.5" />
              Valid
            </Badge>
          ) : (
            <Badge variant="destructive" className="text-[10px] h-5">
              <AlertCircleIcon className="h-3 w-3 mr-0.5" />
              Invalid
            </Badge>
          )}
        </div>

        <div className="flex items-center gap-1.5">
          <Button
            size="sm"
            variant={previewing ? 'secondary' : 'outline'}
            disabled={!validation.valid}
            onClick={() => void handleTogglePreview()}
            className="h-7 text-xs"
            title="Highlight matching posts on the active browser tab"
          >
            {previewing ? (
              <>
                <EyeOffIcon className="h-3.5 w-3.5 mr-1 text-amber-500" />
                Stop Preview
              </>
            ) : (
              <>
                <EyeIcon className="h-3.5 w-3.5 mr-1" />
                Preview
              </>
            )}
          </Button>
          <Button
            size="sm"
            variant={saved ? 'secondary' : 'default'}
            disabled={!validation.valid || saving || saved}
            onClick={handleSave}
            className="h-7 text-xs"
          >
            {saved ? (
              <>
                <CheckIcon className="h-3.5 w-3.5 mr-1 text-emerald-600" />
                {isUpdateMode ? 'Updated' : 'Enabled'}
              </>
            ) : (
              <>
                <SaveIcon className="h-3.5 w-3.5 mr-1" />
                {saving ? 'Saving...' : isUpdateMode ? 'Update Rule' : 'Save & Enable'}
              </>
            )}
          </Button>
          {saved && rollbackSnapshot && (
            <Button
              size="sm"
              variant="ghost"
              disabled={undoing}
              onClick={() => void handleUndo()}
              className="h-7 px-2 text-xs text-muted-foreground"
              title="Revert this change"
            >
              <Undo2Icon className="h-3.5 w-3.5 mr-1" />
              {undoing ? 'Undoing...' : 'Undo'}
            </Button>
          )}
        </div>
      </div>

      {/* Before -> After diff preview for in-place rule updates */}
      {showDiff && existingRule && (
        <div className="rounded-md border border-amber-500/30 bg-amber-500/5 px-2.5 py-2 space-y-1 text-[11px]">
          <div className="font-medium text-amber-700 dark:text-amber-300">
            Updating existing rule: {existingRule.name}
          </div>
          {existingRule.condition && existingRule.condition !== card.condition.trim() && (
            <div className="space-y-0.5 font-mono text-[10px]">
              <div className="text-muted-foreground line-through break-all">- {existingRule.condition}</div>
              <div className="text-emerald-700 dark:text-emerald-400 break-all">+ {card.condition.trim()}</div>
            </div>
          )}
          {existingRule.action !== card.action && (
            <div className="text-[10px] text-muted-foreground">
              Action: <span className="line-through">{existingRule.action}</span> →{' '}
              <span className="font-medium text-foreground">{card.action}</span>
            </div>
          )}
          {card.enabled !== undefined && existingRule.enabled !== card.enabled && (
            <div className="text-[10px] text-muted-foreground">
              Status: {existingRule.enabled ? 'Enabled' : 'Disabled'} →{' '}
              <span className="font-medium text-foreground">{card.enabled ? 'Enabled' : 'Disabled'}</span>
            </div>
          )}
        </div>
      )}

      <div className="grid gap-2 sm:grid-cols-2">
        <Input
          value={card.name}
          onChange={(e) => {
            setCard({ ...card, name: e.target.value })
            setSaved(false)
          }}
          placeholder="Rule name"
          className="h-9 md:h-7 text-base md:text-xs"
        />
        <div className="inline-flex rounded-md border p-0.5 bg-muted/40 h-7 items-center self-start">
          {availableActions.map((act) => (
            <button
              key={act}
              type="button"
              onClick={() => {
                setCard({ ...card, action: act })
                setSaved(false)
              }}
              className={`px-2 py-0.5 rounded text-[11px] font-medium capitalize transition-colors ${
                card.action === act
                  ? 'bg-background text-foreground shadow-xs'
                  : 'text-muted-foreground hover:text-foreground'
              }`}
            >
              {act === 'mark' ? 'Collapse' : act}
            </button>
          ))}
        </div>
      </div>

      <Textarea
        rows={2}
        value={card.condition}
        onChange={(e) => {
          setCard({ ...card, condition: e.target.value })
          setSaved(false)
        }}
        className="font-mono text-base md:text-[11px] leading-relaxed"
      />

      {!validation.valid && (
        <div className="rounded-md bg-destructive/10 px-2.5 py-1.5 text-[11px] text-destructive space-y-0.5">
          {validation.errors.map((err, i) => (
            <p key={i}>{err}</p>
          ))}
        </div>
      )}

      {/* Dry-run section */}
      {evaluation && (
        <div className="border-t pt-2 space-y-2">
          <div className="flex items-center justify-between gap-2 flex-wrap">
            <button
              type="button"
              onClick={() => setShowDryRun((v) => !v)}
              className="inline-flex items-center gap-1.5 text-[11px] font-medium text-muted-foreground hover:text-foreground"
            >
              <FlaskConicalIcon className="h-3.5 w-3.5 text-primary" />
              <span>
                Dry-run: <strong className="text-foreground tabular-nums">{evaluation.matchedCount}</strong> /{' '}
                <span className="tabular-nums">{evaluation.total}</span> matched
                {effectiveSource === 'agent' && agentSamplePool?.pagesFetched.length ? ` · ${agentPagesLabel}` : ''}
              </span>
              {showDryRun ? <ChevronUpIcon className="h-3 w-3" /> : <ChevronDownIcon className="h-3 w-3" />}
            </button>

            {showDryRun && (
              <div className="flex items-center gap-1.5">
                <div className="inline-flex rounded border p-0.5 bg-muted/40">
                  {hasAgentSamples && agentSamplePool && (
                    <button
                      type="button"
                      onClick={() => setSampleSource('agent')}
                      className={`px-1.5 py-0.5 rounded text-[10px] font-medium ${
                        effectiveSource === 'agent'
                          ? 'bg-background text-foreground shadow-xs'
                          : 'text-muted-foreground'
                      }`}
                    >
                      {agentPagesLabel} ({agentSamplePool.samples.length})
                    </button>
                  )}
                  <button
                    type="button"
                    disabled={recentSamples.length === 0}
                    onClick={() => setSampleSource('recent')}
                    className={`px-1.5 py-0.5 rounded text-[10px] font-medium disabled:opacity-40 ${
                      effectiveSource === 'recent' ? 'bg-background text-foreground shadow-xs' : 'text-muted-foreground'
                    }`}
                  >
                    Page ({recentSamples.length})
                  </button>
                  <button
                    type="button"
                    onClick={() => setSampleSource('builtin')}
                    className={`px-1.5 py-0.5 rounded text-[10px] font-medium ${
                      effectiveSource === 'builtin'
                        ? 'bg-background text-foreground shadow-xs'
                        : 'text-muted-foreground'
                    }`}
                  >
                    Built-in ({BUILTIN_ASK_AI_SAMPLES[platform].length})
                  </button>
                </div>
                <button
                  type="button"
                  onClick={() => void refetchRecent()}
                  title="Refresh page samples"
                  className="p-1 rounded text-muted-foreground hover:text-foreground"
                >
                  <RefreshCwIcon className="h-3 w-3" />
                </button>
              </div>
            )}
          </div>

          {showDryRun && (
            <>
              <div className="inline-flex rounded border p-0.5 bg-muted/40">
                <button
                  type="button"
                  onClick={() => setSampleTab('matched')}
                  className={`px-2 py-0.5 rounded text-[10px] font-medium ${
                    sampleTab === 'matched' ? 'bg-background text-foreground shadow-xs' : 'text-muted-foreground'
                  }`}
                >
                  Matched ({evaluation.matched.length})
                </button>
                <button
                  type="button"
                  onClick={() => setSampleTab('unmatched')}
                  className={`px-2 py-0.5 rounded text-[10px] font-medium ${
                    sampleTab === 'unmatched' ? 'bg-background text-foreground shadow-xs' : 'text-muted-foreground'
                  }`}
                >
                  Unmatched ({evaluation.unmatched.length})
                </button>
              </div>

              <div className="space-y-1 max-h-44 overflow-y-auto">
                {(sampleTab === 'matched' ? evaluation.matched : evaluation.unmatched).length === 0 ? (
                  <p className="text-[11px] text-muted-foreground py-2 text-center">No {sampleTab} samples.</p>
                ) : (
                  (sampleTab === 'matched' ? evaluation.matched : evaluation.unmatched).map((s) => {
                    const marked = sampleTab === 'matched' ? falsePositiveIds.has(s.id) : falseNegativeIds.has(s.id)
                    return (
                      <div
                        key={s.id}
                        className={`rounded border px-2 py-1.5 text-[11px] flex items-start justify-between gap-2 ${
                          marked ? 'border-amber-500/60 bg-amber-500/5' : 'bg-muted/20'
                        }`}
                      >
                        <div className="min-w-0 space-y-0.5">
                          <div className="text-[10px] text-muted-foreground truncate">
                            <span className="font-medium text-foreground">{s.author}</span>
                            {s.meta ? ` · ${s.meta}` : ''}
                          </div>
                          <p className="line-clamp-2 text-foreground/90">{s.summary}</p>
                        </div>
                        <Button
                          type="button"
                          size="sm"
                          variant={marked ? 'secondary' : 'ghost'}
                          className="h-6 px-1.5 text-[10px] shrink-0"
                          onClick={() => {
                            if (sampleTab === 'matched') {
                              setFalsePositiveIds((prev) => {
                                const next = new Set(prev)
                                if (next.has(s.id)) next.delete(s.id)
                                else next.add(s.id)
                                return next
                              })
                            } else {
                              setFalseNegativeIds((prev) => {
                                const next = new Set(prev)
                                if (next.has(s.id)) next.delete(s.id)
                                else next.add(s.id)
                                return next
                              })
                            }
                          }}
                        >
                          {sampleTab === 'matched' ? (
                            <>
                              <ThumbsDownIcon className="h-3 w-3 mr-1" />
                              {marked ? 'Keep' : 'Should keep'}
                            </>
                          ) : (
                            <>
                              <ThumbsUpIcon className="h-3 w-3 mr-1" />
                              {marked ? 'Match' : 'Should match'}
                            </>
                          )}
                        </Button>
                      </div>
                    )
                  })
                )}
              </div>

              {feedbackCount > 0 && (
                <div className="flex items-center justify-between gap-2 rounded border border-amber-500/40 bg-amber-500/10 px-2.5 py-1.5">
                  <span className="text-[11px]">{feedbackCount} sample(s) marked</span>
                  <Button
                    type="button"
                    size="sm"
                    className="h-6 text-[11px]"
                    disabled={disabled}
                    onClick={handleRefine}
                  >
                    <Wand2Icon className="h-3 w-3 mr-1" />
                    Refine with AI
                  </Button>
                </div>
              )}
            </>
          )}
        </div>
      )}
    </div>
  )
}

/** Rich card for enabling, disabling, or tuning one of the 8 built-in TypeSafe AI semantic filters */
function RichBuiltinAiTopicCard({ card }: { card: AskAiBuiltinTopicCard }) {
  const qc = useQueryClient()
  const preset = BUILTIN_AI_PRESETS.find((p) => p.id === card.topicId)
  const { data: aiSettings } = useQuery({
    queryKey: ['ai-settings'],
    queryFn: getAiSettings,
  })
  const [applying, setApplying] = useState(false)
  const [undoing, setUndoing] = useState(false)
  const [rollbackSnapshot, setRollbackSnapshot] = useState<AiTopicRollbackSnapshot | null>(null)

  if (!preset) return null
  const currentTopic = aiSettings?.topics.find((t) => t.id === preset.id)
  const desiredEnabled = card.enabled ?? true
  const desiredThreshold = card.threshold ?? currentTopic?.threshold ?? DEFAULT_AI_THRESHOLD
  const alreadyMatches =
    Boolean(currentTopic) &&
    currentTopic!.enabled === desiredEnabled &&
    (card.threshold === undefined || Math.abs(currentTopic!.threshold - desiredThreshold) < 0.001)

  const handleApply = async () => {
    setApplying(true)
    try {
      const result = await applyBuiltinAiTopicCard(card)
      qc.setQueryData(['ai-settings'], result.nextSettings)
      setRollbackSnapshot(result.rollback)
      toast.success(
        desiredEnabled ? `Enabled built-in AI filter "${preset.name}"` : `Disabled built-in AI filter "${preset.name}"`,
      )
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to update AI filter')
    } finally {
      setApplying(false)
    }
  }

  const handleUndo = async () => {
    if (!rollbackSnapshot) return
    setUndoing(true)
    try {
      const next = await rollbackAiTopicCard(rollbackSnapshot)
      qc.setQueryData(['ai-settings'], next)
      setRollbackSnapshot(null)
      toast.success(`Reverted "${preset.name}"`)
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to undo')
    } finally {
      setUndoing(false)
    }
  }

  const ctaLabel = !desiredEnabled
    ? 'Disable AI Filter'
    : card.threshold !== undefined && currentTopic?.enabled
      ? `Update Threshold (${Math.round(desiredThreshold * 100)}%)`
      : 'Enable AI Filter'

  return (
    <div className="rounded-lg border bg-card p-3 space-y-2 shadow-2xs">
      <div className="flex items-start justify-between gap-2">
        <div className="space-y-0.5 min-w-0">
          <div className="flex items-center gap-1.5 flex-wrap">
            <SparklesIcon className="h-3.5 w-3.5 text-primary shrink-0" />
            <span className="text-xs font-semibold">{preset.name}</span>
            <Badge variant="secondary" className="text-[10px] h-4 px-1.5 font-normal">
              Built-in AI Filter
            </Badge>
            {card.threshold !== undefined && (
              <Badge variant="outline" className="text-[10px] h-4 px-1.5 font-normal">
                Threshold {Math.round(card.threshold * 100)}%
              </Badge>
            )}
          </div>
          <p className="text-[11px] text-muted-foreground">{card.reason || preset.description}</p>
        </div>
        <div className="flex items-center gap-1.5 shrink-0">
          <Button
            size="sm"
            variant={alreadyMatches ? 'secondary' : 'default'}
            disabled={alreadyMatches || applying}
            onClick={() => void handleApply()}
            className="h-7 text-xs shrink-0"
          >
            {alreadyMatches ? (
              <>
                <CheckIcon className="h-3.5 w-3.5 mr-1 text-emerald-600" />
                {desiredEnabled ? 'Active' : 'Disabled'}
              </>
            ) : applying ? (
              'Updating...'
            ) : (
              ctaLabel
            )}
          </Button>
          {rollbackSnapshot && (
            <Button
              size="sm"
              variant="ghost"
              disabled={undoing}
              onClick={() => void handleUndo()}
              className="h-7 px-2 text-xs text-muted-foreground"
            >
              <Undo2Icon className="h-3.5 w-3.5 mr-1" />
              Undo
            </Button>
          )}
        </div>
      </div>
    </div>
  )
}

/** Rich card for creating or updating a custom TypeSafe AI semantic filter topic with diff & undo */
function RichCustomAiTopicCard({
  initialCard,
  activePlatform,
}: {
  initialCard: AskAiCustomTopicCard
  activePlatform: ActivePlatformId | null
}) {
  const qc = useQueryClient()
  const isUpdateMode = initialCard.mode === 'update' && Boolean(initialCard.targetId)
  const [name, setName] = useState(initialCard.name)
  const [prompt, setPrompt] = useState(initialCard.prompt)
  const [trueCrit, setTrueCrit] = useState(initialCard.criteria?.true ?? '')
  const [falseCrit, setFalseCrit] = useState(initialCard.criteria?.false ?? '')
  const [saving, setSaving] = useState(false)
  const [saved, setSaved] = useState(false)
  const [undoing, setUndoing] = useState(false)
  const [rollbackSnapshot, setRollbackSnapshot] = useState<AiTopicRollbackSnapshot | null>(null)
  const [previewing, setPreviewing] = useState(false)
  const [previewLoading, setPreviewLoading] = useState(false)

  const { data: aiSettings } = useQuery({
    queryKey: ['ai-settings'],
    queryFn: getAiSettings,
  })
  const existingTopic = useMemo(
    () => (isUpdateMode ? aiSettings?.topics.find((t) => t.id === initialCard.targetId) : undefined),
    [isUpdateMode, aiSettings, initialCard.targetId],
  )

  // Sync preview button state with background when returning to Ask AI tab
  useEffect(() => {
    messager
      .sendMessage('getActiveRulePreview', undefined)
      .then((active) => {
        if (active && active.matchedIds && active.name === (name.trim() || 'Custom AI Filter')) {
          setPreviewing(true)
        }
      })
      .catch(() => {})
  }, [name])

  const buildDraftTopic = (): AiTopicConfig => ({
    id: initialCard.targetId ?? `custom_${Date.now().toString(36)}`,
    name: name.trim().slice(0, 48) || 'Custom AI Filter',
    description: initialCard.description?.trim() || prompt.trim(),
    prompt: prompt.trim().slice(0, 300),
    ...(trueCrit.trim() || falseCrit.trim()
      ? {
          criteria: {
            ...(trueCrit.trim() ? { true: trueCrit.trim() } : {}),
            ...(falseCrit.trim() ? { false: falseCrit.trim() } : {}),
          },
        }
      : {}),
    enabled: initialCard.enabled ?? true,
    threshold: initialCard.threshold ?? existingTopic?.threshold ?? DEFAULT_AI_THRESHOLD,
    negativeExamples: existingTopic?.negativeExamples ?? [],
    matched: existingTopic?.matched ?? 0,
  })

  const handleTogglePreview = async () => {
    if (previewing) {
      await messager.sendMessage('setRulePreview', null).catch(() => {})
      setPreviewing(false)
      return
    }
    if (!prompt.trim()) {
      toast.error('Prompt is required to preview')
      return
    }
    const targetPlatform =
      activePlatform ?? (await messager.sendMessage('getActiveTabPlatform', undefined).catch(() => null))
    if (!targetPlatform) {
      toast.info('Open a supported site tab (X, Hacker News, Reddit, etc.) to preview AI matches live.')
      return
    }
    setPreviewLoading(true)
    try {
      const liveSamples = await messager.sendMessage('getLivePageSamples', targetPlatform)
      if (!Array.isArray(liveSamples) || liveSamples.length === 0) {
        toast.info(`No live items detected on ${PLATFORM_META[targetPlatform].name} — try refreshing the page.`)
        return
      }
      const draftTopic = buildDraftTopic()
      const batch = liveSamples.slice(0, 20)
      const res = await previewTopicOnTexts(
        batch.map((s) => s.summary),
        draftTopic,
        targetPlatform,
      )
      if (res.authRequired) {
        toast.error('Sign in or configure a BYOK API key to preview.')
        return
      }
      if (res.quotaExhausted) {
        toast.error('Daily AI quota reached.')
        return
      }
      if (res.error) {
        toast.error(res.error)
        return
      }
      const matchedIds = batch.filter((_, idx) => (res.scores[idx] ?? 0) >= draftTopic.threshold).map((s) => s.id)
      await messager.sendMessage('setRulePreview', {
        platform: targetPlatform,
        name: name.trim() || 'Custom AI Filter',
        action: 'mark',
        matchedIds,
      })
      setPreviewing(true)
      toast.success(`Highlighting ${matchedIds.length} of ${batch.length} item(s) matched by AI filter`)
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Preview failed')
    } finally {
      setPreviewLoading(false)
    }
  }

  const handleSaveTopic = async () => {
    const trimmedName = name.trim()
    const trimmedPrompt = prompt.trim()
    if (!trimmedName || !trimmedPrompt) {
      toast.error('Topic name and prompt are required')
      return
    }
    setSaving(true)
    try {
      const result = await applyCustomAiTopicCard({
        ...initialCard,
        name: trimmedName,
        prompt: trimmedPrompt,
        criteria:
          trueCrit.trim() || falseCrit.trim()
            ? {
                ...(trueCrit.trim() ? { true: trueCrit.trim() } : {}),
                ...(falseCrit.trim() ? { false: falseCrit.trim() } : {}),
              }
            : undefined,
      })
      if (previewing) {
        await messager.sendMessage('setRulePreview', null).catch(() => {})
        setPreviewing(false)
      }
      qc.setQueryData(['ai-settings'], result.nextSettings)
      setRollbackSnapshot(result.rollback)
      setSaved(true)
      toast.success(
        result.mode === 'update'
          ? `Updated AI filter "${result.topic.name}"`
          : `Saved & enabled AI filter "${result.topic.name}"`,
      )
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to save AI filter')
    } finally {
      setSaving(false)
    }
  }

  const handleUndo = async () => {
    if (!rollbackSnapshot) return
    setUndoing(true)
    try {
      const next = await rollbackAiTopicCard(rollbackSnapshot)
      qc.setQueryData(['ai-settings'], next)
      setRollbackSnapshot(null)
      setSaved(false)
      toast.success(rollbackSnapshot.kind === 'updated' ? 'Reverted AI filter changes' : 'Removed saved AI filter')
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to undo')
    } finally {
      setUndoing(false)
    }
  }

  const showDiff =
    isUpdateMode &&
    existingTopic &&
    !saved &&
    (existingTopic.prompt !== prompt.trim() ||
      existingTopic.name !== name.trim() ||
      (existingTopic.criteria?.true ?? '') !== trueCrit.trim() ||
      (existingTopic.criteria?.false ?? '') !== falseCrit.trim())

  return (
    <div className="rounded-lg border bg-card p-3 space-y-2.5 shadow-2xs">
      <div className="flex items-center justify-between gap-2 flex-wrap">
        <div className="flex items-center gap-1.5 flex-wrap">
          {isUpdateMode ? (
            <PencilIcon className="h-3.5 w-3.5 text-amber-500 shrink-0" />
          ) : (
            <SparklesIcon className="h-3.5 w-3.5 text-primary shrink-0" />
          )}
          <span className="text-xs font-semibold">{isUpdateMode ? 'Update Custom AI Filter' : 'Custom AI Filter'}</span>
          {isUpdateMode ? (
            <Badge
              variant="outline"
              className="text-[10px] h-4 px-1.5 border-amber-500/50 text-amber-600 dark:text-amber-400"
            >
              In-place update
            </Badge>
          ) : (
            <Badge variant="secondary" className="text-[10px] h-4 px-1.5 font-normal">
              TypeSafe AI · All enabled sites
            </Badge>
          )}
        </div>
        <div className="flex items-center gap-1.5">
          <Button
            size="sm"
            variant={previewing ? 'secondary' : 'outline'}
            disabled={previewLoading || !prompt.trim()}
            onClick={() => void handleTogglePreview()}
            className="h-7 text-xs"
            title="Run TypeSafe AI on current page items and highlight matches"
          >
            {previewLoading ? (
              <>
                <Loader2Icon className="h-3.5 w-3.5 mr-1 animate-spin" />
                Previewing...
              </>
            ) : previewing ? (
              <>
                <EyeOffIcon className="h-3.5 w-3.5 mr-1 text-amber-500" />
                Stop Preview
              </>
            ) : (
              <>
                <EyeIcon className="h-3.5 w-3.5 mr-1" />
                Preview
              </>
            )}
          </Button>
          <Button
            size="sm"
            variant={saved ? 'secondary' : 'default'}
            disabled={saved || saving || !name.trim() || !prompt.trim()}
            onClick={handleSaveTopic}
            className="h-7 text-xs"
          >
            {saved ? (
              <>
                <CheckIcon className="h-3.5 w-3.5 mr-1 text-emerald-600" />
                {isUpdateMode ? 'Updated' : 'Enabled'}
              </>
            ) : (
              <>
                <SaveIcon className="h-3.5 w-3.5 mr-1" />
                {saving ? 'Saving...' : isUpdateMode ? 'Update AI Filter' : 'Save & Enable AI Filter'}
              </>
            )}
          </Button>
          {saved && rollbackSnapshot && (
            <Button
              size="sm"
              variant="ghost"
              disabled={undoing}
              onClick={() => void handleUndo()}
              className="h-7 px-2 text-xs text-muted-foreground"
            >
              <Undo2Icon className="h-3.5 w-3.5 mr-1" />
              Undo
            </Button>
          )}
        </div>
      </div>

      {showDiff && existingTopic && (
        <div className="rounded-md border border-amber-500/30 bg-amber-500/5 px-2.5 py-2 space-y-1 text-[11px]">
          <div className="font-medium text-amber-700 dark:text-amber-300">
            Updating existing AI filter: {existingTopic.name}
          </div>
          {existingTopic.prompt !== prompt.trim() && (
            <div className="space-y-0.5 text-[10px]">
              <div className="text-muted-foreground line-through">- {existingTopic.prompt}</div>
              <div className="text-emerald-700 dark:text-emerald-400">+ {prompt.trim()}</div>
            </div>
          )}
        </div>
      )}

      <div className="space-y-1.5">
        <Input
          value={name}
          onChange={(e) => {
            setName(e.target.value)
            setSaved(false)
          }}
          placeholder="AI filter name"
          maxLength={48}
          className="h-9 md:h-7 text-base md:text-xs"
        />
        <Textarea
          rows={2}
          value={prompt}
          onChange={(e) => {
            setPrompt(e.target.value)
            setSaved(false)
          }}
          placeholder="Semantic prompt, e.g. Is {post} about...?"
          maxLength={300}
          className="text-base md:text-xs"
        />
        {(trueCrit || falseCrit || isUpdateMode) && (
          <div className="grid gap-1.5 sm:grid-cols-2 text-[11px]">
            <div className="space-y-0.5">
              <Label className="text-[10px] text-muted-foreground">Filter when (true)</Label>
              <Input
                value={trueCrit}
                onChange={(e) => {
                  setTrueCrit(e.target.value)
                  setSaved(false)
                }}
                className="h-9 md:h-7 text-base md:text-[11px]"
              />
            </div>
            <div className="space-y-0.5">
              <Label className="text-[10px] text-muted-foreground">Keep when (false)</Label>
              <Input
                value={falseCrit}
                onChange={(e) => {
                  setFalseCrit(e.target.value)
                  setSaved(false)
                }}
                className="h-9 md:h-7 text-base md:text-[11px]"
              />
            </div>
          </div>
        )}
      </div>
    </div>
  )
}

export function AskAiPage() {
  const qc = useQueryClient()
  const { user, isLoading: authLoading } = useAuth()
  const { openLoginDialog } = useLoginDialog()
  const { openUpgradeDialog } = useUpgradeDialog()
  const { subscription, isPro, isLoading: subLoading, refresh, isRefreshing } = useSubscription()

  const [activePlatform, setActivePlatform] = useState<ActivePlatformId | null>(null)
  const [messages, setMessages] = useState<ChatEntry[]>([])
  const [chatHydrated, setChatHydrated] = useState(false)
  const [promptInput, setPromptInput] = useState('')
  const [generating, setGenerating] = useState(false)
  const [liveSteps, setLiveSteps] = useState<AgentStepLog[]>([])
  const [samplePoolsByMessageId, setSamplePoolsByMessageId] = useState<
    Record<string, Partial<Record<ActivePlatformId, CollectedSamplesResult>>>
  >({})
  const bottomRef = useRef<HTMLDivElement | null>(null)

  // Restore persisted active chat history across tab switches and side panel reopen
  useEffect(() => {
    browser.storage.local
      .get(ASK_AI_CHAT_STORAGE_KEY)
      .then((res) => {
        const saved = res[ASK_AI_CHAT_STORAGE_KEY]
        if (Array.isArray(saved) && saved.length > 0) {
          setMessages(saved as ChatEntry[])
        }
      })
      .catch(() => {})
      .finally(() => setChatHydrated(true))
  }, [])

  useEffect(() => {
    if (!chatHydrated) return
    browser.storage.local.set({ [ASK_AI_CHAT_STORAGE_KEY]: messages.slice(-40) }).catch(() => {})
  }, [messages, chatHydrated])

  // Keep active tab platform automatically synced (especially live in Side Panel)
  useEffect(() => {
    const syncActiveTab = () => {
      messager
        .sendMessage('getActiveTabPlatform', undefined)
        .then((detected) => setActivePlatform(detected))
        .catch(() => {})
    }
    syncActiveTab()

    if (!browser.tabs) return
    const onActivated = () => syncActiveTab()
    const onUpdated = (_tabId: number, changeInfo: { url?: string }) => {
      if (changeInfo.url) {
        const detected = detectPlatformFromUrl(changeInfo.url)
        if (detected) setActivePlatform(detected)
      }
    }
    browser.tabs.onActivated?.addListener(onActivated)
    browser.tabs.onUpdated?.addListener(onUpdated)
    return () => {
      browser.tabs.onActivated?.removeListener(onActivated)
      browser.tabs.onUpdated?.removeListener(onUpdated)
    }
  }, [])

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' })
  }, [messages.length, generating, liveSteps.length])

  const sendMessage = async (opts: {
    userMessage: string
    explicitPlatform?: ActivePlatformId
    currentDraft?: AskAiRuleCard
    sampleFeedback?: {
      falsePositives?: AskAiSampleFeedbackItem[]
      falseNegatives?: AskAiSampleFeedbackItem[]
    }
  }) => {
    const trimmed = opts.userMessage.trim()
    if (!trimmed || generating) return

    const userEntry: ChatEntry = { id: ulid(), role: 'user', content: trimmed }
    const nextHistory = [...messages, userEntry]
    setMessages(nextHistory)
    setPromptInput('')
    setGenerating(true)
    setLiveSteps([])

    const wireMessages: AskAiMessage[] = nextHistory.slice(-16).map((m) => ({
      role: m.role,
      content: m.content,
    }))

    try {
      const result = await runAskAiAgentLoop({
        messages: wireMessages,
        explicitPlatform: opts.explicitPlatform,
        activePlatform,
        currentDraft: opts.currentDraft,
        sampleFeedback: opts.sampleFeedback,
        onStepUpdate: (updatedSteps) => setLiveSteps(updatedSteps),
      })

      const assistantId = ulid()
      if (Object.keys(result.samplePools).length > 0) {
        setSamplePoolsByMessageId((prev) => ({ ...prev, [assistantId]: result.samplePools }))
      }

      setMessages((prev) => [
        ...prev,
        {
          id: assistantId,
          role: 'assistant',
          content: result.reply,
          cards: result.cards,
          retries: result.retries,
          ...(result.steps.length > 0 ? { steps: result.steps } : {}),
        },
      ])
      qc.invalidateQueries({ queryKey: SUBSCRIPTION_QUERY_KEY })
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to get response from Ask AI'
      toast.error(msg)
      setMessages((prev) => [
        ...prev,
        {
          id: ulid(),
          role: 'assistant',
          content: `Error: ${msg}`,
        },
      ])
    } finally {
      setGenerating(false)
      setLiveSteps([])
    }
  }

  const showSidePanelButton = !isSidePanelSurface() && canOpenSidePanel() && Boolean(user) && isPro

  return (
    <div className="flex flex-col h-[calc(100dvh-3rem)] md:h-dvh">
      {/* Header (fixed flex row; avoids position:sticky + virtual keyboard glitches on iOS Safari) */}
      <div className="shrink-0 z-20 -mx-3 sm:-mx-8 px-3 sm:px-8 py-2.5 flex items-center justify-between gap-2 bg-background/95 backdrop-blur border-b">
        <div className="flex items-center gap-2 flex-wrap min-w-0">
          <Wand2Icon className="h-4 w-4 text-primary shrink-0" />
          <h2 className="text-base font-semibold">Ask AI</h2>
          {(!IS_SAFARI || isPro) && (
            <Badge variant="secondary" className="text-[11px] font-normal">
              Pro
            </Badge>
          )}
          {activePlatform && (
            <span className="inline-flex items-center gap-1 rounded-full border bg-muted/40 px-2 py-0.5 text-[11px] text-muted-foreground">
              <PlatformIcon platform={activePlatform} className="size-3" />
              {PLATFORM_META[activePlatform].shortName}
            </span>
          )}
          {isPro && subscription?.askAiUsage && (
            <span className="text-xs text-muted-foreground tabular-nums">
              {subscription.askAiUsage.remaining}/{subscription.askAiUsage.limit} left
            </span>
          )}
        </div>

        {(showSidePanelButton || messages.length > 0) && (
          <div className="flex items-center gap-1.5 shrink-0">
            {showSidePanelButton && (
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="h-7 px-2 text-xs"
                onClick={() => {
                  void switchToSidePanel('ask-ai').catch((err) => {
                    toast.error(err instanceof Error ? err.message : 'Failed to open Side Panel')
                  })
                }}
              >
                <PanelRightOpenIcon className="h-3.5 w-3.5 mr-1" />
                Open Side Panel
              </Button>
            )}
            {messages.length > 0 && (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className="h-7 px-2 text-xs text-muted-foreground"
                disabled={generating}
                onClick={() => {
                  setMessages([])
                  setSamplePoolsByMessageId({})
                }}
              >
                <RotateCcwIcon className="h-3.5 w-3.5 mr-1" />
                New chat
              </Button>
            )}
          </div>
        )}
      </div>

      {/* Auth / Pro Gate */}
      {authLoading || subLoading ? (
        <div className="flex-1 min-h-0 overflow-y-auto py-3">
          <div className="rounded-lg border p-6 flex items-center gap-2 text-sm text-muted-foreground">
            <Loader2Icon className="h-4 w-4 animate-spin" />
            Checking subscription status...
          </div>
        </div>
      ) : !user || !isPro ? (
        <div className="flex-1 min-h-0 overflow-y-auto py-3">
          <ProGateCard
            isSignedIn={Boolean(user)}
            onSignIn={() => openLoginDialog()}
            onUpgrade={() => openUpgradeDialog()}
            onRefresh={() => {
              void refresh()
                .then((next) => {
                  if (next.isPro) toast.success('Pro subscription is active!')
                  else toast.info('No active Pro subscription found yet.')
                })
                .catch(() => toast.error('Failed to refresh subscription status'))
            }}
            isRefreshing={isRefreshing}
            billingConfigured={subscription?.billingConfigured ?? true}
          />
        </div>
      ) : (
        <>
          {/* Scrollable Chat Stream (dedicated scroll area so the bottom composer stays in normal flow without position:sticky) */}
          <div className="flex-1 min-h-0 overflow-y-auto -mx-3 sm:-mx-8 px-3 sm:px-8 py-3 space-y-5">
            {messages.length === 0 ? (
              <div className="flex flex-col items-center justify-center text-center max-w-md mx-auto py-12 sm:py-16 space-y-5">
                <div className="flex h-11 w-11 items-center justify-center rounded-2xl bg-primary/10 text-primary">
                  <SparklesIcon className="h-5 w-5" />
                </div>
                <div className="space-y-1.5">
                  <h3 className="text-base font-semibold">What would you like to filter?</h3>
                  <p className="text-xs sm:text-sm text-muted-foreground">
                    Ask about your existing rules, refine them in place, or describe a new filter — I&apos;ll collect
                    real multi-page samples, test the rule, and show you verified matches before you apply it.
                  </p>
                </div>
                <div className="w-full grid gap-2">
                  {STARTER_PROMPTS.map((prompt) => (
                    <button
                      key={prompt}
                      type="button"
                      onClick={() => void sendMessage({ userMessage: prompt })}
                      className="text-left text-xs sm:text-sm rounded-xl border bg-card/60 hover:bg-muted/60 px-3.5 py-2.5 transition-colors"
                    >
                      {prompt}
                    </button>
                  ))}
                </div>
              </div>
            ) : (
              messages.map((m) => {
                const msgPools = samplePoolsByMessageId[m.id]
                return (
                  <div key={m.id} className="space-y-3">
                    {m.role === 'assistant' && m.steps && m.steps.length > 0 && (
                      <AgentStepsList steps={m.steps} collapsible />
                    )}

                    <div className={m.role === 'user' ? 'flex justify-end' : 'flex justify-start'}>
                      <div
                        className={
                          m.role === 'user'
                            ? 'max-w-[85%] rounded-2xl rounded-br-sm bg-primary text-primary-foreground px-4 py-2.5 text-sm leading-relaxed'
                            : 'w-full text-sm leading-relaxed text-foreground'
                        }
                      >
                        <p className="whitespace-pre-wrap">{m.content}</p>
                        {m.role === 'assistant' && m.retries && m.retries > 0 ? (
                          <p className="mt-1 text-[11px] text-muted-foreground">
                            Auto-corrected {m.retries} validation issue{m.retries > 1 ? 's' : ''}
                          </p>
                        ) : null}
                      </div>
                    </div>

                    {/* Inline Rich Cards produced by this assistant turn */}
                    {m.role === 'assistant' && m.cards && m.cards.length > 0 && (
                      <div className="space-y-2.5">
                        {m.cards.map((card, idx) => {
                          const key = `${m.id}-card-${idx}`
                          if (card.kind === 'rule') {
                            const cardPlatform = isActivePlatform(card.platform) ? card.platform : 'x'
                            return (
                              <RichRuleCard
                                key={key}
                                initialCard={card}
                                agentSamplePool={msgPools?.[cardPlatform]}
                                disabled={generating}
                                onRefine={({ draft, userMessage, sampleFeedback }) => {
                                  void sendMessage({
                                    userMessage,
                                    explicitPlatform: isActivePlatform(draft.platform) ? draft.platform : undefined,
                                    currentDraft: draft,
                                    sampleFeedback,
                                  })
                                }}
                              />
                            )
                          }
                          if (card.kind === 'builtin_ai_topic') {
                            return <RichBuiltinAiTopicCard key={key} card={card} />
                          }
                          if (card.kind === 'custom_ai_topic') {
                            return (
                              <RichCustomAiTopicCard key={key} initialCard={card} activePlatform={activePlatform} />
                            )
                          }
                          return null
                        })}
                      </div>
                    )}
                  </div>
                )
              })
            )}

            {generating && (
              <div className="space-y-2 py-1">
                {liveSteps.length > 0 ? (
                  <AgentStepsList steps={liveSteps} />
                ) : (
                  <div className="flex items-center gap-2 text-xs text-muted-foreground">
                    <Loader2Icon className="h-3.5 w-3.5 animate-spin" />
                    Thinking &amp; validating...
                  </div>
                )}
              </div>
            )}
            <div ref={bottomRef} className="h-4" />
          </div>

          {/* Bottom Composer (normal flex child, not sticky/fixed, to prevent iOS Safari caret offset; >=16px on mobile to prevent auto-zoom) */}
          <div className="shrink-0 z-20 -mx-1 px-1 pt-2 pb-[max(0.75rem,env(safe-area-inset-bottom,0px))] bg-background">
            <form
              className="rounded-2xl border bg-background shadow-sm focus-within:ring-1 focus-within:ring-ring p-2 flex items-end gap-2 transition-shadow"
              onSubmit={(e) => {
                e.preventDefault()
                void sendMessage({ userMessage: promptInput })
              }}
            >
              <Textarea
                rows={1}
                value={promptInput}
                onChange={(e) => setPromptInput(e.target.value)}
                onKeyDown={(e) => {
                  // Ignore Enter while composing with CJK / IME input methods
                  if (e.nativeEvent.isComposing || e.keyCode === 229) return
                  if (e.key === 'Enter' && !e.shiftKey) {
                    e.preventDefault()
                    void sendMessage({ userMessage: promptInput })
                  }
                }}
                placeholder="Ask AI to filter anything on any site..."
                className="min-h-[40px] max-h-36 resize-none border-0 shadow-none focus-visible:ring-0 bg-transparent text-base md:text-sm px-2 py-2"
              />
              <Button
                type="submit"
                size="icon"
                disabled={!promptInput.trim() || generating}
                aria-label="Send"
                className="h-9 w-9 rounded-xl shrink-0"
              >
                <SendIcon className="h-4 w-4" />
              </Button>
            </form>
          </div>
        </>
      )}
    </div>
  )
}
