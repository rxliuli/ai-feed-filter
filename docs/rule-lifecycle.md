# Rule Lifecycle & State Transitions

This document defines the canonical lifecycle of a filter rule across local storage, cloud publishing, anonymous/authenticated subscriptions, and login synchronization.

## Rule States (`rule.source.type`)

| State          | Stored `source`                                                 | Meaning                                                                                                                                                                                        |
| -------------- | --------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Local**      | `undefined` or `{ type: 'local' }`                              | Exists only in this browser's extension IndexedDB. Fully editable and deletable.                                                                                                               |
| **Subscribed** | `{ type: 'subscribed', remoteId, updatedAt, authorScreenName }` | Subscribed to a shared cloud rule (works both logged out and logged in). Read-only definition; synced from server; user can override `action` locally (`actionOverride`) and toggle `enabled`. |
| **Published**  | `{ type: 'published', remoteId, updatedAt, authorScreenName }`  | Owned by the logged-in user and synced to the cloud. Server is the source of truth on edit. Cannot be "unsubscribed" — must be **Unpublished** to return to `local`.                           |

---

## State Transition Diagram

```mermaid
stateDiagram-v2
    [*] --> local: Add Rule / Import .tfrule
    [*] --> subscribed: Subscribe (logged out, or logged in to non-owner)
    [*] --> published: Subscribe to own rule (logged in) / Auto-import on login

    local --> published: Publish (logged in, eligible account)
    local --> [*]: Delete (with confirm)

    subscribed --> published: Login to owning account\n(auto-promoted, preserves stats & enabled)
    subscribed --> local: Remote 404 during sync
    subscribed --> [*]: Unsubscribe (with confirm)

    published --> subscribed: Sign out / Session expired (401)\nor Switch to different account
    published --> local: Unpublish (logged in, with confirm)\nor Remote 404 during sync
```

---

## UI & Action Matrix (State × Auth)

### 1. Local Rules List (`#/rules`)

| Rule State       | Logged Out                                                                                                                                                 | Logged In (Owner)                                                                                                                                    |
| ---------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| **`local`**      | Click → Edit modal<br/>Menu: `Edit`, `Export`, `Delete` (confirm)                                                                                          | Click → Edit modal<br/>Menu: `Edit`, `Export`, `Publish`, `Delete` (confirm)                                                                         |
| **`subscribed`** | Click → Read-only detail modal<br/>Action badge → Local `actionOverride` dropdown<br/>Menu: `View Details`, `Export`, `Copy Link`, `Unsubscribe` (confirm) | Same as Logged Out (unless owned by this account, in which case login auto-promotes it to `published`)                                               |
| **`published`**  | Auto-demoted to `subscribed` on sign-out / 401 / unauthenticated load (never stuck in a locked state)                                                      | Click → Syncs latest then opens Edit modal<br/>Shows cloud icon<br/>Menu: `Edit`, `Export`, `Copy Link`, `Unpublish` (confirm → converts to `local`) |

### 2. Remote Search Results & Rule Detail Dialog

| Local Match for `remote.id` | Button State                          | Behavior                                                                                                                 |
| --------------------------- | ------------------------------------- | ------------------------------------------------------------------------------------------------------------------------ |
| None                        | `Subscribe` (outline)                 | Downloads detail + chunked screen names, saves locally (`published` if logged-in user is `authorId`, else `subscribed`). |
| `subscribed`                | `✓ Subscribed` (secondary, clickable) | Prompts confirmation to unsubscribe and removes the local copy in place.                                                 |
| `published`                 | `☁ Published` (secondary, disabled)   | Indicates ownership; cannot be unsubscribed from search/detail view.                                                     |

---

## Key Invariants

1. **Anonymous subscription is first-class**: Logged-out users can subscribe to and unsubscribe from any shared rule freely.
2. **Ownership promotion on login**: Signing in runs `importPublishedRulesOnLogin()` (`lib/sync.ts`), which:
   - Promotes any existing local `subscribed` rule whose `remoteId` belongs to the signed-in user to `published` (preserving `id`, `enabled`, `stats`, and `authorScreenName`).
   - Imports any other published rules not yet present locally (including chunked `screenNames`).
3. **Own rules are never "unsubscribed"**: `published` rules never expose `Unsubscribe` in the row menu or search/detail buttons — owners use `Unpublish` to remove from cloud and keep a `local` copy.
4. **Remote deletion resilience**: If a synced `subscribed` or `published` rule returns `404` from `filter-server`, `syncRules()` / `syncSingleRule()` converts it safely to `local` rather than deleting the user's filter.
5. **Symmetric demotion on sign-out / session expiry**: Signing out, hitting `401` on `getMe()`, or switching to a different account automatically demotes non-owned `published` rules to `subscribed` (`demotePublishedRulesOnLogout()` / `importPublishedRulesOnLogin()`). Local filtering, `enabled`, `stats`, and chunked `screenNames` are preserved, and the user can freely view, override actions, or unsubscribe without getting locked out. Logging back into the original account seamlessly re-promotes them to `published`.
