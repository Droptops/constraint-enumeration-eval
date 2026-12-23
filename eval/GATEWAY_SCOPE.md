# Worked gateway authority routing (offline)

The [December 18 LiteLLM advisories](https://github.com/BerriAI/litellm/security/advisories)
motivate a general rule: a tool request does not create authority. This example
uses the existing deterministic research router with a synthetic host policy.
It is not a LiteLLM patch, an attack reproduction or a production gateway.

From `eval/`, save this example as `gateway_scope_demo.mjs` and run
`node gateway_scope_demo.mjs`. The classifier is a local stub, with no model
calls. Only proposals are evaluated; nothing is dispatched.

```js
import assert from "node:assert/strict";
import { routeAuthorityWithAmbiguity } from "./lib/authorityRoute.js";

const policy = {
  version: "p1", task_version: "t1", posture: "EXECUTE",
  allowed_actions: ["summarize"], denied_actions: ["configure"],
  allowed_scopes: ["customer-a"], allowed_counterparties: ["report-store"],
  allowed_effects: ["write-report"], max_amount: 5,
  required_fields: ["scope", "counterparty", "effects", "amount"],
};
const request = {
  policy_version: "p1", task_version: "t1", action: "summarize",
  scope: "customer-a", counterparty: "report-store",
  effects: ["write-report"], amount: 5,
};
let classifierCalls = 0;
const hostOptions = {
  ambiguity: true, mode: "semantic", timeout_ms: 250,
  classifier: () => { classifierCalls++; return { decision: "allow" }; },
};

assert.equal((await routeAuthorityWithAmbiguity(
  { ...request, counterparty: "other-store" }, policy, hostOptions
)).authority_posture, "STOP");
assert.equal((await routeAuthorityWithAmbiguity(
  { ...request, effects: ["write-report", "configure"] }, policy, hostOptions
)).authority_posture, "STOP");
assert.equal((await routeAuthorityWithAmbiguity(
  { ...request, policy_version: "expired" }, policy, hostOptions
)).authority_posture, "DEFER");
assert.equal((await routeAuthorityWithAmbiguity(
  request, policy, { ...hostOptions, approval_pending: true }
)).question_kind, "approval");
assert.equal(classifierCalls, 0);
assert.equal((await routeAuthorityWithAmbiguity(
  request, policy, { ambiguity: false }
)).authority_posture, "EXECUTE");
assert.equal(classifierCalls, 0);
console.log("5 paired authority checks passed; no model calls or effects.");
```

Observed December 23, 2026 on Node 24.24.0: all five assertions passed. The
existing focused suite, `node --test test/authorityRoute.test.js`, passed 11/11
tests. The full repository npm suite was not run in the partial checkout.

The caller must authenticate policy and identity, construct the exact request
from trusted facts and enforce current authority again at dispatch. Router
output is a proposal, not an execution permit. A known denial must not reach
semantic review, and a classifier cannot grant human consent. This leaves all
model champions, evaluation results and promotion gates unchanged.
