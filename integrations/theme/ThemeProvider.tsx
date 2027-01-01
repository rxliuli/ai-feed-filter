import { createContext, useCallback, useContext, useEffect, useState } from 'react'

export type ThemeMode = 'system' | 'light' | 'dark'

const THEME_STORAGE_KEY = 'theme-mode'

interface ThemeContextValue {
  theme: ThemeMode
  setTheme: (next: ThemeMode) => void
}

const ThemeContext = createContext<ThemeContextValue>({
  theme: 'system',
  setTheme: () => {},
})

export function useTheme() {
  return useContext(ThemeContext)
}

function applyThemeToDocument(mode: ThemeMode, systemDark: boolean) {
  const isDark = mode === 'dark' || (mode === 'system' && systemDark)
  document.documentElement.classList.toggle('dark', isDark)
}

export function ThemeProvider({ children }: { children: React.ReactNode }) {
  const [theme, setThemeState] = useState<ThemeMode>('system')

  // Load persisted preference once on mount
  useEffect(() => {
    browser.storage.local
      .get(THEME_STORAGE_KEY)
      .then((res) => {
        const saved = res[THEME_STORAGE_KEY]
        if (saved === 'system' || saved === 'light' || saved === 'dark') {
          setThemeState(saved)
        }
      })
      .catch(() => {})
  }, [])

  // Apply class & listen to OS scheme changes
  useEffect(() => {
    const mq = window.matchMedia('(prefers-color-scheme: dark)')
    applyThemeToDocument(theme, mq.matches)
    const onChange = (e: MediaQueryListEvent) => applyThemeToDocument(theme, e.matches)
    mq.addEventListener('change', onChange)
    return () => mq.removeEventListener('change', onChange)
  }, [theme])

  const setTheme = useCallback((next: ThemeMode) => {
    setThemeState(next)
    browser.storage.local.set({ [THEME_STORAGE_KEY]: next }).catch(() => {})
  }, [])

  return <ThemeContext.Provider value={{ theme, setTheme }}>{children}</ThemeContext.Provider>
}
