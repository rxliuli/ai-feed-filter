# Rule Expression Reference

In AI Feed Filter, X (Twitter) rules use a simple expression language to match tweets. Each rule has a **condition** (expression) and/or a **screen name list**, plus an **action** (`mark`, `hide`, or `block`).

## Available Fields

### User fields

| Field                        | Type          | Description                                   |
| ---------------------------- | ------------- | --------------------------------------------- |
| `user.id`                    | string / null | Numeric user ID                               |
| `user.name`                  | string        | Display name                                  |
| `user.screen_name`           | string        | Username / handle                             |
| `user.description`           | string / null | Bio                                           |
| `user.location`              | string / null | User-defined location (free text, not GPS)    |
| `user.url`                   | string / null | Profile URL                                   |
| `user.default_profile`       | boolean       | Has default profile (never customized banner) |
| `user.default_profile_image` | boolean       | Has default profile image (egg avatar)        |
| `user.avatar`                | string / null | Avatar image URL                              |
| `user.blue_verified`         | boolean       | Paid blue checkmark                           |
| `user.verified`              | boolean       | Gray/gold verification badge                  |
| `user.verified_type`         | string / null | e.g. "Business", "Government"                 |
| `user.followers`             | number / null | Follower count                                |
| `user.following`             | number / null | Following count                               |
| `user.statuses_count`        | number / null | Total tweets posted                           |
| `user.created_at`            | string / null | Account creation date (ISO)                   |

### Relationship & privacy fields

| Field               | Type    | Description                   |
| ------------------- | ------- | ----------------------------- |
| `user.protected`    | boolean | Account is protected (locked) |
| `user.is_following` | boolean | You follow this user          |
| `user.followed_by`  | boolean | This user follows you         |
| `user.blocking`     | boolean | You are blocking this user    |
| `user.blocked_by`   | boolean | This user is blocking you     |
| `user.muting`       | boolean | You are muting this user      |

### Tweet fields

| Field               | Type          | Description                                                                                                                                                                                                       |
| ------------------- | ------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `tweet.id`          | string        | Numeric tweet ID                                                                                                                                                                                                  |
| `tweet.text`        | string        | Tweet text content                                                                                                                                                                                                |
| `tweet.is_reply`    | boolean       | Is a reply                                                                                                                                                                                                        |
| `tweet.has_links`   | boolean       | Contains links                                                                                                                                                                                                    |
| `tweet.has_media`   | boolean       | Contains images/videos                                                                                                                                                                                            |
| `tweet.lang`        | string / null | [BCP 47](https://www.iana.org/assignments/language-subtag-registry/language-subtag-registry) language code (e.g. `"en"`, `"ja"`, `"zh"`). Special values: `"und"` (undetermined), `"zxx"` (no linguistic content) |
| `tweet.is_promoted` | boolean       | Is a promoted (ad) tweet                                                                                                                                                                                          |

### Community signal fields

Resolved asynchronously from X's own "About this account" data and shared across users via
a community cache — unlike every field above, these aren't available synchronously from
the timeline response. A rule using one of these fields simply doesn't match a given tweet
until resolution completes (which can take a moment the first time you encounter an
account), and **`block` cannot be used with a condition that references them** — this data
can be wrong or spoofed (e.g. via VPN), so pair it with `hide` and combine it with another
structural condition rather than using it standalone. The first time you save, edit, or
subscribe to a rule using one of these fields, a one-time dialog explains what gets shared.

| Field                       | Type                            | Description                                                                                        |
| --------------------------- | ------------------------------- | -------------------------------------------------------------------------------------------------- |
| `user.based_in`             | string / null                   | X's inferred current location for the account — a country or region/continent name                 |
| `user.based_in_granularity` | `"country"` / `"region"` / null | Whether `based_in` resolved to a specific country or only a broader region                         |
| `user.likely_proxy`         | boolean / null                  | X's own suspicion that the account is using a proxy/VPN — weak, noisy signal; never use standalone |
| `user.connected_region`     | string / null                   | App Store/Play payment region — more stable than `based_in`, harder to spoof                       |
| `user.connected_platform`   | string / null                   | Which store/platform `connected_region` came from, e.g. `"App Store"`, `"Android App"`, `"Web"`    |

`null` is a normal, legitimate value here (not an error) — it means the account resolved
successfully but genuinely has no value for that field, which is common for political/
diplomatic/major-org accounts (`based_in`) or accounts connected via the web rather than an
app (`connected_region`/`connected_platform`). It works with `==`/`!=` like any other value.

## Operators

| Operator             | Description                                                                                         |
| -------------------- | --------------------------------------------------------------------------------------------------- |
| `==`, `!=`           | Equality / inequality                                                                               |
| `<`, `>`, `<=`, `>=` | Numeric comparison                                                                                  |
| `&&`, `\|\|`         | Logical AND / OR                                                                                    |
| `!`                  | Logical NOT                                                                                         |
| `+`, `-`, `*`, `/`   | Arithmetic                                                                                          |
| `contains`           | Case-insensitive substring match                                                                    |
| `matches`            | Regex match (Unicode mode — `\p{...}` property escapes supported, e.g. `\p{Extended_Pictographic}`) |

## Built-in Functions

| Function           | Description                           |
| ------------------ | ------------------------------------- |
| `is_null(val)`     | Check if value is null/undefined      |
| `len(val)`         | String length                         |
| `days_since(date)` | Days elapsed since an ISO date string |
| `lower(val)`       | Convert string to lowercase           |

## Examples

### Keyword filtering

```
tweet.text contains 'crypto' || user.description contains 'crypto'
```

### Suspicious accounts (low follower ratio + new account)

```
user.followers / user.following < 0.01 && days_since(user.created_at) < 30
```

### Bot-like username pattern (letters followed by 8+ digits)

```
user.screen_name matches '^[a-zA-Z]+\d{8,}$'
```

### Default or missing avatar

```
is_null(user.avatar) || user.avatar contains 'default_profile'
```

### Hide blocked users that still appear in timeline

```
user.blocking == true
```

### Mark protected accounts that don't follow you

```
user.protected == true && user.followed_by == false
```

### Hide tweets from users you're muting (in case they leak through)

```
user.muting == true
```

### Only show tweets from accounts you follow

```
user.is_following == false
```

### Low-follower accounts flagged as likely proxy/VPN users

Combine a weak community signal with a structural one rather than using it standalone (action `hide`, never `block`):

```
user.likely_proxy == true && user.followers < 20
```

### Emoji-only replies

Catch replies that contain only emoji and whitespace (commonly used by spam bots):

```
tweet.is_reply && tweet.text matches '^(@\w+\s+)*[\p{Emoji}\p{Emoji_Component}\s]+$' && len(tweet.text) > 7 && user.followers < 50
```

### Complex: new unverified account with spam keywords

```
days_since(user.created_at) < 7
  && user.blue_verified == false
  && (tweet.text contains 'free' && tweet.text contains 'mint')
```
