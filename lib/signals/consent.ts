import { getSignalConsentAcknowledged, setSignalConsentAcknowledged } from '../db'

export const SIGNAL_CONSENT_TITLE = 'About community location signals'
export const SIGNAL_CONSENT_DESCRIPTION =
  "This rule checks an account's inferred location (not yours). To answer it, AI Feed Filter " +
  'may look up X\'s own "About this account" data for accounts you encounter and share the ' +
  'result — just the account ID and the resolved value, never your identity or which tweets ' +
  "you viewed — to a shared community cache, so other users don't have to repeat the same " +
  'lookup. You can stop this at any time by removing rules that use these fields.'

export class SignalConsentDeclinedError extends Error {
  constructor() {
    super('User declined the community signal consent dialog')
    this.name = 'SignalConsentDeclinedError'
  }
}

/**
 * Gate for the first time a save, edit, or subscribe action would activate a rule using a
 * community signal field (user.based_in / user.based_in_granularity / user.likely_proxy /
 * user.connected_region — see lib/signals/detect.ts). Shows a one-time disclosure via the
 * given confirm function; never shown again once acknowledged. Returns false if the user
 * declines — the caller must abort the action without partially applying it.
 *
 * Takes `confirm` as a parameter (from useConfirm()) rather than importing a specific UI
 * component, so this stays callable from any component/mutation that has one.
 */
export async function ensureSignalConsent(
  confirm: (options: { title: string; description: string }) => Promise<boolean>,
): Promise<boolean> {
  if (await getSignalConsentAcknowledged()) return true
  const acknowledged = await confirm({ title: SIGNAL_CONSENT_TITLE, description: SIGNAL_CONSENT_DESCRIPTION })
  if (acknowledged) await setSignalConsentAcknowledged()
  return acknowledged
}
