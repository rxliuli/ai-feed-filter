import { useMemo, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Bar, BarChart, CartesianGrid, XAxis, YAxis } from 'recharts'
import {
  getStats,
  getDailyStats,
  getPlatformStats,
  getBlockLogs,
  getMergedRules,
  type BlockLog,
  type DailyStat,
} from '@/lib/db'
import { ACTIVE_PLATFORMS, PLATFORM_META } from '@/lib/sites/types'
import { PlatformIcon } from '../components/PlatformIcon'
import { ReviewPrompt } from '../components/ReviewPrompt'
import { getAiSettings } from '@/lib/ai/settings'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import {
  ChartContainer,
  ChartLegend,
  ChartLegendContent,
  ChartTooltip,
  ChartTooltipContent,
  type ChartConfig,
} from '@/components/ui/chart'
import { ScanSearchIcon, FoldVerticalIcon, EyeOffIcon, BanIcon, SparklesIcon } from 'lucide-react'
import dayjs from 'dayjs'
import { cn } from '@/lib/utils'

function formatNumber(n: number): string {
  if (n >= 1_000_000_000_000) return `${(n / 1_000_000_000_000).toFixed(1).replace(/\.0$/, '')}T`
  if (n >= 1_000_000_000) return `${(n / 1_000_000_000).toFixed(1).replace(/\.0$/, '')}G`
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1).replace(/\.0$/, '')}M`
  if (n >= 1_000) return `${(n / 1_000).toFixed(1).replace(/\.0$/, '')}k`
  return String(n)
}

interface ChartDay {
  date: string
  label: string
  marked: number
  hidden: number
  blocked: number
  totalFiltered: number
}

const activityChartConfig = {
  blocked: {
    label: 'Blocked',
    color: 'var(--action-block)',
  },
  hidden: {
    label: 'Hidden',
    color: 'var(--action-hide)',
  },
  marked: {
    label: 'Collapsed',
    color: 'var(--action-mark)',
  },
} satisfies ChartConfig

function buildDailySeries(days: number, dailyStats: Record<string, DailyStat>, blockLogs: BlockLog[]): ChartDay[] {
  const logsByDay = new Map<string, number>()
  for (const log of blockLogs) {
    const key = dayjs(log.createdAt).format('YYYY-MM-DD')
    logsByDay.set(key, (logsByDay.get(key) ?? 0) + 1)
  }

  const series: ChartDay[] = []
  const today = dayjs()
  for (let i = days - 1; i >= 0; i--) {
    const d = today.subtract(i, 'day')
    const key = d.format('YYYY-MM-DD')
    const stat = dailyStats[key]
    const blocked = Math.max(stat?.blocked ?? 0, logsByDay.get(key) ?? 0)
    const marked = stat?.marked ?? 0
    const hidden = Math.max(0, (stat?.hidden ?? 0) - (stat?.blocked ?? 0))

    series.push({
      date: key,
      label: d.format('MM/DD'),
      marked,
      hidden,
      blocked,
      totalFiltered: marked + hidden + blocked,
    })
  }
  return series
}

const ACTIVITY_DAYS = 30

function ActivityChart({ dailyStats, blockLogs }: { dailyStats: Record<string, DailyStat>; blockLogs: BlockLog[] }) {
  const series = useMemo(() => buildDailySeries(ACTIVITY_DAYS, dailyStats, blockLogs), [dailyStats, blockLogs])
  const hasAnyData = useMemo(() => series.some((d) => d.totalFiltered > 0), [series])

  return (
    <div className="rounded-lg border bg-card text-card-foreground p-4 space-y-3">
      <div>
        <h3 className="text-sm font-medium">Daily Filtered Activity</h3>
        <p className="text-xs text-muted-foreground">
          Items collapsed, hidden, or blocked per day over the last 30 days
        </p>
      </div>

      {!hasAnyData ? (
        <div className="h-44 flex items-center justify-center text-xs text-muted-foreground border border-dashed rounded-md">
          Daily activity will appear here as you browse X (Twitter).
        </div>
      ) : (
        <ChartContainer config={activityChartConfig} className="h-52 w-full">
          <BarChart accessibilityLayer data={series} margin={{ top: 4, right: 4, left: -12, bottom: 0 }}>
            <CartesianGrid vertical={false} />
            <XAxis dataKey="label" tickLine={false} tickMargin={8} axisLine={false} minTickGap={16} />
            <YAxis allowDecimals={false} tickLine={false} axisLine={false} tickFormatter={formatNumber} width={44} />
            <ChartTooltip
              content={
                <ChartTooltipContent
                  labelFormatter={(_label, payload) => {
                    const rawDate = payload?.[0]?.payload?.date as string | undefined
                    return rawDate ?? ''
                  }}
                />
              }
            />
            <ChartLegend content={<ChartLegendContent />} />
            <Bar dataKey="blocked" stackId="a" fill="var(--color-blocked)" radius={[0, 0, 0, 0]} />
            <Bar dataKey="hidden" stackId="a" fill="var(--color-hidden)" radius={[0, 0, 0, 0]} />
            <Bar dataKey="marked" stackId="a" fill="var(--color-marked)" radius={[2, 2, 0, 0]} />
          </BarChart>
        </ChartContainer>
      )}
    </div>
  )
}

const INITIAL_LOGS_LIMIT = 20

export function StatsPage() {
  const [showAllLogs, setShowAllLogs] = useState(false)

  const { data: stats } = useQuery({
    queryKey: ['stats'],
    queryFn: getStats,
  })

  const { data: dailyStats = {} } = useQuery({
    queryKey: ['daily-stats'],
    queryFn: getDailyStats,
  })

  const { data: platformStats = {} } = useQuery({
    queryKey: ['platform-stats'],
    queryFn: getPlatformStats,
  })

  const { data: logs = [] } = useQuery({
    queryKey: ['block-logs'],
    queryFn: getBlockLogs,
  })

  const { data: rules = [] } = useQuery({
    queryKey: ['rules'],
    queryFn: getMergedRules,
  })

  const { data: aiSettings } = useQuery({
    queryKey: ['ai-settings'],
    queryFn: getAiSettings,
  })

  const totalScanned = stats?.totalScanned ?? 0
  const totalMarked = stats?.totalMarked ?? 0
  const totalBlocked = stats?.totalBlocked ?? 0
  // In filter.content.ts, block actions also increment totalHidden; subtract so Marked + Hidden + Blocked = totalFiltered
  const totalHiddenOnly = Math.max(0, (stats?.totalHidden ?? 0) - totalBlocked)
  const totalFiltered = totalMarked + totalHiddenOnly + totalBlocked
  const filterRate = totalScanned > 0 ? ((totalFiltered / totalScanned) * 100).toFixed(1) : '0.0'

  const topFilters = useMemo(() => {
    const items: Array<{
      id: string
      name: string
      matched: number
      action: 'mark' | 'hide' | 'block'
      actionLabel: string
      isAi: boolean
    }> = []

    for (const r of rules) {
      if (r.stats.matched > 0) {
        items.push({
          id: `rule:${r.id}`,
          name: r.name,
          matched: r.stats.matched,
          action: r.action,
          actionLabel: r.action === 'mark' ? 'collapse' : r.action,
          isAi: false,
        })
      }
    }

    if (aiSettings) {
      const mode = aiSettings.defaultDisplayMode
      for (const topic of aiSettings.topics) {
        if (topic.matched > 0) {
          items.push({
            id: `ai:${topic.id}`,
            name: topic.name,
            matched: topic.matched,
            action: mode === 'hidden' ? 'hide' : 'mark',
            actionLabel: mode === 'hidden' ? 'hide' : 'collapse',
            isAi: true,
          })
        }
      }
    }

    return items.sort((a, b) => b.matched - a.matched).slice(0, 8)
  }, [rules, aiSettings])
  const maxFilterMatched = topFilters[0]?.matched ?? 1

  const visibleLogs = showAllLogs ? logs : logs.slice(0, INITIAL_LOGS_LIMIT)

  return (
    <div className="space-y-6">
      <ReviewPrompt />

      {/* KPI cards */}
      <div className="space-y-2">
        <div className="flex items-center justify-between">
          <h2 className="text-base font-semibold">Overview</h2>
          {totalScanned > 0 && (
            <Badge variant="secondary" className="tabular-nums font-normal">
              {filterRate}% filtered
            </Badge>
          )}
        </div>
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
          <div className="rounded-lg border bg-card p-3.5">
            <div className="flex items-center gap-1.5 text-xs text-muted-foreground">
              <ScanSearchIcon className="size-3.5" />
              <span>Scanned</span>
            </div>
            <div className="text-2xl font-semibold tabular-nums mt-1" title={String(totalScanned)}>
              {formatNumber(totalScanned)}
            </div>
          </div>
          <div className="rounded-lg border bg-card p-3.5">
            <div className="flex items-center gap-1.5 text-xs text-muted-foreground">
              <FoldVerticalIcon className="size-3.5" style={{ color: 'var(--action-mark)' }} />
              <span>Collapsed</span>
            </div>
            <div className="text-2xl font-semibold tabular-nums mt-1" title={String(totalMarked)}>
              {formatNumber(totalMarked)}
            </div>
          </div>
          <div className="rounded-lg border bg-card p-3.5">
            <div className="flex items-center gap-1.5 text-xs text-muted-foreground">
              <EyeOffIcon className="size-3.5" style={{ color: 'var(--action-hide)' }} />
              <span>Hidden</span>
            </div>
            <div className="text-2xl font-semibold tabular-nums mt-1" title={String(totalHiddenOnly)}>
              {formatNumber(totalHiddenOnly)}
            </div>
          </div>
          <div className="rounded-lg border bg-card p-3.5">
            <div className="flex items-center gap-1.5 text-xs text-muted-foreground">
              <BanIcon className="size-3.5" style={{ color: 'var(--action-block)' }} />
              <span>Blocked</span>
            </div>
            <div className="text-2xl font-semibold tabular-nums mt-1" title={String(totalBlocked)}>
              {formatNumber(totalBlocked)}
            </div>
          </div>
        </div>
      </div>

      {/* Daily Activity Chart */}
      <ActivityChart dailyStats={dailyStats} blockLogs={logs} />

      {/* Per-site breakdown */}
      {ACTIVE_PLATFORMS.some((id) => (platformStats[id]?.totalScanned ?? 0) > 0) && (
        <div className="rounded-lg border bg-card text-card-foreground p-4 space-y-3">
          <div>
            <h3 className="text-sm font-medium">By Site</h3>
            <p className="text-xs text-muted-foreground">Scanned and filtered items per website</p>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
            {ACTIVE_PLATFORMS.map((id) => {
              const meta = PLATFORM_META[id]
              const ps = platformStats[id]
              const scanned = ps?.totalScanned ?? 0
              const blocked = ps?.totalBlocked ?? 0
              const hidden = Math.max(0, (ps?.totalHidden ?? 0) - blocked)
              const marked = ps?.totalMarked ?? 0
              const filtered = marked + hidden + blocked
              return (
                <div key={id} className="rounded-md border px-3 py-2.5 space-y-1">
                  <div className="flex items-center justify-between text-xs">
                    <span className="inline-flex items-center gap-1.5 font-medium">
                      <PlatformIcon platform={id} className="size-3.5" />
                      {meta.name}
                    </span>
                    <span className="text-muted-foreground tabular-nums">{formatNumber(scanned)} scanned</span>
                  </div>
                  <div className="text-xs text-muted-foreground tabular-nums">
                    {formatNumber(filtered)} filtered
                    {filtered > 0 && ` (${formatNumber(marked)} collapsed · ${formatNumber(hidden + blocked)} hidden)`}
                  </div>
                </div>
              )
            })}
          </div>
        </div>
      )}

      {/* Top Matched Filters (Rules + AI Topics) */}
      {topFilters.length > 0 && (
        <div className="rounded-lg border bg-card text-card-foreground p-4 space-y-3">
          <h3 className="text-sm font-medium">Top Matched Filters</h3>
          <div className="space-y-2.5">
            {topFilters.map((item) => {
              const pct = Math.max(2, Math.round((item.matched / maxFilterMatched) * 100))
              return (
                <div key={item.id} className="space-y-1">
                  <div className="flex items-center justify-between gap-2 text-xs">
                    <div className="flex items-center gap-1.5 min-w-0">
                      {item.isAi && <SparklesIcon className="size-3 text-primary shrink-0" />}
                      <span className="font-medium truncate">{item.name}</span>
                      {item.isAi && (
                        <Badge variant="secondary" className="text-[10px] px-1.5 py-0 h-4 shrink-0">
                          AI
                        </Badge>
                      )}
                      <Badge
                        variant={item.action === 'block' ? 'destructive' : 'outline'}
                        className={cn(
                          'text-[10px] px-1.5 py-0 h-4 shrink-0',
                          item.action === 'hide' && 'bg-amber-500 text-black border-transparent',
                        )}
                      >
                        {item.actionLabel}
                      </Badge>
                    </div>
                    <span className="text-muted-foreground tabular-nums shrink-0" title={String(item.matched)}>
                      {formatNumber(item.matched)}
                    </span>
                  </div>
                  <div className="h-2 w-full rounded-full bg-muted overflow-hidden">
                    <div
                      className="h-full rounded-full transition-all"
                      style={{
                        width: `${pct}%`,
                        backgroundColor:
                          item.action === 'block'
                            ? 'var(--action-block)'
                            : item.action === 'hide'
                              ? 'var(--action-hide)'
                              : 'var(--action-mark)',
                      }}
                    />
                  </div>
                </div>
              )
            })}
          </div>
        </div>
      )}

      {/* Recent Block Logs */}
      <div className="space-y-2.5">
        <div className="flex items-center justify-between">
          <h3 className="text-sm font-medium">Recent Block Logs</h3>
          {logs.length > 0 && (
            <span className="text-xs text-muted-foreground tabular-nums">{logs.length} total (last 30d)</span>
          )}
        </div>

        {logs.length === 0 ? (
          <p className="text-sm text-muted-foreground text-center py-6 rounded-lg border border-dashed">
            No block logs yet. Logs will appear when users are blocked.
          </p>
        ) : (
          <div className="space-y-2">
            {visibleLogs.map((log) => (
              <div key={log.id} className="rounded-md border px-3 py-2 text-sm">
                <div className="flex items-center gap-1.5 min-w-0">
                  <span className="font-medium truncate">{log.displayName}</span>
                  <a
                    href={`https://x.com/${log.username}`}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="text-muted-foreground hover:underline shrink-0"
                  >
                    @{log.username}
                  </a>
                </div>
                <div className="flex items-center justify-between gap-2 text-muted-foreground text-xs mt-0.5">
                  <span className="truncate min-w-0">
                    Rule: {log.ruleName}
                    {' · '}
                    <a
                      href={`https://x.com/${log.username}/status/${log.tweetId}`}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="hover:underline"
                    >
                      Tweet
                    </a>
                  </span>
                  <time className="whitespace-nowrap shrink-0 tabular-nums">
                    {dayjs(log.createdAt).format('MM-DD HH:mm')}
                  </time>
                </div>
              </div>
            ))}
            {logs.length > INITIAL_LOGS_LIMIT && (
              <Button variant="outline" size="sm" className="w-full" onClick={() => setShowAllLogs((v) => !v)}>
                {showAllLogs ? 'Show less' : `Show all ${logs.length} logs`}
              </Button>
            )}
          </div>
        )}
      </div>
    </div>
  )
}
