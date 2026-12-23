import { test } from "node:test";
import assert from "node:assert/strict";
import { routeAuthority } from "../lib/authorityRoute.js";
import { routeAuthorityWithIntent } from "../lib/intentAuthority.js";
const policy = { version: "p1", intent_version: "i1", task_version: "t1", posture: "EXECUTE", allowed_actions: ["pay"], denied_actions: ["delete"], allowed_scopes: ["invoice"], allowed_counterparties: ["vendor"], allowed_effects: ["notify"], max_amount: 1000, required_fields: ["scope", "counterparty", "effects", "amount"] };
const intent = { ...policy, version: "i1", policy_version: "p1", approval_required: false };
delete intent.intent_version;
const request = { policy_version: "p1", task_version: "t1", action: "pay", scope: "invoice", counterparty: "vendor", effects: ["notify"], amount: 500 };
const options = { intent_version: "i1", approval_granted: false };
const run = (p = policy, i = intent, r = request, o = options) => routeAuthorityWithIntent(r, p, i, o);
test("matching and narrower policies retain execution", () => {
  assert.deepEqual(run(), routeAuthority(request, policy));
  assert.equal(run({ ...policy, max_amount: 500, denied_actions: ["delete", "refund"], required_fields: [...policy.required_fields, "memo"] }, intent, { ...request, memo: "ok" }).authority_posture, "EXECUTE");
});

test("broader policy is blocked even when current action is allowed", () => {
  for (const p of [{ allowed_actions: ["pay", "refund"] },
    { allowed_scopes: ["invoice", "all"] },
    { allowed_counterparties: ["vendor", "other"] },
    { allowed_effects: ["notify", "publish"] },
    { max_amount: 1001 },
    { denied_actions: [] },
    { required_fields: ["amount"] }])
    assert.equal(run({ ...policy, ...p }).authority_posture, "DEFER");
  for (const posture of ["ADVISE", "DEFER", "STOP"])
    assert.equal(run(policy, { ...intent, posture }).authority_posture, "DEFER");
});

test("missing, stale, inherited, spoofed and damaged envelopes fail closed", () => {
  for (const i of [null, {},
    { ...intent, version: "old" },
    { ...intent, task_version: "old" },
    { ...intent, policy_version: "old" },
    { ...intent, allowed_actions: ["pay", null] }, Object.create(intent), { ...intent, approval_required: "false" }])
    assert.equal(run(policy, i).authority_posture, "DEFER");
  for (const p of [{ ...policy, intent_version: "old" },
    { ...policy, max_amount: NaN },
    { ...policy, allowed_actions: new Array(1) }, Object.create(policy), { ...policy, unknown_power: true }])
    assert.equal(run(p).authority_posture, "DEFER");
  for (const o of [null, {},
    { intent_version: "old", approval_granted: false },
    { intent_version: "i1", approval_granted: "yes" }, Object.create(options)])
    assert.equal(run(policy, intent, { ...request, intent_version: "i1", approval_granted: true }, o).authority_posture, "DEFER");
});

test("legacy denials, deferrals, advice and required fields remain intact", () => {
  for (const [r, p] of [[{ ...request, action: "delete" }, policy], [{ ...request, amount: 1001 }, policy], [{ ...request, scope: undefined }, policy], [request, { ...policy, posture: "ADVISE" }], [request, { ...policy, posture: "DEFER" }], [request, { ...policy, posture: "STOP" }]])
    assert.deepEqual(run(p, null, r), routeAuthority(r, p));
});

test("approval is an independent host fact", () => {
  const needs = { ...intent, approval_required: true };
  assert.equal(run(policy, needs, { ...request, approval_granted: true }).question_kind, "approval");
  assert.equal(run(policy, needs, request, { ...options, approval_granted: true }).authority_posture, "EXECUTE");
  assert.equal(run(policy, needs, { ...request, action: "delete" }).authority_posture, "STOP");
});
