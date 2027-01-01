/** Minimal Twitter block/unblock API — runs in MAIN world content script */

import { getAuth, getCsrfToken } from './twitter-auth'

async function blockRequest(endpoint: string, userId: string): Promise<boolean> {
  const auth = getAuth()
  const csrf = getCsrfToken()
  if (!auth || !csrf) {
    console.warn('[Twitter Filter] Missing auth headers for block API')
    return false
  }

  try {
    const res = await fetch(`https://x.com/i/api${endpoint}`, {
      method: 'POST',
      headers: {
        authorization: auth,
        'x-csrf-token': csrf,
        'content-type': 'application/x-www-form-urlencoded',
      },
      body: `user_id=${userId}`,
      credentials: 'include',
    })
    if (res.status === 429) {
      console.warn('[Twitter Filter] Block API rate limited')
      return false
    }
    return res.ok
  } catch (err) {
    console.error('[Twitter Filter] Block API error:', err)
    return false
  }
}

export async function blockUser(userId: string): Promise<boolean> {
  return blockRequest('/1.1/blocks/create.json', userId)
}

export async function unblockUser(userId: string): Promise<boolean> {
  return blockRequest('/1.1/blocks/destroy.json', userId)
}
