const TOKEN_STORAGE_KEY = 'filter-auth-token'

export async function getToken(): Promise<string | null> {
  const result = await browser.storage.local.get(TOKEN_STORAGE_KEY)
  return (result[TOKEN_STORAGE_KEY] as string) ?? null
}

export async function setToken(token: string): Promise<void> {
  await browser.storage.local.set({ [TOKEN_STORAGE_KEY]: token })
}

export async function clearToken(): Promise<void> {
  await browser.storage.local.remove(TOKEN_STORAGE_KEY)
}
