import { useMemo } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { GlobeIcon } from 'lucide-react'
import { Switch } from '@/components/ui/switch'
import { Badge } from '@/components/ui/badge'
import { PlatformIcon } from '@/entrypoints/ui/components/PlatformIcon'
import { getEnabledPlatforms, setPlatformEnabled } from '@/lib/settings'
import { getMergedRules } from '@/lib/db'
import { notifyChange } from '@/lib/storage'
import { ACTIVE_PLATFORMS, PLATFORM_META, type ActivePlatformId } from '@/lib/sites/types'

export function SitesPage() {
  const qc = useQueryClient()

  const { data: enabledPlatforms } = useQuery({
    queryKey: ['enabled-platforms'],
    queryFn: getEnabledPlatforms,
  })

  const { data: rules = [] } = useQuery({
    queryKey: ['rules'],
    queryFn: getMergedRules,
  })

  const ruleCountByPlatform = useMemo(() => {
    const map: Record<string, { total: number; enabled: number }> = {}
    for (const r of rules) {
      const entry = map[r.platform] ?? { total: 0, enabled: 0 }
      entry.total++
      if (r.enabled) entry.enabled++
      map[r.platform] = entry
    }
    return map
  }, [rules])

  const toggleMutation = useMutation({
    mutationFn: async ({ platform, enabled }: { platform: ActivePlatformId; enabled: boolean }) => {
      await setPlatformEnabled(platform, enabled)
      await notifyChange('settings')
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['enabled-platforms'] })
    },
  })

  const enabledCount = ACTIVE_PLATFORMS.filter((id) => enabledPlatforms?.[id] ?? true).length

  return (
    <div className="space-y-4">
      <div className="space-y-1">
        <div className="flex items-center gap-2">
          <GlobeIcon className="h-4 w-4 text-primary" />
          <h2 className="text-base font-semibold">Sites</h2>
          <Badge variant="secondary" className="text-[11px] font-normal tabular-nums">
            {enabledCount}/{ACTIVE_PLATFORMS.length} enabled
          </Badge>
        </div>
        <p className="text-sm text-muted-foreground">
          Choose which websites rules and AI filtering run on. Disabled sites are hidden from the Rules page.
        </p>
      </div>

      <div className="rounded-lg border divide-y">
        {ACTIVE_PLATFORMS.map((id) => {
          const meta = PLATFORM_META[id]
          const checked = enabledPlatforms?.[id] ?? true
          const counts = ruleCountByPlatform[id]
          return (
            <div key={id} className="flex items-center justify-between gap-3 px-4 py-3">
              <div className="flex items-center gap-3 min-w-0">
                <PlatformIcon platform={id} className="size-4 shrink-0" />
                <div className="space-y-0.5 min-w-0">
                  <div className="flex items-center gap-2 flex-wrap">
                    <span className="text-sm font-medium">{meta.name}</span>
                    {counts && counts.total > 0 && (
                      <Badge variant="secondary" className="text-[10px] font-normal px-1.5 py-0">
                        {counts.enabled}/{counts.total} rule{counts.total > 1 ? 's' : ''}
                      </Badge>
                    )}
                  </div>
                  <div className="text-xs text-muted-foreground">{meta.domain}</div>
                </div>
              </div>
              <Switch
                checked={checked}
                disabled={toggleMutation.isPending}
                onCheckedChange={(next) => toggleMutation.mutate({ platform: id, enabled: next })}
                aria-label={`Enable filtering on ${meta.name}`}
              />
            </div>
          )
        })}
      </div>
    </div>
  )
}
