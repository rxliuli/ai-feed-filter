import { messager, type ChangeType } from './message'

export type { ChangeType }

const CHANNEL_NAME = 'twitter-filter-data'

/** Broadcast data change to other extension pages (options ↔ popup) in the same origin */
export function broadcastExtensionChange(type: ChangeType = 'rules'): void {
  if (typeof BroadcastChannel === 'undefined') return
  const ch = new BroadcastChannel(CHANNEL_NAME)
  ch.postMessage(type)
  ch.close()
}

/** Notify other contexts (extension UI ↔ background ↔ x.com content scripts) that data has changed */
export async function notifyChange(type: ChangeType = 'rules'): Promise<void> {
  broadcastExtensionChange(type)
  try {
    await messager.sendMessage('notifyDataChanged', type)
  } catch {
    // Ignore when called from background or if no listener is ready
  }
}

/** Listen for data change notifications within extension-origin pages (options / popup) */
export function onDataChanged(callback: (type: ChangeType) => void): () => void {
  if (typeof BroadcastChannel === 'undefined') return () => {}
  const ch = new BroadcastChannel(CHANNEL_NAME)
  ch.onmessage = (e) => callback((e.data as ChangeType) ?? 'rules')
  return () => ch.close()
}
