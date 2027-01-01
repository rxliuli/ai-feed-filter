import { FaLinkedin } from 'react-icons/fa6'
import { SiBluesky, SiReddit, SiSubstack, SiThreads, SiX, SiYcombinator, SiYoutube } from 'react-icons/si'
import type { PlatformId } from '@/lib/sites/types'
import { cn } from '@/lib/utils'

const ICON_MAP: Record<PlatformId, React.ComponentType<{ className?: string }>> = {
  x: SiX,
  hackernews: SiYcombinator,
  reddit: SiReddit,
  youtube: SiYoutube,
  threads: SiThreads,
  bluesky: SiBluesky,
  linkedin: FaLinkedin,
  substack: SiSubstack,
}

const COLOR_MAP: Record<PlatformId, string> = {
  x: 'text-foreground',
  hackernews: 'text-[#ff6600]',
  reddit: 'text-[#ff4500]',
  youtube: 'text-[#ff0000]',
  threads: 'text-foreground',
  bluesky: 'text-[#0085ff]',
  linkedin: 'text-[#0a66c2]',
  substack: 'text-[#ff6719]',
}

export function PlatformIcon({
  platform,
  className,
  colored = true,
}: {
  platform: PlatformId
  className?: string
  colored?: boolean
}) {
  const Icon = ICON_MAP[platform]
  return <Icon className={cn('size-3.5 shrink-0', colored && COLOR_MAP[platform], className)} aria-hidden="true" />
}
