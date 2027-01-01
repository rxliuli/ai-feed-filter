/** Delayed block execution queue with undo support */

import { blockUser } from './block'
import type { BlockLog } from '../db'
import { eventMessager } from '../event-message'

export const UNDO_DELAY = import.meta.env.DEV ? 3000000 : 3000

export interface BlockInfo {
  userId: string
  username: string
  displayName: string
  ruleName: string
  ruleId: string
  tweetId: string
}

export interface PendingBlock {
  info: BlockInfo
  timer: ReturnType<typeof setTimeout>
  onExecute: () => void
  onCancel: () => void
}

const pending = new Map<string, PendingBlock>()
const blocked = new Set<string>()

export function enqueue(info: BlockInfo, onExecute: () => void, onCancel: () => void) {
  if (blocked.has(info.userId) || pending.has(info.userId)) return

  const timer = setTimeout(async () => {
    pending.delete(info.userId)
    const ok = await blockUser(info.userId)
    if (ok) {
      blocked.add(info.userId)
      onExecute()
      const log: BlockLog = {
        id: `${info.userId}-${Date.now()}`,
        username: info.username,
        userId: info.userId,
        displayName: info.displayName,
        ruleName: info.ruleName,
        ruleId: info.ruleId,
        tweetId: info.tweetId,
        createdAt: new Date().toISOString(),
      }
      eventMessager
        .sendMessage('addBlockLog', log)
        .catch((err) => console.warn('[Twitter Filter] Failed to save block log', err))
      console.log(`[Twitter Filter] Blocked @${info.username} (rule: ${info.ruleName})`)
    } else {
      console.warn(`[Twitter Filter] Failed to block @${info.username}`)
      onCancel()
    }
  }, UNDO_DELAY)

  pending.set(info.userId, { info, timer, onExecute, onCancel })
}

export function cancel(userId: string): boolean {
  const entry = pending.get(userId)
  if (!entry) return false
  clearTimeout(entry.timer)
  pending.delete(userId)
  entry.onCancel()
  return true
}

export function isBlocked(userId: string): boolean {
  return blocked.has(userId)
}

export function isPending(userId: string): boolean {
  return pending.has(userId)
}

export function cancelAll() {
  for (const entry of pending.values()) {
    clearTimeout(entry.timer)
  }
  pending.clear()
}
