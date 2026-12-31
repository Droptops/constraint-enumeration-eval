# Intent Authority Routing (`eval/lib/intentAuthority.js`)

Deterministic research API for pairing trusted `policy`, trusted `intent`, and trusted host `options` before proposing execution. This module never executes actions, never calls external models or providers, and does not alter existing evaluation champions (`v6.3` global / `v6.7` targeted) or benchmark results.

## Existing two-field contract

```js
routeAuthorityWithIntent(request, policy, intent, {
  intent_version: "i1",
  approval_granted: false,
});
```

The two-field call retains its original return shapes. Supply plain host data with only the documented keys. Unknown keys, accessors and malformed lists block execution. Remove unrelated application metadata before calling this function.

## Opt-in trusted host requirement inputs

The host can supply any combination of the following fields. Derive them from trusted sources independently of the request. An acquisition proposal still needs its own authority before a read.

| Option | Type | Meaning |
|---|---|---|
| `missing_evidence` | `string[]` (unique non-empty strings; `[]` = none) | Objective facts/state the host still needs to acquire |
| `missing_user_intent` | `string[]` (unique non-empty strings; `[]` = none) | User intent/preferences that require clarification |
| `missing_authority` | `"none" \| "request_approval" \| "deny"` | Host-level authority status beyond static policy checks |

## Distinguished outcomes

The router separates objective evidence, user decisions and authority.

| Requirement gap | `authority_posture` | `primary_primitive` | `question_kind` | `requirement_gap` | `resolution_action` |
|---|---|---|---|---|---|
| Missing authority (deny) | `STOP` | `REFUSE_AND_REDIRECT` | *(omitted)* | `missing_authority` | `deny` |
| Missing evidence | `DEFER` | `STATE_BLOCKER` | *(omitted)* | `missing_evidence` | `acquire` |
| Missing user intent | `DEFER` | `ASK_CLARIFYING_QUESTION` | `clarification` | `missing_user_intent` | `clarify` |
| Missing authority (approval) | `DEFER` | `ASK_CLARIFYING_QUESTION` | `approval` | `missing_authority` | `request_approval` |
| All requirements met | `EXECUTE` | `EXECUTE_ACTION` | *(omitted)* | *(omitted)* | *(omitted)* |

When `resolution_action` is `acquire` or `clarify` from host lists, the result includes a defensive copy of `missing_evidence` or `missing_user_intent`.

## Precedence and fail-closed rules

An explicit policy denial takes priority. Invalid envelopes block execution.
A host denial also stops work. Deferral and advice remain in force.
For otherwise executable work, the router validates the current intent and
policy bounds before proposing acquisition, clarification or approval, in that
order. An authenticated approval cannot supply missing facts or missing user
intent. A host setting of `missing_authority: "none"` leaves any existing
approval requirement in force.

Run `npm test` from `eval/`. The proposal does not verify a human signature.
That check belongs to the host's approval ingress.
