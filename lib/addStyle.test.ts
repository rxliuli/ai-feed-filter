import { describe, expect, it } from 'vitest'
import { addStyle } from './addStyle'

describe('addStyle', () => {
  it('should add a style to the shadow root', () => {
    const div = document.createElement('div')
    div.attachShadow({ mode: 'open' })
    document.body.appendChild(div)
    const root = div.shadowRoot!
    addStyle(root, ['.test { color: red; }'])
    const span = document.createElement('span')
    span.classList.add('test')
    root.appendChild(span)
    expect(getComputedStyle(root.querySelector('span')!).color).toBe('rgb(255, 0, 0)')
  })

  it('should hoist @property declarations to document head', () => {
    const div = document.createElement('div')
    div.attachShadow({ mode: 'open' })
    document.body.appendChild(div)
    const root = div.shadowRoot!

    const css = `
@property --tw-translate-x {
  syntax: "*";
  inherits: false;
  initial-value: 0;
}

@property --tw-translate-y {
  syntax: "*";
  inherits: false;
  initial-value: 0;
}

.test { color: blue; }
`
    addStyle(root, [css])

    // @property should NOT be in the shadow DOM style
    const shadowStyle = root.querySelector('style')!
    expect(shadowStyle.textContent).not.toContain('@property')
    expect(shadowStyle.textContent).toContain('.test { color: blue; }')

    // @property should be hoisted to document head
    const headStyles = document.head.querySelectorAll('style')
    const hoisted = Array.from(headStyles).find((s) => s.textContent!.includes('@property --tw-translate-x'))
    expect(hoisted).toBeDefined()
    expect(hoisted!.textContent).toContain('@property --tw-translate-y')
  })
})
