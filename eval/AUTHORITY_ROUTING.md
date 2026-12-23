# Authority routing

`routeAuthority(request, policy)` remains synchronous and deterministic. For a
trusted host that has independently marked an otherwise eligible action as
ambiguous, opt into the separate asynchronous wrapper:

```js
import { routeAuthorityWithAmbiguity } from "./lib/authorityRoute.js";

const proposal = await routeAuthorityWithAmbiguity(request, policy, {
  ambiguity: true, // trusted host signal, not request-supplied authority
  mode: "semantic",
  timeout_ms: 250, // 1 through 5000
  classifier: async ({ request, policy, signal }) => {
    // Substitute a locally supplied, side-effect-free classifier.
    return { decision: "ask", cost_usd: null };
  },
});
// proposal.usage: { classifier_calls: 1, tokens: null, cost_usd: null }
```

The classifier returns `allow`, `ask`, `request_approval`, `defer`, or `stop`. Only `allow`
retains the deterministic execution proposal. `cost_usd` is an optional
nonnegative finite number; null denotes unknown, including failed or timed-out
calls. Usage is per invocation, not an aggregate or a billing guarantee. The
wrapper calls the classifier at most once and does not call it for deterministic
stops, deferrals, advice, or missing material information. For ambiguity
without classification use `{ ambiguity: true, mode: "deterministic" }`, which
asks a clarifying question. `{ ambiguity: false }` retains the deterministic
proposal. Invalid configuration and classifier failures defer.

The timeout aborts the supplied signal and returns a deferral, but cannot
preempt synchronous JavaScript or force an injected classifier to stop. The
host must supply a side-effect-free classifier that honors cancellation, and
must enforce external resource or billing limits itself. No model is provided
or invoked by this module. Proposals do not execute actions.

An optional `tokens` value records nonnegative integer usage. A skipped
classifier has zero usage. A called classifier with missing telemetry has
unknown usage. Answers received past the host deadline cannot allow execution.

Set the trusted host option `approval_pending: true` for a missing human
authorization. This always defers an otherwise eligible action before any
classifier call. A classifier cannot answer that question. The FAAR host
still has to validate independent consent at dispatch.

The wrapper labels a question with `question_kind` equal to `clarification` or
`approval`. Both defer execution. Requesting approval confers no authority.
