export function addStyle(shadow: ShadowRoot, styles: string[]) {
  const css = styles.join('\n').replaceAll(':root', ':host')

  // Extract @property declarations and hoist to document head,
  // because @property doesn't work inside Shadow DOM <style> elements.
  // https://github.com/tailwindlabs/tailwindcss/issues/15005
  const propertyRules: string[] = []
  const shadowCss = css.replace(/@property\s+[^{]+\{[^}]*\}/g, (match) => {
    propertyRules.push(match)
    return ''
  })

  if (propertyRules.length > 0) {
    const propStyle = document.createElement('style')
    propStyle.textContent = propertyRules.join('\n')
    document.head.appendChild(propStyle)
  }

  const style = document.createElement('style')
  style.textContent = shadowCss
  if (shadow.firstChild) {
    shadow.insertBefore(style, shadow.firstChild)
  } else {
    shadow.appendChild(style)
  }
}
