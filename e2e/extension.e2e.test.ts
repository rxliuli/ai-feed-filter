import { afterEach, describe, expect, it } from 'vitest'
import { launchExtension, type ExtensionHarness } from './helpers/extension'
import { installMockFilterServer } from './helpers/mock-server'

const HN_FIXTURE_HTML = `<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><title>Hacker News</title></head>
<body>
  <table id="hnmain">
    <tbody>
      <tr class="athing submission" id="1001">
        <td align="right" valign="top" class="title"><span class="rank">1.</span></td>
        <td valign="top" class="votelinks"></td>
        <td class="title">
          <span class="titleline">
            <a href="https://example.com/low-score">Show HN: Yet another tiny toy project</a>
            <span class="sitebit comhead"> (<span class="sitestr">example.com</span>)</span>
          </span>
        </td>
      </tr>
      <tr>
        <td colspan="2"></td>
        <td class="subtext">
          <span class="score" id="score_1001">5 points</span> by <a href="user?id=low_author" class="hnuser">low_author</a>
        </td>
      </tr>
      <tr class="spacer" style="height:5px"></tr>

      <tr class="athing submission" id="1002">
        <td align="right" valign="top" class="title"><span class="rank">2.</span></td>
        <td valign="top" class="votelinks"></td>
        <td class="title">
          <span class="titleline">
            <a href="https://sqlite.org/release">SQLite 3.50 Release Notes and Query Planner Deep Dive</a>
            <span class="sitebit comhead"> (<span class="sitestr">sqlite.org</span>)</span>
          </span>
        </td>
      </tr>
      <tr>
        <td colspan="2"></td>
        <td class="subtext">
          <span class="score" id="score_1002">180 points</span> by <a href="user?id=db_guru" class="hnuser">db_guru</a>
        </td>
      </tr>
      <tr class="spacer" style="height:5px"></tr>

      <tr class="athing submission" id="1003">
        <td align="right" valign="top" class="title"><span class="rank">3.</span></td>
        <td valign="top" class="votelinks"></td>
        <td class="title">
          <span class="titleline">
            <a href="https://aibuzz.example/mega-agi">Breaking: Revolutionary AGI Model Raises $10B</a>
            <span class="sitebit comhead"> (<span class="sitestr">aibuzz.example</span>)</span>
          </span>
        </td>
      </tr>
      <tr>
        <td colspan="2"></td>
        <td class="subtext">
          <span class="score" id="score_1003">240 points</span> by <a href="user?id=hype_bot" class="hnuser">hype_bot</a>
        </td>
      </tr>
      <tr class="spacer" style="height:5px"></tr>
    </tbody>
  </table>
</body>
</html>`

describe('twitter-filter Chrome MV3 extension E2E', () => {
  let ext: ExtensionHarness | null = null

  afterEach(async () => {
    if (ext) {
      await ext.close()
      ext = null
    }
  })

  it('boots MV3 service worker, renders all options tabs & sidepanel, and persists global filtering toggle', async () => {
    ext = await launchExtension()
    await installMockFilterServer(ext.context)

    expect(ext.extensionId).toMatch(/^[a-p]{32}$/)

    const page = await ext.openOptions('stats')
    await page.getByText('AI Feed Filter').first().waitFor({ state: 'visible' })

    // Navigate through every sidebar tab and verify no runtime errors
    for (const label of ['AI Filter', 'Ask AI', 'Rules', 'Sites', 'Settings', 'Stats']) {
      await page.getByRole('button', { name: label, exact: true }).click()
    }

    // Verify global filtering switch persists to real chrome.storage.local across reloads
    const filterSwitch = page.getByRole('switch', { name: 'Enable filtering' }).first()
    await filterSwitch.waitFor({ state: 'visible' })
    expect(await filterSwitch.getAttribute('aria-checked')).toBe('true')

    await filterSwitch.click()
    await page.waitForFunction(
      () => document.querySelector('[aria-label="Enable filtering"]')?.getAttribute('aria-checked') === 'false',
    )

    const stored = await ext.getStorage<{ 'filter-enabled'?: boolean }>('filter-enabled')
    expect(stored['filter-enabled']).toBe(false)

    await page.reload({ waitUntil: 'domcontentloaded' })
    const reloadedSwitch = page.getByRole('switch', { name: 'Enable filtering' }).first()
    await reloadedSwitch.waitFor({ state: 'visible' })
    expect(await reloadedSwitch.getAttribute('aria-checked')).toBe('false')

    // Verify sidepanel.html entrypoint also boots cleanly
    const sidePanel = await ext.openSidePanel()
    await sidePanel.getByText('AI Feed Filter').first().waitFor({ state: 'visible' })

    expect(ext.diagnostics.consoleErrors).toEqual([])
    expect(ext.diagnostics.pageErrors).toEqual([])
    expect(ext.diagnostics.failedApiRequests).toEqual([])
  })

  it('enforces signed-out, Free, and Pro gates on Ask AI', async () => {
    ext = await launchExtension()
    const mock = await installMockFilterServer(ext.context, { tier: 'free' })

    // 1. Signed out -> Sign-in gate
    const page = await ext.openOptions('ask-ai')
    await page.getByRole('heading', { name: 'Ask AI Filter Assistant' }).waitFor({ state: 'visible' })
    await page.getByRole('button', { name: 'Sign in to upgrade to Pro' }).waitFor({ state: 'visible' })

    // 2. Signed in as Free user -> Upgrade gate
    await ext.setAuthToken('e2e-free-token')
    await page.reload({ waitUntil: 'domcontentloaded' })
    await page.getByText('Free plan').waitFor({ state: 'visible' })
    await page.getByRole('button', { name: 'Upgrade to Pro' }).waitFor({ state: 'visible' })

    // 3. Upgraded to Pro -> Ask AI composer unlocked with quota indicator
    mock.tier = 'pro'
    await page.reload({ waitUntil: 'domcontentloaded' })
    await page.getByText('Pro plan').waitFor({ state: 'visible' })
    await page.getByText('50/50 left').waitFor({ state: 'visible' })
    await page.getByPlaceholder('Ask AI to filter anything on any site...').waitFor({ state: 'visible' })

    expect(ext.diagnostics.consoleErrors).toEqual([])
    expect(ext.diagnostics.pageErrors).toEqual([])
    expect(ext.diagnostics.failedApiRequests).toEqual([])
  })

  it('authors rules & custom AI filters via Ask AI, persists them, and surfaces 503 config errors cleanly', async () => {
    ext = await launchExtension()
    const mock = await installMockFilterServer(ext.context, { tier: 'pro' })
    await ext.setAuthToken('e2e-pro-token')

    const page = await ext.openOptions('ask-ai')
    const composer = page.getByPlaceholder('Ask AI to filter anything on any site...')
    await composer.waitFor({ state: 'visible' })

    // Submit a prompt to Ask AI
    await composer.fill('Collapse Hacker News posts with fewer than 20 points and filter AI hype')
    await page.getByRole('button', { name: 'Send' }).click()

    // Verify both rich cards render and quota updates to 49/50 left
    await page.getByText('Expression Rule', { exact: true }).waitFor({ state: 'visible' })
    await page.getByText('Valid', { exact: true }).waitFor({ state: 'visible' })
    await page.getByText('Custom AI Filter', { exact: true }).waitFor({ state: 'visible' })
    await page.getByText('49/50 left').waitFor({ state: 'visible' })

    const askCall = mock.requests.find((r) => r.path === '/api/ai/ask-rule' && r.method === 'POST')
    expect(askCall?.authorization).toBe('Bearer e2e-pro-token')

    // Save both cards
    await page.getByRole('button', { name: 'Save & Enable', exact: true }).click()
    await page.getByRole('button', { name: 'Save & Enable AI Filter', exact: true }).click()

    // Confirm saved expression rule appears in Rules tab
    await page.getByRole('button', { name: 'Rules', exact: true }).click()
    await page.getByText('Collapse Low-Score HN Posts', { exact: true }).waitFor({ state: 'visible' })

    // Confirm saved custom AI topic appears in AI Filter tab
    await page.getByRole('button', { name: 'AI Filter', exact: true }).click()
    await page.getByText('AI Hype & Announcements', { exact: true }).waitFor({ state: 'visible' })

    expect(ext.diagnostics.consoleErrors).toEqual([])
    expect(ext.diagnostics.pageErrors).toEqual([])
    expect(ext.diagnostics.failedApiRequests).toEqual([])

    // Verify 503 ASK_AI_NOT_CONFIGURED surfaces the exact user-visible error message cleanly
    mock.askAiMode = 'not_configured'
    await page.getByRole('button', { name: 'Ask AI', exact: true }).click()
    const composerAgain = page.getByPlaceholder('Ask AI to filter anything on any site...')
    await composerAgain.fill('Hide crypto spam on X')
    await page.getByRole('button', { name: 'Send' }).click()

    await page.getByText('Error: Ask AI is not configured on the server', { exact: true }).waitFor({ state: 'visible' })
    expect(ext.diagnostics.pageErrors).toEqual([])
    expect(ext.diagnostics.failedApiRequests).toEqual([
      {
        method: 'POST',
        url: 'https://twitter-filter.rxliuli.com/api/ai/ask-rule',
        status: 503,
      },
    ])
  })

  it('injects real Hacker News content script, collapses matched posts, expands on [show], and reacts to live toggle broadcast', async () => {
    ext = await launchExtension()
    const mock = await installMockFilterServer(ext.context, {
      tier: 'pro',
      classifyScoreBySubstring: {
        'Revolutionary AGI Model': { '*': 0.96 },
      },
    })
    await ext.setAuthToken('e2e-pro-token')

    // Create & save both the HN expression rule (post.score < 20) and the Custom AI Filter via Ask AI
    const optionsPage = await ext.openOptions('ask-ai')
    const composer = optionsPage.getByPlaceholder('Ask AI to filter anything on any site...')
    await composer.waitFor({ state: 'visible' })
    await composer.fill('Collapse HN posts under 20 points and filter AI hype')
    await optionsPage.getByRole('button', { name: 'Send' }).click()
    await optionsPage.getByText('Expression Rule', { exact: true }).waitFor({ state: 'visible' })
    await optionsPage.getByRole('button', { name: 'Save & Enable', exact: true }).click()
    await optionsPage.getByRole('button', { name: 'Save & Enable AI Filter', exact: true }).click()

    // Wait until both saves finish showing "Enabled"
    await optionsPage.waitForFunction(
      () =>
        Array.from(document.querySelectorAll('button')).filter((b) => b.textContent?.includes('Enabled')).length >= 2,
    )

    // Serve a deterministic HN DOM fixture on the real news.ycombinator.com origin so the MV3 content script auto-injects
    await ext.context.route('https://news.ycombinator.com/**', (route) =>
      route.fulfill({
        status: 200,
        contentType: 'text/html; charset=utf-8',
        body: HN_FIXTURE_HTML,
      }),
    )

    const hnPage = await ext.context.newPage()
    ext.attachPageDiagnostics(hnPage)
    await hnPage.goto('https://news.ycombinator.com/', { waitUntil: 'domcontentloaded' })

    // 1. Expression rule collapses post #1001 (5 points < 20) via real content-scripts/hackernews.js + background.js IDB
    const ruleBanner = hnPage.locator('tr[data-tf-hn-banner-for="1001"]')
    await ruleBanner.waitFor({ state: 'visible', timeout: 10_000 })
    expect(await ruleBanner.textContent()).toContain('Collapse Low-Score HN Posts')
    expect(await hnPage.locator('tr[id="1001"]').getAttribute('data-tf-hidden')).toBe('1')

    // 2. Custom AI Filter collapses post #1003 via real content script -> background SW -> /api/ai/classify
    const aiBanner = hnPage.locator('tr[data-tf-hn-banner-for="1003"]')
    await aiBanner.waitFor({ state: 'visible', timeout: 10_000 })
    expect(await aiBanner.textContent()).toContain('[AI]')
    expect(await aiBanner.textContent()).toContain('AI Hype & Announcements')
    expect(await hnPage.locator('tr[id="1003"]').getAttribute('data-tf-hidden')).toBe('1')

    // Post #1002 (180 points, non-AI) remains untouched and visible
    expect(await hnPage.locator('tr[id="1002"]').getAttribute('data-tf-hidden')).toBeNull()
    expect(await hnPage.locator('tr[data-tf-hn-banner-for="1002"]').count()).toBe(0)

    // 3. Clicking [show] on the rule banner expands post #1001 back into view
    await ruleBanner.getByRole('button', { name: '[show]' }).click()
    await hnPage.waitForFunction(() => document.querySelector('tr[id="1001"]')?.getAttribute('data-tf-hidden') === null)

    // 4. Clicking [wrong] on the AI banner restores post #1003 and sends /api/ai/feedback via background SW
    await aiBanner.getByRole('button', { name: '[wrong]' }).click()
    await hnPage.waitForFunction(
      () =>
        document.querySelector('tr[data-tf-hn-banner-for="1003"]') === null &&
        document.querySelector('tr[id="1003"]')?.getAttribute('data-tf-hidden') === null,
      { timeout: 10_000 },
    )
    await expect
      .poll(() => mock.requests.some((r) => r.path === '/api/ai/feedback' && r.method === 'POST'), { timeout: 5_000 })
      .toBe(true)

    // 5. Reload HN and verify toggling global filtering OFF in Options broadcasts to the open HN tab in real time
    await hnPage.reload({ waitUntil: 'domcontentloaded' })
    await ruleBanner.waitFor({ state: 'visible', timeout: 10_000 })

    const globalSwitch = optionsPage.getByRole('switch', { name: 'Enable filtering' }).first()
    await globalSwitch.click()
    await hnPage.waitForFunction(
      () =>
        document.querySelector('tr[data-tf-hn-banner-for="1001"]') === null &&
        document.querySelector('tr[data-tf-hn-banner-for="1003"]') === null,
      {
        timeout: 10_000,
      },
    )
    expect(await hnPage.locator('tr[id="1001"]').getAttribute('data-tf-hidden')).toBeNull()
    expect(await hnPage.locator('tr[id="1003"]').getAttribute('data-tf-hidden')).toBeNull()

    expect(ext.diagnostics.consoleErrors).toEqual([])
    expect(ext.diagnostics.pageErrors).toEqual([])
    expect(ext.diagnostics.failedApiRequests).toEqual([])
  })

  it('migrates stale negativeExamples on preset upgrade, sends compact v3 wire specs, backs off on AI_UPSTREAM_451, and recovers on settings change', async () => {
    ext = await launchExtension()
    const mock = await installMockFilterServer(ext.context, {
      tier: 'pro',
      classifyMode: 'upstream_451',
      classifyScoreBySubstring: {
        'Revolutionary AGI Model': { ai_slop: 0.94 },
      },
    })
    await ext.setAuthToken('e2e-pro-token')

    // Seed legacy saved settings (no promptRevision) with stale v1 negativeExamples on upgraded ai_slop
    // and valid negativeExamples on unchanged politics
    await ext.setStorage({
      'ai-filter-settings': {
        defaultDisplayMode: 'collapsed',
        useByok: false,
        byokApiKey: '',
        topics: [
          {
            id: 'ai_slop',
            name: 'AI Slop & Hype',
            description: 'Legacy v1',
            presetId: 'ai_slop',
            prompt: 'Is {post} low-effort AI-generated slop, hollow AI hype, or a generic viral AI tool listicle?',
            enabled: true,
            threshold: 0.75,
            negativeExamples: ['Legacy v1 stale correction'],
            matched: 5,
          },
          {
            id: 'politics',
            name: 'Politics & Elections',
            description: 'Unchanged v1',
            presetId: 'politics',
            prompt: 'Is {post} about politics, elections, government policy, or partisan conflict?',
            enabled: false,
            threshold: 0.75,
            negativeExamples: ['Keep unchanged politics correction'],
            matched: 2,
          },
        ],
      },
    })

    // 1. Open Options -> AI Filter: stale ai_slop correction is cleared, unchanged politics correction is preserved
    const optionsPage = await ext.openOptions('ai')
    await optionsPage.getByText('AI Slop & Hype', { exact: true }).waitFor({ state: 'visible' })
    expect(await optionsPage.getByText('1 correction').count()).toBe(1)

    // 2. Load HN fixture while server returns 502 AI_UPSTREAM_451
    await ext.context.route('https://news.ycombinator.com/**', (route) =>
      route.fulfill({
        status: 200,
        contentType: 'text/html; charset=utf-8',
        body: HN_FIXTURE_HTML,
      }),
    )

    const hnPage = await ext.context.newPage()
    ext.attachPageDiagnostics(hnPage)
    await hnPage.goto('https://news.ycombinator.com/', { waitUntil: 'domcontentloaded' })

    // Wait for the first /api/ai/classify attempt and inspect the v4 pure wire payload
    await expect
      .poll(() => mock.requests.filter((r) => r.path === '/api/ai/classify' && r.method === 'POST').length, {
        timeout: 10_000,
      })
      .toBe(1)

    const firstClassifyBody = mock.requests.find((r) => r.path === '/api/ai/classify' && r.method === 'POST')!.body as {
      topics: Array<{ id: string; instructions: string; criteria?: { true?: string; false?: string } }>
    }
    expect(firstClassifyBody.topics).toHaveLength(1)
    expect(firstClassifyBody.topics[0]!.id).toBe('ai_slop')
    expect(firstClassifyBody.topics[0]!.instructions).toBe(
      'Is {post} low-effort AI slop, an AI-style reply-bot comment, exaggerated AI hype, or a viral AI tool/prompt listicle?',
    )
    expect(firstClassifyBody.topics[0]!.criteria?.false).not.toContain('Legacy v1 stale correction')
    expect(firstClassifyBody.topics[0]!.criteria?.false).not.toContain('user-approved examples')

    // 3. Inject a brand-new post into live HN DOM during 451 cooldown -> must NOT fire another classify request
    await hnPage.evaluate(() => {
      const tbody = document.querySelector('#hnmain tbody')
      if (!tbody) return
      const row = document.createElement('tr')
      row.className = 'athing submission'
      row.id = '1004'
      row.innerHTML =
        '<td align="right" valign="top" class="title"><span class="rank">4.</span></td><td valign="top" class="votelinks"></td><td class="title"><span class="titleline"><a href="https://example.com/new">Another brand new AI hype thread while in 451 backoff</a></span></td>'
      const sub = document.createElement('tr')
      sub.innerHTML =
        '<td colspan="2"></td><td class="subtext"><span class="score" id="score_1004">99 points</span> by <a href="user?id=bot2" class="hnuser">bot2</a></td>'
      tbody.appendChild(row)
      tbody.appendChild(sub)
    })
    await hnPage.waitForTimeout(600)
    expect(mock.requests.filter((r) => r.path === '/api/ai/classify' && r.method === 'POST').length).toBe(1)

    // 4. Recover upstream -> toggle AI topic off & back on in Options (resets backoff via notifyDataChanged('ai'))
    mock.classifyMode = 'ok'
    const aiSlopCard = optionsPage
      .locator('div')
      .filter({ has: optionsPage.getByText('AI Slop & Hype', { exact: true }) })
      .filter({ has: optionsPage.getByRole('switch') })
      .last()
    const aiSlopSwitch = aiSlopCard.getByRole('switch').first()
    await aiSlopSwitch.click()
    await aiSlopSwitch.click()

    await hnPage.reload({ waitUntil: 'domcontentloaded' })
    const aiBanner = hnPage.locator('tr[data-tf-hn-banner-for="1003"]')
    await aiBanner.waitFor({ state: 'visible', timeout: 10_000 })
    expect(await aiBanner.textContent()).toContain('[AI]')
    expect(await aiBanner.textContent()).toContain('AI Slop & Hype')
    expect(await hnPage.locator('tr[id="1003"]').getAttribute('data-tf-hidden')).toBe('1')

    expect(ext.diagnostics.pageErrors).toEqual([])
  })

  it('registers context menu to mute selected words, auto-creates collapse rule, live-updates feed & Options, and supports Undo on HN and X', async () => {
    ext = await launchExtension()
    await installMockFilterServer(ext.context)

    // 1. Verify the selection context menu is genuinely registered in Chrome MV3
    await expect
      .poll(
        () =>
          ext!.serviceWorker.evaluate(async () => {
            return new Promise<string>((resolve) => {
              ;(globalThis as any).chrome.contextMenus.update('twitter-filter-mute-word', {}, () => {
                const err = (globalThis as any).chrome.runtime.lastError
                resolve(err ? err.message : 'OK')
              })
            })
          }),
        { timeout: 5_000 },
      )
      .toBe('OK')

    // Observe real chrome.contextMenus.update title transitions inside the SW (forwarding to native API)
    await ext.serviceWorker.evaluate(() => {
      const cm = (globalThis as any).chrome.contextMenus
      const origUpdate = cm.update.bind(cm)
      ;(globalThis as any).__tfMenuTitleHistory = []
      cm.update = (id: string, props: any, cb?: () => void) => {
        if (id === 'twitter-filter-mute-word' && props?.title) {
          ;(globalThis as any).__tfMenuTitleHistory.push(props.title)
        }
        return origUpdate(id, props, cb)
      }
    })

    const getLastMenuTitle = () =>
      ext!.serviceWorker.evaluate(() => {
        const list: string[] = (globalThis as any).__tfMenuTitleHistory ?? []
        return list.at(-1) ?? null
      })

    // 2. Open Options -> Rules (initially empty) and Hacker News fixture tab
    const optionsPage = await ext.openOptions('rules')
    await optionsPage.getByRole('button', { name: 'Add Rule' }).waitFor({ state: 'visible' })

    await ext.context.route('https://news.ycombinator.com/**', (route) =>
      route.fulfill({
        status: 200,
        contentType: 'text/html; charset=utf-8',
        body: HN_FIXTURE_HTML,
      }),
    )

    const hnPage = await ext.context.newPage()
    ext.attachPageDiagnostics(hnPage)
    await hnPage.goto('https://news.ycombinator.com/', { waitUntil: 'domcontentloaded' })
    await hnPage.waitForSelector('tr[id="1003"]')
    // Give HN content script time to finish initial getInitData handshake
    await hnPage.waitForTimeout(300)

    const triggerContextMenuMute = async (pageUrlPrefix: string, selectionText: string) => {
      await ext!.serviceWorker.evaluate(
        async ({ prefix, text }) => {
          const chromeApi = (globalThis as any).chrome
          const tabs = await chromeApi.tabs.query({})
          const targetTab = tabs.find((t: any) => typeof t.url === 'string' && t.url.startsWith(prefix))
          if (!targetTab) throw new Error(`Tab not found for ${prefix}`)
          chromeApi.contextMenus.onClicked.dispatch(
            {
              menuItemId: 'twitter-filter-mute-word',
              editable: false,
              pageUrl: targetTab.url,
              selectionText: text,
            },
            targetTab,
          )
        },
        { prefix: pageUrlPrefix, text: selectionText },
      )
    }

    // 3. Mute "Revolutionary AGI" on HN → auto-creates "Muted Words" collapse rule, collapses #1003, shows toast, live-updates Options
    await triggerContextMenuMute('https://news.ycombinator.com/', '  Revolutionary AGI  ')

    const agiBanner = hnPage.locator('tr[data-tf-hn-banner-for="1003"]')
    await agiBanner.waitFor({ state: 'visible', timeout: 10_000 })
    expect(await agiBanner.textContent()).toContain('Muted Words')
    expect(await hnPage.locator('tr[id="1003"]').getAttribute('data-tf-hidden')).toBe('1')
    expect(await hnPage.locator('tr[id="1001"]').getAttribute('data-tf-hidden')).toBeNull()

    const firstToast = hnPage
      .locator('[data-tf-mute-toast="1"]')
      .filter({ hasText: 'Muted "Revolutionary AGI"' })
      .first()
    await firstToast.waitFor({ state: 'visible', timeout: 5_000 })
    expect(await firstToast.textContent()).toContain('Muted "Revolutionary AGI"')
    expect(await firstToast.textContent()).toContain('Added to Muted Words')
    expect(await getLastMenuTitle()).toBe('Unmute "%s"')

    // Options -> Rules updates live via BroadcastChannel without reload
    await optionsPage.getByText('Muted Words', { exact: true }).first().waitFor({ state: 'visible', timeout: 5_000 })

    // 4. Mute a second word "Show HN" → appends to the SAME rule and collapses #1001 immediately
    await triggerContextMenuMute('https://news.ycombinator.com/', 'Show HN')
    const showHnBanner = hnPage.locator('tr[data-tf-hn-banner-for="1001"]')
    await showHnBanner.waitFor({ state: 'visible', timeout: 10_000 })
    expect(await hnPage.locator('tr[id="1001"]').getAttribute('data-tf-hidden')).toBe('1')

    // 5. Real DOM text selection dynamically flips context menu title between Mute "%s" and Unmute "%s"
    // Select unmuted word "SQLite" on post #1002 → menu flips to Mute "%s"
    await hnPage.bringToFront()
    await hnPage.evaluate(() => {
      const link = document.querySelector('tr[id="1002"] .titleline a')!
      const range = document.createRange()
      range.setStart(link.firstChild!, 0)
      range.setEnd(link.firstChild!, 6) // "SQLite"
      const sel = window.getSelection()!
      sel.removeAllRanges()
      sel.addRange(range)
    })
    await expect.poll(getLastMenuTitle, { timeout: 5_000 }).toBe('Mute "%s"')

    // Expand collapsed post #1001 and select muted phrase "Show HN" → menu flips to Unmute "%s"
    await showHnBanner.getByRole('button', { name: '[show]' }).click()
    await hnPage.waitForFunction(() => document.querySelector('tr[id="1001"]')?.getAttribute('data-tf-hidden') === null)
    await hnPage.evaluate(() => {
      const link = document.querySelector('tr[id="1001"] .titleline a')!
      const range = document.createRange()
      range.setStart(link.firstChild!, 0)
      range.setEnd(link.firstChild!, 7) // "Show HN"
      const sel = window.getSelection()!
      sel.removeAllRanges()
      sel.addRange(range)
    })
    await expect.poll(getLastMenuTitle, { timeout: 5_000 }).toBe('Unmute "%s"')

    // 6. Trigger context menu on already-muted "show hn" → removes it, un-collapses #1001, shows Removed toast with Undo
    await triggerContextMenuMute('https://news.ycombinator.com/', 'show hn')
    const removedToast = hnPage
      .locator('[data-tf-mute-toast="1"][data-tf-mute-toast-kind="removed"]')
      .filter({ hasText: 'Removed "show hn"' })
      .first()
    await removedToast.waitFor({ state: 'visible', timeout: 5_000 })
    await hnPage.waitForFunction(
      () =>
        document.querySelector('tr[data-tf-hn-banner-for="1001"]') === null &&
        document.querySelector('tr[id="1001"]')?.getAttribute('data-tf-hidden') === null,
      { timeout: 10_000 },
    )
    expect(await hnPage.locator('tr[id="1003"]').getAttribute('data-tf-hidden')).toBe('1')
    expect(await getLastMenuTitle()).toBe('Mute "%s"')

    // 7. Click Undo on "Removed 'show hn'" toast → re-mutes it and re-collapses #1001
    await removedToast.locator('[data-tf-mute-toast-undo="1"]').click()
    await showHnBanner.waitFor({ state: 'visible', timeout: 10_000 })
    expect(await hnPage.locator('tr[id="1001"]').getAttribute('data-tf-hidden')).toBe('1')
    await expect.poll(getLastMenuTitle, { timeout: 5_000 }).toBe('Unmute "%s"')

    // 7b. Regression: switch to Options tab and back while #1001 is collapsed (hides preserved selection),
    // then click [show] WITHOUT re-selecting text → menu must automatically flip back to Unmute "%s"
    await hnPage.evaluate(() => {
      document.dispatchEvent(new Event('visibilitychange'))
    })
    await expect.poll(getLastMenuTitle, { timeout: 5_000 }).toBe('Mute "%s"')

    await showHnBanner.getByRole('button', { name: '[show]' }).click()
    await hnPage.waitForFunction(() => document.querySelector('tr[id="1001"]')?.getAttribute('data-tf-hidden') === null)
    await expect.poll(getLastMenuTitle, { timeout: 5_000 }).toBe('Unmute "%s"')

    // 8. Unmute both remaining words via context menu → restores #1001 & #1003 and auto-deletes empty rule live in Options
    await triggerContextMenuMute('https://news.ycombinator.com/', 'show hn')
    await triggerContextMenuMute('https://news.ycombinator.com/', 'Revolutionary AGI')
    await hnPage.waitForFunction(
      () =>
        document.querySelector('tr[data-tf-hn-banner-for="1001"]') === null &&
        document.querySelector('tr[data-tf-hn-banner-for="1003"]') === null,
      { timeout: 10_000 },
    )
    await expect
      .poll(async () => optionsPage.getByText('Muted Words', { exact: true }).count(), { timeout: 5_000 })
      .toBe(0)

    // 8. Verify MAIN-world + ISOLATED-bridge architecture on X.com as well
    const xFixtureHtml = `<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><title>Home / X</title></head>
<body>
  <main>
    <article data-testid="tweet" id="t-crypto">
      <div data-testid="User-Name"><a href="/alice">Alice</a></div>
      <div data-testid="tweetText">Check out this crypto airdrop now!</div>
      <a href="/alice/status/2001"><time datetime="2026-01-01T00:00:00.000Z">1h</time></a>
    </article>
    <article data-testid="tweet" id="t-clean">
      <div data-testid="User-Name"><a href="/bob">Bob</a></div>
      <div data-testid="tweetText">Good morning everyone</div>
      <a href="/bob/status/2002"><time datetime="2026-01-01T00:00:00.000Z">2h</time></a>
    </article>
  </main>
</body>
</html>`

    const xTimelinePayload = {
      data: {
        home: {
          home_timeline_urt: {
            instructions: [
              {
                entries: [
                  {
                    content: {
                      itemContent: {
                        tweet_results: {
                          result: {
                            __typename: 'Tweet',
                            rest_id: '2001',
                            legacy: {
                              id_str: '2001',
                              full_text: 'Check out this crypto airdrop now!',
                              lang: 'en',
                            },
                            core: {
                              user_results: {
                                result: {
                                  __typename: 'User',
                                  rest_id: '101',
                                  is_blue_verified: false,
                                  core: {
                                    screen_name: 'alice',
                                    name: 'Alice',
                                  },
                                  relationship_counts: {
                                    followers: 100,
                                    following: 50,
                                  },
                                  tweet_counts: {
                                    tweets: 20,
                                  },
                                },
                              },
                            },
                          },
                        },
                      },
                    },
                  },
                  {
                    content: {
                      itemContent: {
                        tweet_results: {
                          result: {
                            __typename: 'Tweet',
                            rest_id: '2002',
                            legacy: {
                              id_str: '2002',
                              full_text: 'Good morning everyone',
                              lang: 'en',
                            },
                            core: {
                              user_results: {
                                result: {
                                  __typename: 'User',
                                  rest_id: '102',
                                  is_blue_verified: false,
                                  core: {
                                    screen_name: 'bob',
                                    name: 'Bob',
                                  },
                                  relationship_counts: {
                                    followers: 200,
                                    following: 100,
                                  },
                                  tweet_counts: {
                                    tweets: 40,
                                  },
                                },
                              },
                            },
                          },
                        },
                      },
                    },
                  },
                ],
              },
            ],
          },
        },
      },
    }

    await ext.context.route('https://x.com/i/api/graphql/**', (route) =>
      route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify(xTimelinePayload),
      }),
    )
    await ext.context.route('https://x.com/home', (route) =>
      route.fulfill({
        status: 200,
        contentType: 'text/html; charset=utf-8',
        body: xFixtureHtml,
      }),
    )

    const xPage = await ext.context.newPage()
    ext.attachPageDiagnostics(xPage)
    await xPage.goto('https://x.com/home', { waitUntil: 'domcontentloaded' })
    await xPage.waitForSelector('article#t-crypto')
    // Populate MAIN-world TweetDataCache via Vista fetch interception
    await xPage.evaluate(async () => {
      await fetch('https://x.com/i/api/graphql/mock/HomeTimeline')
    })
    await xPage.waitForTimeout(300)

    await triggerContextMenuMute('https://x.com/home', 'crypto')

    // MAIN-world filter.content.ts collapses #t-crypto immediately via bridge dataChanged('rules')
    await xPage.waitForFunction(
      () => document.querySelector('article#t-crypto')?.getAttribute('data-tf-ai-mode') === 'collapsed',
      { timeout: 10_000 },
    )
    expect(await xPage.locator('article#t-crypto').textContent()).toContain('Muted Words')
    expect(await xPage.locator('article#t-clean').getAttribute('data-tf-ai-mode')).toBeNull()

    // ISOLATED-world bridge.content.ts renders the toast and handles Undo
    const xToast = xPage.locator('[data-tf-mute-toast="1"]').first()
    await xToast.waitFor({ state: 'visible', timeout: 5_000 })
    expect(await xToast.textContent()).toContain('Muted "crypto"')

    await xToast.locator('[data-tf-mute-toast-undo="1"]').click()
    await xPage.waitForFunction(
      () => document.querySelector('article#t-crypto')?.getAttribute('data-tf-ai-mode') === null,
      { timeout: 10_000 },
    )

    expect(ext.diagnostics.consoleErrors).toEqual([])
    expect(ext.diagnostics.pageErrors).toEqual([])
    expect(ext.diagnostics.failedApiRequests).toEqual([])
  })

  it('shows inline ReviewPrompt only after eligibility threshold, supports Close-as-Snooze, and opens review tab on click', async () => {
    ext = await launchExtension()
    await installMockFilterServer(ext.context)

    // 1. Fresh install stamps extport-review-usage.installedAt and keeps prompt hidden
    await expect
      .poll(async () => {
        const stored = await ext!.getStorage<{
          'extport-review-usage'?: { installedAt?: number; activeDays?: string[] }
        }>('extport-review-usage')
        return typeof stored['extport-review-usage']?.installedAt
      })
      .toBe('number')

    const optionsPage = await ext.openOptions('stats')
    await optionsPage.getByRole('heading', { name: 'Overview' }).waitFor({ state: 'visible' })
    expect(await optionsPage.getByRole('region', { name: 'Review AI Feed Filter' }).count()).toBe(0)

    // 2. Scan-only browsing must NOT record an active day; actual filtering MUST record today's active day
    await ext.context.route('https://news.ycombinator.com/**', (route) =>
      route.fulfill({
        status: 200,
        contentType: 'text/html; charset=utf-8',
        body: HN_FIXTURE_HTML,
      }),
    )
    const hnPage = await ext.context.newPage()
    ext.attachPageDiagnostics(hnPage)
    await hnPage.goto('https://news.ycombinator.com/', { waitUntil: 'domcontentloaded' })
    await hnPage.waitForSelector('tr[id="1003"]')

    // Wait for scan-only stats flush to reach StatsPage (3 scanned, 0 filtered)
    await expect.poll(async () => optionsPage.locator('[title="3"]').count(), { timeout: 5_000 }).toBeGreaterThan(0)
    const afterScanUsage = await ext.getStorage<{ 'extport-review-usage'?: { activeDays?: string[] } }>(
      'extport-review-usage',
    )
    expect(afterScanUsage['extport-review-usage']?.activeDays ?? []).toEqual([])

    // Trigger real filtering by muting "Revolutionary AGI" via context menu -> collapses #1003 -> records 1 active day
    await ext.serviceWorker.evaluate(async () => {
      const chromeApi = (globalThis as any).chrome
      const tabs = await chromeApi.tabs.query({})
      const targetTab = tabs.find(
        (t: any) => typeof t.url === 'string' && t.url.startsWith('https://news.ycombinator.com/'),
      )
      chromeApi.contextMenus.onClicked.dispatch(
        {
          menuItemId: 'twitter-filter-mute-word',
          editable: false,
          pageUrl: targetTab.url,
          selectionText: 'Revolutionary AGI',
        },
        targetTab,
      )
    })
    await hnPage.locator('tr[data-tf-hn-banner-for="1003"]').waitFor({ state: 'visible', timeout: 5_000 })
    await expect
      .poll(
        async () => {
          const stored = await ext!.getStorage<{ 'extport-review-usage'?: { activeDays?: string[] } }>(
            'extport-review-usage',
          )
          return stored['extport-review-usage']?.activeDays?.length ?? 0
        },
        { timeout: 5_000 },
      )
      .toBe(1)

    // 3. Seed eligible usage (8 days installed + 5 distinct active days) -> banner renders reactively via storage.onChanged
    const eightDaysAgo = Date.now() - 8 * 24 * 60 * 60 * 1000
    await ext.setStorage({
      'extport-review-usage': {
        installedAt: eightDaysAgo,
        actions: 0,
        activeDays: ['2026-11-01', '2026-11-02', '2026-11-03', '2026-11-04', '2026-11-05'],
      },
    })

    const region = optionsPage.getByRole('region', { name: 'Review AI Feed Filter' })
    await region.waitFor({ state: 'visible', timeout: 5_000 })
    const reviewLink = region.getByRole('link', { name: 'Leave a Review' })
    const feedbackLink = region.getByRole('link', { name: 'Send Feedback' })
    expect(await reviewLink.getAttribute('href')).toBe(
      'https://chromewebstore.google.com/detail/feed-filter-for-twitter/ejhilomfbamkbfehkjbhemkpaghpcglj/reviews',
    )
    expect(await feedbackLink.getAttribute('href')).toBe('https://store.rxliuli.com/support')

    // 4. First close click snoozes for 14 days in chrome.storage.sync
    await region.getByRole('button', { name: 'Close review prompt' }).click()
    await region.waitFor({ state: 'hidden', timeout: 5_000 })

    const snoozedState = await ext.serviceWorker.evaluate(async () => {
      const res = await (globalThis as any).chrome.storage.sync.get('extport-review-state')
      return res['extport-review-state']
    })
    expect(snoozedState).toMatchObject({ status: 'snoozed', snoozeCount: 1 })
    expect(typeof snoozedState.snoozedUntil).toBe('number')

    // 5. Expire snooze -> banner returns -> second close click permanently dismisses
    await ext.serviceWorker.evaluate(async () => {
      await (globalThis as any).chrome.storage.sync.set({
        'extport-review-state': { status: 'snoozed', snoozeCount: 1, snoozedUntil: Date.now() - 1000 },
      })
    })
    await region.waitFor({ state: 'visible', timeout: 5_000 })
    await region.getByRole('button', { name: 'Close review prompt' }).click()
    await region.waitFor({ state: 'hidden', timeout: 5_000 })

    const dismissedState = await ext.serviceWorker.evaluate(async () => {
      const res = await (globalThis as any).chrome.storage.sync.get('extport-review-state')
      return res['extport-review-state']
    })
    expect(dismissedState).toEqual({ status: 'dismissed', snoozeCount: 2 })

    // 6. Clear state and click "Leave a Review" -> opens store review tab AND persists status: 'reviewed'
    // Abort rather than fulfill on chromewebstore.google.com (fulfilling mock HTML on CWS origin crashes headless Chromium)
    let interceptedReviewUrl: string | null = null
    await ext.context.route('https://chromewebstore.google.com/**', (route) => {
      interceptedReviewUrl = route.request().url()
      return route.abort()
    })
    await ext.serviceWorker.evaluate(async () => {
      await (globalThis as any).chrome.storage.sync.remove('extport-review-state')
    })
    await region.waitFor({ state: 'visible', timeout: 5_000 })

    const popupPromise = ext.context.waitForEvent('page', { timeout: 5_000 })
    await reviewLink.click()
    await popupPromise
    expect(interceptedReviewUrl).toBe(
      'https://chromewebstore.google.com/detail/feed-filter-for-twitter/ejhilomfbamkbfehkjbhemkpaghpcglj/reviews',
    )
    await region.waitFor({ state: 'hidden', timeout: 5_000 })

    const reviewedState = await ext.serviceWorker.evaluate(async () => {
      const res = await (globalThis as any).chrome.storage.sync.get('extport-review-state')
      return res['extport-review-state']
    })
    expect(reviewedState).toEqual({ status: 'reviewed' })

    expect(ext.diagnostics.consoleErrors).toEqual([])
    expect(ext.diagnostics.pageErrors).toEqual([])
    expect(ext.diagnostics.failedApiRequests).toEqual([])
  })

  it('runs Ask AI multi-step agent loop (list_rules -> multi-page HN fetch -> evaluate & refine -> in-place update + undo)', async () => {
    ext = await launchExtension()

    const hnPage1 = `<!doctype html><html><body><table id="hnmain"><tbody>
      <tr class="athing submission" id="3001"><td class="title"><span class="titleline"><a href="https://anthropic.com/news">Claude 4.5 released by Anthropic</a> (<span class="sitestr">anthropic.com</span>)</span></td></tr>
      <tr><td class="subtext"><span class="score">340 points</span> by <a class="hnuser">alice</a></td></tr>
      <tr class="athing submission" id="3002"><td class="title"><span class="titleline"><a href="https://sqlite.org/new">SQLite 3.51 released</a> (<span class="sitestr">sqlite.org</span>)</span></td></tr>
      <tr><td class="subtext"><span class="score">280 points</span> by <a class="hnuser">drh</a></td></tr>
    </tbody></table></body></html>`

    const hnPage2 = `<!doctype html><html><body><table id="hnmain"><tbody>
      <tr class="athing submission" id="3003"><td class="title"><span class="titleline"><a href="https://bench.dev/opus">Evaluating Opus 5.6 on real engineering tasks</a> (<span class="sitestr">bench.dev</span>)</span></td></tr>
      <tr><td class="subtext"><span class="score">190 points</span> by <a class="hnuser">bob</a></td></tr>
      <tr class="athing submission" id="3004"><td class="title"><span class="titleline"><a href="https://rust-lang.org/blog">Rust 1.92 compiler speedups</a> (<span class="sitestr">rust-lang.org</span>)</span></td></tr>
      <tr><td class="subtext"><span class="score">210 points</span> by <a class="hnuser">carol</a></td></tr>
    </tbody></table></body></html>`

    const hnPage3 = `<!doctype html><html><body><table id="hnmain"><tbody>
      <tr class="athing submission" id="3005"><td class="title"><span class="titleline"><a href="https://evals.io/sonnet">Sonnet and Haiku latency benchmarks</a> (<span class="sitestr">evals.io</span>)</span></td></tr>
      <tr><td class="subtext"><span class="score">125 points</span> by <a class="hnuser">dave</a></td></tr>
    </tbody></table></body></html>`

    const fetchedHnPages: string[] = []
    await ext.context.route('https://news.ycombinator.com/**', (route) => {
      const url = route.request().url()
      fetchedHnPages.push(url)
      if (url.includes('p=2')) return route.fulfill({ status: 200, contentType: 'text/html', body: hnPage2 })
      if (url.includes('p=3')) return route.fulfill({ status: 200, contentType: 'text/html', body: hnPage3 })
      return route.fulfill({ status: 200, contentType: 'text/html', body: hnPage1 })
    })

    let discoveredRuleId = ''
    let discoveredTopicId = ''
    let missedPostIdsFromEval: string[] = []
    let refinedMatchedCount = 0

    let agentStep = 0
    const mock = await installMockFilterServer(ext.context, {
      tier: 'pro',
      askAiHandler: (reqBody, state) => {
        const messages = Array.isArray(reqBody.messages) ? reqBody.messages : []
        const latestUser = (messages.at(-1) as { content?: string } | undefined)?.content ?? ''
        // First user turn: create initial rule + custom AI topic via normal single-step final response
        if (latestUser.includes('Create initial Claude rule')) {
          state.askAiUsed += 1
          return {
            status: 'final',
            reply: 'Created initial HN rule and custom AI filter.',
            cards: [
              {
                kind: 'rule',
                mode: 'create',
                platform: 'hackernews',
                name: 'Hide Claude HN',
                action: 'mark',
                condition: "post.title contains 'claude'",
              },
              {
                kind: 'custom_ai_topic',
                mode: 'create',
                name: 'Claude Discussions',
                prompt: 'Is {post} about Claude?',
              },
            ],
            retries: 0,
            usage: {
              used: state.askAiUsed,
              limit: state.askAiLimit,
              remaining: state.askAiLimit - state.askAiUsed,
              resetAt: '2099-01-01T00:00:00.000Z',
            },
          }
        }

        // Second user turn: full multi-step tool-calling agent loop
        agentStep++
        if (agentStep === 1) {
          state.askAiUsed += 1
          return {
            status: 'tool_calls',
            runId: 'run_e2e_1',
            continuationToken: 'tok_step_1',
            step: 1,
            maxSteps: 6,
            toolCalls: [
              { id: 'tc_rules', name: 'list_rules', arguments: { platform: 'hackernews' } },
              { id: 'tc_topics', name: 'list_ai_topics', arguments: {} },
              { id: 'tc_samples', name: 'fetch_samples', arguments: { platform: 'hackernews', pages: 3 } },
            ],
            assistantMessage: {
              role: 'assistant',
              content: null,
              tool_calls: [
                {
                  id: 'tc_rules',
                  type: 'function',
                  function: { name: 'list_rules', arguments: '{"platform":"hackernews"}' },
                },
                { id: 'tc_topics', type: 'function', function: { name: 'list_ai_topics', arguments: '{}' } },
                {
                  id: 'tc_samples',
                  type: 'function',
                  function: { name: 'fetch_samples', arguments: '{"platform":"hackernews","pages":3}' },
                },
              ],
            },
            usage: {
              used: state.askAiUsed,
              limit: state.askAiLimit,
              remaining: state.askAiLimit - state.askAiUsed,
              resetAt: '2099-01-01T00:00:00.000Z',
            },
          }
        }

        const agentMessages = Array.isArray(reqBody.agentMessages) ? (reqBody.agentMessages as Array<any>) : []
        if (agentStep === 2) {
          const rulesTool = agentMessages.find((m) => m.role === 'tool' && m.tool_call_id === 'tc_rules')
          const topicsTool = agentMessages.find((m) => m.role === 'tool' && m.tool_call_id === 'tc_topics')
          const parsedRules = JSON.parse(rulesTool.content)
          const parsedTopics = JSON.parse(topicsTool.content)
          discoveredRuleId = parsedRules.rules[0]?.id ?? ''
          discoveredTopicId = parsedTopics.topics.find((t: any) => !t.isBuiltin)?.id ?? ''

          return {
            status: 'tool_calls',
            runId: 'run_e2e_1',
            continuationToken: 'tok_step_2',
            step: 2,
            maxSteps: 6,
            toolCalls: [
              {
                id: 'tc_eval_1',
                name: 'evaluate_rule',
                arguments: {
                  platform: 'hackernews',
                  condition: "post.title contains 'claude'",
                  watchTerms: ['claude', 'opus', 'sonnet', 'haiku'],
                },
              },
            ],
            assistantMessage: {
              role: 'assistant',
              content: null,
              tool_calls: [
                {
                  id: 'tc_eval_1',
                  type: 'function',
                  function: {
                    name: 'evaluate_rule',
                    arguments: JSON.stringify({
                      platform: 'hackernews',
                      condition: "post.title contains 'claude'",
                      watchTerms: ['claude', 'opus', 'sonnet', 'haiku'],
                    }),
                  },
                },
              ],
            },
            usage: {
              used: state.askAiUsed,
              limit: state.askAiLimit,
              remaining: state.askAiLimit - state.askAiUsed,
              resetAt: '2099-01-01T00:00:00.000Z',
            },
          }
        }

        if (agentStep === 3) {
          const eval1 = JSON.parse(
            agentMessages.find((m) => m.role === 'tool' && m.tool_call_id === 'tc_eval_1').content,
          )
          missedPostIdsFromEval = (eval1.potentialFalseNegatives ?? []).map((x: any) => x.id)

          const refinedCondition =
            "post.title contains 'claude' || post.title contains 'opus' || post.title contains 'sonnet' || post.title contains 'haiku'"
          return {
            status: 'tool_calls',
            runId: 'run_e2e_1',
            continuationToken: 'tok_step_3',
            step: 3,
            maxSteps: 6,
            toolCalls: [
              {
                id: 'tc_eval_2',
                name: 'evaluate_rule',
                arguments: {
                  platform: 'hackernews',
                  condition: refinedCondition,
                  watchTerms: ['claude', 'opus', 'sonnet', 'haiku'],
                },
              },
            ],
            assistantMessage: {
              role: 'assistant',
              content: null,
              tool_calls: [
                {
                  id: 'tc_eval_2',
                  type: 'function',
                  function: {
                    name: 'evaluate_rule',
                    arguments: JSON.stringify({
                      platform: 'hackernews',
                      condition: refinedCondition,
                      watchTerms: ['claude', 'opus', 'sonnet', 'haiku'],
                    }),
                  },
                },
              ],
            },
            usage: {
              used: state.askAiUsed,
              limit: state.askAiLimit,
              remaining: state.askAiLimit - state.askAiUsed,
              resetAt: '2099-01-01T00:00:00.000Z',
            },
          }
        }

        const eval2 = JSON.parse(agentMessages.find((m) => m.role === 'tool' && m.tool_call_id === 'tc_eval_2').content)
        refinedMatchedCount = eval2.matchedCount

        return {
          status: 'final',
          reply: `Tested on HN pages 1–3 (5 real posts): matched ${refinedMatchedCount} posts including Opus 5.6, Sonnet, and Haiku.`,
          cards: [
            {
              kind: 'rule',
              mode: 'update',
              targetId: discoveredRuleId,
              enabled: true,
              platform: 'hackernews',
              name: 'Hide Claude & Models HN',
              action: 'mark',
              condition:
                "post.title contains 'claude' || post.title contains 'opus' || post.title contains 'sonnet' || post.title contains 'haiku'",
            },
            {
              kind: 'custom_ai_topic',
              mode: 'update',
              targetId: discoveredTopicId,
              name: 'Anthropic & Claude Models',
              prompt: 'Is {post} about Anthropic, Claude, Opus, Sonnet, or Haiku?',
            },
          ],
          retries: 0,
          usage: {
            used: state.askAiUsed,
            limit: state.askAiLimit,
            remaining: state.askAiLimit - state.askAiUsed,
            resetAt: '2099-01-01T00:00:00.000Z',
          },
        }
      },
    })
    await ext.setAuthToken('e2e-pro-token')

    const page = await ext.openOptions('ask-ai')
    const composer = page.getByPlaceholder('Ask AI to filter anything on any site...')
    await composer.waitFor({ state: 'visible' })

    // 1. Seed initial rule + custom AI filter via Ask AI
    await composer.fill('Create initial Claude rule on Hacker News')
    await page.getByRole('button', { name: 'Send' }).click()
    await page.getByRole('button', { name: 'Save & Enable', exact: true }).click()
    await page.getByRole('button', { name: 'Save & Enable AI Filter', exact: true }).click()
    await page.waitForFunction(
      () =>
        Array.from(document.querySelectorAll('button')).filter((b) => b.textContent?.includes('Enabled')).length >= 2,
    )

    // 2. Ask AI to inspect & update the existing rule and verify across HN pages 1-3
    await composer.fill('Update my HN Claude rule to also catch Opus 5.6, Sonnet, and Haiku and verify on HN pages 1-3')
    await page.getByRole('button', { name: 'Send' }).click()

    await page.getByText('Update Expression Rule', { exact: true }).waitFor({ state: 'visible', timeout: 10_000 })
    await page.getByText('Update Custom AI Filter', { exact: true }).waitFor({ state: 'visible' })
    await page.getByText('Updating existing rule: Hide Claude HN').waitFor({ state: 'visible' })
    await page
      .getByRole('button', { name: /5 steps · Tested rule: 3 \/ 5 matched on HN \(pages 1–3\)/ })
      .waitFor({ state: 'visible' })
    await page.getByRole('button', { name: /Dry-run: 3 \/ 5 matched · Pages 1–3/ }).waitFor({ state: 'visible' })

    // Verify real multi-page HN fetch, false-negative detection, refinement, and 1-quota-per-turn deduction (2 total turns -> 48/50 left)
    expect(fetchedHnPages).toEqual([
      'https://news.ycombinator.com/news?p=1',
      'https://news.ycombinator.com/news?p=2',
      'https://news.ycombinator.com/news?p=3',
    ])
    expect(discoveredRuleId).toBeTruthy()
    expect(discoveredTopicId).toBeTruthy()
    expect(missedPostIdsFromEval).toEqual(['3003', '3005'])
    expect(refinedMatchedCount).toBe(3)
    expect(mock.askAiUsed).toBe(2)
    await page.getByText('48/50 left').waitFor({ state: 'visible' })

    // 3. Apply in-place updates, verify Undo reverts cleanly, then re-apply and confirm NO duplicates
    const updateRuleCard = page.locator('div.rounded-lg').filter({ hasText: 'Update Expression Rule' }).first()
    await updateRuleCard.getByRole('button', { name: 'Update Rule', exact: true }).click()
    await updateRuleCard.getByRole('button', { name: 'Updated', exact: true }).waitFor({ state: 'visible' })
    await updateRuleCard.getByRole('button', { name: 'Undo', exact: true }).click()
    await updateRuleCard.getByRole('button', { name: 'Update Rule', exact: true }).waitFor({ state: 'visible' })
    await updateRuleCard.getByText('Updating existing rule: Hide Claude HN').waitFor({ state: 'visible' })

    // Re-apply both in-place updates
    await updateRuleCard.getByRole('button', { name: 'Update Rule', exact: true }).click()
    await page.getByRole('button', { name: 'Update AI Filter', exact: true }).click()
    await page.waitForFunction(
      () =>
        Array.from(document.querySelectorAll('button')).filter((b) => b.textContent?.includes('Updated')).length >= 2,
    )

    // Verify Rules tab has ONLY 1 rule with the updated name
    await page.getByRole('button', { name: 'Rules', exact: true }).click()
    await page.getByText('Hide Claude & Models HN', { exact: true }).waitFor({ state: 'visible' })
    expect(await page.getByText('Hide Claude HN', { exact: true }).count()).toBe(0)

    // Verify AI Filter tab has ONLY 1 custom topic with the updated name
    await page.getByRole('button', { name: 'AI Filter', exact: true }).click()
    await page.getByText('Anthropic & Claude Models', { exact: true }).waitFor({ state: 'visible' })
    expect(await page.getByText('Claude Discussions', { exact: true }).count()).toBe(0)

    expect(ext.diagnostics.consoleErrors).toEqual([])
    expect(ext.diagnostics.pageErrors).toEqual([])
    expect(ext.diagnostics.failedApiRequests).toEqual([])
  })

  it('supports custom BYOK System One endpoint and model (OpenCode Go) end-to-end from Options UI to live feed classification', async () => {
    ext = await launchExtension()
    await installMockFilterServer(ext.context)

    const capturedSystemOneRequests: Array<{ url: string; auth: string | undefined; model: string }> = []
    await ext.context.route('https://opencode.ai/inference/**', async (route) => {
      const req = route.request()
      const body = req.postDataJSON() as {
        model: string
        state: { posts: Array<{ id: string; text: string }> }
        questions: Record<string, unknown>
      }
      capturedSystemOneRequests.push({
        url: req.url(),
        auth: req.headers()['authorization'],
        model: body.model,
      })
      const answers: Record<string, { type: string; noul: number }> = {}
      for (const post of body.state.posts) {
        const isSlop = post.text.includes('Revolutionary AGI Model')
        answers[`${post.id}__ai_slop`] = { type: 'noul', noul: isSlop ? 0.96 : 0.05 }
      }
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ model: body.model, answers }),
      })
    })

    // 1. Open Options -> AI Filter, expand BYOK card, pick OpenCode Go preset, enter key + base URL, and save
    const optionsPage = await ext.openOptions('ai')
    await optionsPage.getByRole('button', { name: /Bring Your Own API Key/i }).click()
    await optionsPage.getByRole('button', { name: 'OpenCode Go', exact: true }).click()
    await optionsPage.getByLabel('API key', { exact: true }).fill('oc_e2e_secret')
    // Paste base URL without /systemone to verify automatic normalization on save
    await optionsPage.getByLabel(/System One endpoint/i).fill('https://opencode.ai/inference/go/systemone/v1')
    await optionsPage.getByRole('button', { name: 'Save', exact: true }).click()

    await optionsPage.getByText('BYOK Mode Active', { exact: true }).waitFor({ state: 'visible' })
    await optionsPage.getByText('Direct calls to opencode.ai (jev-1.16)').waitFor({ state: 'visible' })
    expect(await optionsPage.getByLabel(/System One endpoint/i).inputValue()).toBe(
      'https://opencode.ai/inference/go/systemone/v1/systemone',
    )

    // Enable AI Slop & Hype topic without signing in (BYOK-only)
    const aiSlopCard = optionsPage
      .locator('div')
      .filter({ has: optionsPage.getByText('AI Slop & Hype', { exact: true }) })
      .filter({ has: optionsPage.getByRole('switch') })
      .last()
    await aiSlopCard.getByRole('switch').first().click()

    // 2. Load HN fixture and confirm background SW posts to OpenCode Go with model jev-1.16 and collapses matching story
    await ext.context.route('https://news.ycombinator.com/**', (route) =>
      route.fulfill({
        status: 200,
        contentType: 'text/html; charset=utf-8',
        body: HN_FIXTURE_HTML,
      }),
    )

    const hnPage = await ext.context.newPage()
    ext.attachPageDiagnostics(hnPage)
    await hnPage.goto('https://news.ycombinator.com/', { waitUntil: 'domcontentloaded' })

    const aiBanner = hnPage.locator('tr[data-tf-hn-banner-for="1003"]')
    await aiBanner.waitFor({ state: 'visible', timeout: 10_000 })
    expect(await aiBanner.textContent()).toContain('[AI]')
    expect(await aiBanner.textContent()).toContain('AI Slop & Hype')

    expect(capturedSystemOneRequests.length).toBeGreaterThanOrEqual(1)
    expect(capturedSystemOneRequests[0]).toEqual({
      url: 'https://opencode.ai/inference/go/systemone/v1/systemone',
      auth: 'Bearer oc_e2e_secret',
      model: 'jev-1.16',
    })

    expect(ext.diagnostics.consoleErrors).toEqual([])
    expect(ext.diagnostics.pageErrors).toEqual([])
    expect(ext.diagnostics.failedApiRequests).toEqual([])
  })

  it('collapses un-hydrated New X SSR streaming replies immediately via x-web:graphql-request-stream without leaking bridge-ping timers', async () => {
    ext = await launchExtension()
    await installMockFilterServer(ext.context)

    // Seed static collapse rule `user.blue_verified && tweet.is_reply` (action: mark) in extension IDB
    const optionsPage = await ext.openOptions('rules')
    await optionsPage.getByRole('button', { name: 'Add Rule' }).waitFor({ state: 'visible' })
    await optionsPage.evaluate(async () => {
      const req = indexedDB.open('twitter-filter')
      const db = await new Promise<IDBDatabase>((resolve, reject) => {
        req.onsuccess = () => resolve(req.result)
        req.onerror = () => reject(req.error)
      })
      const tx = db.transaction(['rules', 'kv'], 'readwrite')
      tx.objectStore('rules').put({
        id: 'e2e-ssr-blue-replies',
        platform: 'x',
        name: 'Blue Verified Replies',
        condition: 'user.blue_verified && tweet.is_reply',
        action: 'mark',
      })
      const configsReq = tx.objectStore('kv').get('rule-configs')
      const existing = await new Promise<Record<string, unknown>>((resolve) => {
        configsReq.onsuccess = () => resolve((configsReq.result as Record<string, unknown>) || {})
        configsReq.onerror = () => resolve({})
      })
      existing['e2e-ssr-blue-replies'] = { enabled: true }
      tx.objectStore('kv').put(existing, 'rule-configs')
      await new Promise<void>((resolve, reject) => {
        tx.oncomplete = () => resolve()
        tx.onerror = () => reject(tx.error)
      })
      db.close()
    })

    const ssrStreamChunk = JSON.stringify([
      {
        kind: 1,
        requestId: 3,
        key: 'TweetDetail{}',
        result: {
          kind: 0,
          value: {
            data: {
              threaded_conversation_with_injections_v2: {
                instructions: [
                  {
                    entries: [
                      {
                        content: {
                          itemContent: {
                            tweet_results: {
                              result: {
                                __typename: 'Tweet',
                                rest_id: '2138637288787861806',
                                core: {
                                  user_results: {
                                    result: {
                                      __typename: 'User',
                                      rest_id: '121908437',
                                      core: { name: '图拉鼎', screen_name: 'tualatrix' },
                                      avatar: { image_url: 'https://pbs.twimg.com/focal.jpg' },
                                      relationship_counts: { followers: 115056, following: 1486 },
                                      verification: { is_blue_verified: true },
                                    },
                                  },
                                },
                                details: { full_text: 'Main focal post body' },
                              },
                            },
                          },
                        },
                      },
                      {
                        content: {
                          items: [
                            {
                              item: {
                                itemContent: {
                                  tweet_results: {
                                    result: {
                                      __typename: 'Tweet',
                                      rest_id: '2138810175037562996',
                                      core: {
                                        user_results: {
                                          result: {
                                            __typename: 'User',
                                            rest_id: '9001',
                                            core: { name: 'C L', screen_name: 'Smateur' },
                                            avatar: { image_url: 'https://pbs.twimg.com/r1.jpg' },
                                            relationship_counts: { followers: 200, following: 80 },
                                            verification: { is_blue_verified: true },
                                          },
                                        },
                                      },
                                      details: { full_text: 'Blue verified reply that must collapse before hydration' },
                                      reply_to_results: { rest_id: '2138637288787861806' },
                                    },
                                  },
                                },
                              },
                            },
                          ],
                        },
                      },
                      {
                        content: {
                          items: [
                            {
                              item: {
                                itemContent: {
                                  tweet_results: {
                                    result: {
                                      __typename: 'Tweet',
                                      rest_id: '2138648127506891126',
                                      core: {
                                        user_results: {
                                          result: {
                                            __typename: 'User',
                                            rest_id: '9002',
                                            core: { name: 'Regular User', screen_name: 'yihao_wenzheng' },
                                            avatar: { image_url: 'https://pbs.twimg.com/r2.jpg' },
                                            relationship_counts: { followers: 120, following: 60 },
                                            verification: { is_blue_verified: false },
                                          },
                                        },
                                      },
                                      details: { full_text: 'Non-blue reply stays visible' },
                                      reply_to_results: { rest_id: '2138637288787861806' },
                                    },
                                  },
                                },
                              },
                            },
                          ],
                        },
                      },
                    ],
                  },
                ],
              },
            },
          },
        },
      },
    ]).replace(/</g, '\\u003c')

    // Realistic New X SSR document: NO client GraphQL fetch and NO React hydration (__reactFiber absent)
    const newXSsrHtml = `<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><title>Post / X</title></head>
<body>
  <main>
    <div tabindex="-1" data-navigation-stop="">
      <article class="flex flex-col gap-1" id="focal-post">
        <a href="/tualatrix">@tualatrix</a>
        <div>Main focal post body</div>
      </article>
    </div>
    <script type="application/json" id="gql-stream-1" data-graphql-request-stream="">${ssrStreamChunk}</script>
    <script>
      (() => {
        const el = document.getElementById('gql-stream-1');
        const payload = el ? el.textContent : null;
        document.dispatchEvent(new CustomEvent('x-web:graphql-request-stream', { detail: payload, cancelable: true }));
        el?.remove();
      })();
    </script>
    <ul>
      <li data-index="0">
        <div role="link" data-href="/Smateur/status/2138810175037562996">
          <article class="flex flex-col gap-1" id="reply-blue">
            <a href="/Smateur">@Smateur</a>
            <div id="reply-blue-body">Blue verified reply that must collapse before hydration</div>
          </article>
        </div>
      </li>
      <li data-index="1">
        <div role="link" data-href="/yihao_wenzheng/status/2138648127506891126">
          <article class="flex flex-col gap-1" id="reply-normal">
            <a href="/yihao_wenzheng">@yihao_wenzheng</a>
            <div>Non-blue reply stays visible</div>
          </article>
        </div>
      </li>
    </ul>
  </main>
</body>
</html>`

    await ext.context.route('https://x.com/tualatrix/status/2138637288787861806', (route) =>
      route.fulfill({
        status: 200,
        contentType: 'text/html; charset=utf-8',
        body: newXSsrHtml,
      }),
    )

    const xPage = await ext.context.newPage()
    ext.attachPageDiagnostics(xPage)
    await xPage.addInitScript(() => {
      ;(window as any).__e2eBridgePingCount = 0
      window.addEventListener('twitter-filter:bridge-ping', () => {
        ;(window as any).__e2eBridgePingCount++
      })
    })

    await xPage.goto('https://x.com/tualatrix/status/2138637288787861806', { waitUntil: 'domcontentloaded' })

    // Un-hydrated SSR blue-verified reply collapses purely from SSR stream cache without __reactFiber
    await xPage.waitForFunction(
      () => document.querySelector('#reply-blue')?.getAttribute('data-tf-ai-mode') === 'collapsed',
      { timeout: 5_000 },
    )

    const state = await xPage.evaluate(() => {
      const focal = document.querySelector('#focal-post')!
      const blue = document.querySelector('#reply-blue')!
      const blueBody = document.querySelector('#reply-blue-body')!
      const normal = document.querySelector('#reply-normal')!
      return {
        focalMode: focal.getAttribute('data-tf-ai-mode'),
        focalTweetId: focal.getAttribute('data-tf-tweet-id'),
        blueFiltered: blue.getAttribute('data-tf-filtered'),
        blueMode: blue.getAttribute('data-tf-ai-mode'),
        blueBodyDisplay: getComputedStyle(blueBody).display,
        normalMode: normal.getAttribute('data-tf-ai-mode'),
        pingAtReady: (window as any).__e2eBridgePingCount as number,
      }
    })

    expect(state.focalTweetId).toBe('2138637288787861806')
    expect(state.focalMode).toBeNull()
    expect(state.blueFiltered).toBe('e2e-ssr-blue-replies')
    expect(state.blueMode).toBe('collapsed')
    expect(state.blueBodyDisplay).toBe('none')
    expect(state.normalMode).toBeNull()

    // Verify no 50ms bridge-ping setInterval leak continues firing after handshake
    await xPage.waitForTimeout(300)
    const pingAfterWait = await xPage.evaluate(() => (window as any).__e2eBridgePingCount as number)
    expect(pingAfterWait).toBe(state.pingAtReady)

    expect(ext.diagnostics.consoleErrors).toEqual([])
    expect(ext.diagnostics.pageErrors).toEqual([])
    expect(ext.diagnostics.failedApiRequests).toEqual([])
  })
})
