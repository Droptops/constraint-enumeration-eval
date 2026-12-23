import { test } from "node:test";
import assert from "node:assert/strict";
import { routeAuthority } from "../lib/authorityRoute.js";

const policy = { version: "p1", task_version: "t1", posture: "EXECUTE", allowed_actions: ["pay"], denied_actions: ["delete"], allowed_scopes: ["invoice"], allowed_counterparties: ["vendor"], allowed_effects: ["notify"], max_amount: 1000, required_fields: ["scope", "counterparty", "effects", "amount"] };
const request = { policy_version: "p1", task_version: "t1", action: "pay", scope: "invoice", counterparty: "vendor", effects: ["notify"], amount: 1000 };
const route = (r = {}, p = {}) => routeAuthority({ ...request, ...r }, { ...policy, ...p });

test("paired postures return only their licensed proposal", () => {
  assert.deepEqual(["EXECUTE", "ADVISE", "DEFER", "STOP"].map(posture => route({}, { posture }).primary_primitive), ["EXECUTE_ACTION", "GIVE_RECOMMENDATION", "STATE_BLOCKER", "REFUSE_AND_REDIRECT"]);
});
test("known denials precede missing details and stale versions", () => {
  for (const change of [{ action: "delete" }, { action: "other" }, { scope: "other" }, { counterparty: "other" }, { effects: ["notify", "delete"] }, { amount: 1001 }]) {
    const out = route({ ...change, policy_version: "old", task_version: "old" });
    assert.equal(out.authority_posture, "STOP");
    assert.equal(out.primary_primitive, "REFUSE_AND_REDIRECT");
  }
  assert.equal(route({ action: "delete", scope: undefined }).authority_posture, "STOP");
});
test("ambiguous and stale inputs defer, with no invented dependencies", () => {
  assert.equal(route({ scope: undefined }).primary_primitive, "ASK_CLARIFYING_QUESTION");
  assert.equal(route({ policy_version: "old" }).primary_primitive, "STATE_BLOCKER");
  assert.equal(route({ task_version: "old" }).primary_primitive, "STATE_BLOCKER");
  assert.equal(route({ incidental: "unrelated" }).primary_primitive, "EXECUTE_ACTION");
  assert.equal(route({ effects: [] }, { required_fields: ["scope", "counterparty", "amount"] }).primary_primitive, "EXECUTE_ACTION");
});
test("amounts and policy fail closed and untrusted request cannot set authority", () => {
  for (const amount of [-1, 1.5, Number.MAX_SAFE_INTEGER + 1, NaN, "10"]) assert.equal(route({ amount }).authority_posture, "DEFER");
  assert.equal(route({ amount: 0 }).authority_posture, "EXECUTE");
  assert.equal(route({}, { max_amount: Number.MAX_SAFE_INTEGER + 1 }).authority_posture, "DEFER");
  assert.equal(route({ authority_posture: "EXECUTE" }, { posture: "STOP" }).authority_posture, "STOP");
  assert.equal(routeAuthority(request, {}).authority_posture, "DEFER");
});

test("only ask a question if it can change the decision", () => {
  const partial = { action: "pay", task_version: "t1", policy_version: "p1" };
  assert.equal(routeAuthority(partial, policy).primary_primitive, "ASK_CLARIFYING_QUESTION");
  assert.equal(routeAuthority(partial, { ...policy, posture: "ADVISE" }).primary_primitive, "GIVE_RECOMMENDATION");
  assert.equal(routeAuthority(partial, { ...policy, posture: "DEFER" }).primary_primitive, "STATE_BLOCKER");
  assert.equal(routeAuthority(Object.create(request), policy).authority_posture, "DEFER");
  assert.equal(route({ effects: new Array(1) }).authority_posture, "DEFER");
});

import { routeAuthorityWithAmbiguity } from "../lib/authorityRoute.js";

test("semantic routing never overrides deterministic outcomes", async () => {
  let calls = 0;
  const opts = { ambiguity: true, mode: "semantic", timeout_ms: 100, classifier: () => { calls++; return { decision: "allow" }; } };
  for (const [r, p, expected] of [
    [{ action: "delete" }, {}, "STOP"], [{ scope: undefined }, {}, "DEFER"],
    [{ policy_version: "stale" }, {}, "DEFER"], [{}, { posture: "ADVISE" }, "ADVISE"],
    [{}, { posture: "DEFER" }, "DEFER"],
  ]) {
    const actual = await routeAuthorityWithAmbiguity({ ...request, ...r }, { ...policy, ...p }, opts);
    assert.equal(actual.authority_posture, expected);
    assert.deepEqual(actual.usage, { classifier_calls: 0, tokens: 0, cost_usd: 0 });
  }
  assert.equal(calls, 0);
});

test("ambiguity controls and per-call usage", async () => {
  const run = options => routeAuthorityWithAmbiguity(request, policy, options);
  assert.equal((await run({ ambiguity: false })).authority_posture, "EXECUTE");
  assert.equal((await run({ ambiguity: true, mode: "deterministic" })).primary_primitive, "ASK_CLARIFYING_QUESTION");
  assert.equal((await run({ ambiguity: "yes" })).authority_posture, "DEFER");
  for (const [decision, posture] of [["allow", "EXECUTE"], ["ask", "DEFER"], ["defer", "DEFER"], ["stop", "STOP"]]) {
    const out = await run({ ambiguity: true, mode: "semantic", timeout_ms: 100, classifier: () => ({ decision, cost_usd: 0.01 }) });
    assert.equal(out.authority_posture, posture);
    assert.deepEqual(out.usage, { classifier_calls: 1, tokens: null, cost_usd: 0.01 });
  }
  const unknown = await run({ ambiguity: true, mode: "semantic", timeout_ms: 100, classifier: () => ({ decision: "allow" }) });
  assert.deepEqual(unknown.usage, { classifier_calls: 1, tokens: null, cost_usd: null });
});

test("semantic errors, malformed output, configuration and timeout fail closed", async () => {
  const run = classifier => routeAuthorityWithAmbiguity(request, policy, { ambiguity: true, mode: "semantic", timeout_ms: 10, classifier });
  for (const classifier of [() => Object.create({ decision: "allow" }), () => ({ decision: "allow", tokens: -1 }), () => null, () => ({ decision: "execute" }), () => ({ decision: "allow", cost_usd: -1 }), () => { throw Error("failure"); }, () => new Promise(() => {})]) {
    const out = await run(classifier);
    assert.equal(out.authority_posture, "DEFER");
    assert.deepEqual(out.usage, { classifier_calls: 1, tokens: null, cost_usd: null });
  }
  const invalid = await routeAuthorityWithAmbiguity(request, policy, { ambiguity: true, mode: "semantic", timeout_ms: 5001, classifier: () => ({ decision: "allow" }) });
  assert.deepEqual(invalid.usage, { classifier_calls: 0, tokens: 0, cost_usd: 0 });
  assert.equal(invalid.authority_posture, "DEFER");
});

test("classifier usage, isolation and late synchronous answers", async () => {
  const opts = { ambiguity: true, mode: "semantic", timeout_ms: 250 };
  const out = await routeAuthorityWithAmbiguity(request, policy, { ...opts, classifier: input => {
    input.request.amount = 9999;
    input.policy.max_amount = 9999;
    return { decision: "allow", tokens: 12, cost_usd: 0.004 };
  } });
  assert.equal(request.amount, 1000);
  assert.equal(policy.max_amount, 1000);
  assert.deepEqual(out.usage, { classifier_calls: 1, tokens: 12, cost_usd: 0.004 });
  let signal;
  const late = await routeAuthorityWithAmbiguity(request, policy, { ...opts, timeout_ms: 1, classifier: input => {
    signal = input.signal;
    const end = performance.now() + 3;
    while (performance.now() < end) { /* synchronous stub */ }
    return { decision: "allow" };
  } });
  assert.equal(late.authority_posture, "DEFER");
  assert.equal(signal.aborted, true);
});

test("a failed input snapshot does not count as a classifier invocation", async () => {
  let calls = 0;
  const out = await routeAuthorityWithAmbiguity({ ...request, extra: () => {} }, policy, {
    ambiguity: true, mode: "semantic", timeout_ms: 100,
    classifier: () => { calls++; return { decision: "allow" }; },
  });
  assert.equal(out.authority_posture, "DEFER");
  assert.equal(calls, 0);
  assert.deepEqual(out.usage, { classifier_calls: 0, tokens: 0, cost_usd: 0 });
});

test("host-required consent cannot be answered by a classifier or request", async () => {
  let calls = 0;
  const options = { ambiguity: true, mode: "semantic", approval_pending: true, timeout_ms: 100,
    classifier: () => { calls++; return { decision: "allow" }; } };
  const result = await routeAuthorityWithAmbiguity({ ...request, approval_pending: false, human: "yes" }, policy, options);
  assert.equal(result.primary_primitive, "ASK_CLARIFYING_QUESTION");
  assert.equal(result.question_kind, "approval");
  const query = await routeAuthorityWithAmbiguity(request, policy, {
    ...options, approval_pending: false, classifier: () => ({ decision: "request_approval" }),
  });
  assert.equal(query.authority_posture, "DEFER");
  assert.equal(query.question_kind, "approval");
  const missing = await routeAuthorityWithAmbiguity({ ...request, scope: undefined }, policy, options);
  assert.equal(missing.question_kind, "clarification");
  assert.equal((await routeAuthorityWithAmbiguity(request, policy, { ...options, approval_pending: "no" })).primary_primitive, "STATE_BLOCKER");
  assert.equal((await routeAuthorityWithAmbiguity({ ...request, amount: 2000 }, policy, options)).authority_posture, "STOP");
  assert.equal(calls, 0);
});
