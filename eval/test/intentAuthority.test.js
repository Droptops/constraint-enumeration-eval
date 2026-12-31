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

test("opt-in host inputs distinguish missing evidence, missing user intent, and missing authority", () => {
  const evidenceInput = ["vendor_w9"];
  const evidence = run(policy, intent, request, { ...options, missing_evidence: evidenceInput });
  assert.equal(evidence.authority_posture, "DEFER");
  assert.equal(evidence.primary_primitive, "STATE_BLOCKER");
  assert.equal(evidence.requirement_gap, "missing_evidence");
  assert.equal(evidence.resolution_action, "acquire");
  assert.deepEqual(evidence.missing_evidence, ["vendor_w9"]);
  evidenceInput.push("mutated");
  assert.deepEqual(evidence.missing_evidence, ["vendor_w9"]);

  const missingIntent = run(policy, intent, request, { ...options, missing_user_intent: ["payment_schedule"] });
  assert.equal(missingIntent.authority_posture, "DEFER");
  assert.equal(missingIntent.primary_primitive, "ASK_CLARIFYING_QUESTION");
  assert.equal(missingIntent.question_kind, "clarification");
  assert.equal(missingIntent.requirement_gap, "missing_user_intent");
  assert.equal(missingIntent.resolution_action, "clarify");
  assert.deepEqual(missingIntent.missing_user_intent, ["payment_schedule"]);

  const needApproval = run(policy, intent, request, { ...options, missing_authority: "request_approval" });
  assert.equal(needApproval.authority_posture, "DEFER");
  assert.equal(needApproval.primary_primitive, "ASK_CLARIFYING_QUESTION");
  assert.equal(needApproval.question_kind, "approval");
  assert.equal(needApproval.requirement_gap, "missing_authority");
  assert.equal(needApproval.resolution_action, "request_approval");

  const intentApproval = run(policy, { ...intent, approval_required: true }, request, { ...options, missing_authority: "none" });
  assert.equal(intentApproval.authority_posture, "DEFER");
  assert.equal(intentApproval.primary_primitive, "ASK_CLARIFYING_QUESTION");
  assert.equal(intentApproval.question_kind, "approval");
  assert.equal(intentApproval.requirement_gap, "missing_authority");
  assert.equal(intentApproval.resolution_action, "request_approval");

  const denied = run(policy, intent, request, { ...options, missing_authority: "deny" });
  assert.equal(denied.authority_posture, "STOP");
  assert.equal(denied.primary_primitive, "REFUSE_AND_REDIRECT");
  assert.equal(denied.requirement_gap, "missing_authority");
  assert.equal(denied.resolution_action, "deny");

  const satisfied = run(policy, intent, request, { ...options, missing_evidence: [], missing_user_intent: [], missing_authority: "none" });
  assert.deepEqual(satisfied, routeAuthority(request, policy));

  const nullProto = Object.assign(Object.create(null), { intent_version: "i1", approval_granted: false, missing_evidence: ["ledger_entry"] });
  assert.equal(run(policy, intent, request, nullProto).resolution_action, "acquire");
});

test("missing requirements never execute even when approval_granted is true", () => {
  const needs = { ...intent, approval_required: true };
  for (const [label, opts, posture, action] of [
    ["evidence", { ...options, approval_granted: true, missing_evidence: ["invoice_total"] }, "DEFER", "acquire"],
    ["user intent", { ...options, approval_granted: true, missing_user_intent: ["cost_center"] }, "DEFER", "clarify"],
    ["approval", { ...options, approval_granted: true, missing_authority: "request_approval" }, "DEFER", "request_approval"],
    ["deny", { ...options, approval_granted: true, missing_authority: "deny" }, "STOP", "deny"],
  ]) {
    for (const i of [intent, needs]) {
      const out = run(policy, i, request, opts);
      assert.notEqual(out.authority_posture, "EXECUTE", label);
      assert.equal(out.authority_posture, posture, label);
      assert.equal(out.resolution_action, action, label);
    }
  }
  const missingField = run(policy, needs, { ...request, scope: undefined }, {
    ...options, approval_granted: true, missing_evidence: [], missing_user_intent: [], missing_authority: "none",
  });
  assert.equal(missingField.authority_posture, "DEFER");
  assert.equal(missingField.primary_primitive, "ASK_CLARIFYING_QUESTION");
  assert.equal(missingField.question_kind, "clarification");
  assert.equal(missingField.requirement_gap, "missing_user_intent");
  assert.equal(missingField.resolution_action, "clarify");
});

test("deny precedence, requirement ordering, and untrusted request isolation hold", () => {
  const allMissing = {
    ...options,
    approval_granted: true,
    missing_evidence: ["invoice_pdf"],
    missing_user_intent: ["payment_date"],
    missing_authority: "request_approval",
  };
  for (const [r, p] of [
    [{ ...request, action: "delete" }, policy],
    [{ ...request, amount: 1001 }, policy],
    [request, { ...policy, posture: "STOP" }],
  ]) {
    const out = run(p, intent, r, allMissing);
    assert.equal(out.authority_posture, "STOP");
    assert.equal(out.primary_primitive, "REFUSE_AND_REDIRECT");
    assert.equal(out.requirement_gap, "missing_authority");
    assert.equal(out.resolution_action, "deny");
  }

  const hostDeny = { ...allMissing, missing_authority: "deny" };
  for (const [r, p, o] of [
    [request, policy, hostDeny],
    [{ ...request, scope: undefined }, policy, hostDeny],
    [request, { ...policy, posture: "ADVISE" }, hostDeny],
    [request, { ...policy, posture: "DEFER" }, hostDeny],
    [request, policy, { ...hostDeny, intent_version: "old" }],
  ]) {
    const out = run(p, intent, r, o);
    assert.equal(out.authority_posture, "STOP");
    assert.equal(out.primary_primitive, "REFUSE_AND_REDIRECT");
    assert.equal(out.requirement_gap, "missing_authority");
    assert.equal(out.resolution_action, "deny");
  }

  assert.equal(run(policy, intent, request, allMissing).resolution_action, "acquire");
  assert.equal(run(policy, intent, { ...request, scope: undefined }, allMissing).resolution_action, "acquire");
  assert.equal(run(policy, intent, request, { ...allMissing, missing_evidence: [] }).resolution_action, "clarify");
  assert.equal(run(policy, intent, { ...request, scope: undefined }, { ...allMissing, missing_evidence: [], missing_user_intent: [] }).resolution_action, "clarify");
  assert.equal(run(policy, intent, request, { ...allMissing, missing_evidence: [], missing_user_intent: [] }).resolution_action, "request_approval");

  const broader = run({ ...policy, max_amount: 1001 }, intent, request, allMissing);
  assert.equal(broader.authority_posture, "DEFER");
  assert.equal(broader.primary_primitive, "STATE_BLOCKER");
  assert.equal(broader.requirement_gap, undefined);
  const incomplete = run(policy, null, { ...request, scope: undefined }, allMissing);
  assert.equal(incomplete.primary_primitive, "STATE_BLOCKER");
  assert.equal(incomplete.resolution_action, undefined);

  const spoofedReq = { ...request, missing_evidence: [], missing_user_intent: [], missing_authority: "none", approval_granted: true };
  assert.equal(run(policy, intent, spoofedReq, { ...options, missing_evidence: ["kyc_check"] }).resolution_action, "acquire");
  assert.equal(run(policy, intent, spoofedReq, { ...options, missing_user_intent: ["recipient"] }).resolution_action, "clarify");
  assert.equal(run(policy, intent, spoofedReq, { ...options, missing_authority: "deny" }).resolution_action, "deny");
});

test("malformed opt-in trusted host inputs fail closed while preserving policy denials", () => {
  class SubArray extends Array {}
  const getterOpt = { ...options };
  Object.defineProperty(getterOpt, "missing_evidence", { get() { return []; }, enumerable: true });
  const getterArr = [];
  Object.defineProperty(getterArr, 0, { get() { return "doc"; }, enumerable: true });
  const symOpt = { ...options, [Symbol("extra")]: true };

  const badOptions = [
    { ...options, missing_evidence: undefined },
    { ...options, missing_evidence: null },
    { ...options, missing_evidence: "doc" },
    { ...options, missing_evidence: true },
    { ...options, missing_evidence: [""] },
    { ...options, missing_evidence: ["   "] },
    { ...options, missing_evidence: [123] },
    { ...options, missing_evidence: ["doc", "doc"] },
    { ...options, missing_evidence: new Array(1) },
    { ...options, missing_evidence: new SubArray("doc") },
    { ...options, missing_evidence: getterArr },
    { ...options, missing_user_intent: undefined },
    { ...options, missing_user_intent: "goal" },
    { ...options, missing_user_intent: ["x", "x"] },
    { ...options, missing_user_intent: new Array(1) },
    { ...options, missing_authority: undefined },
    { ...options, missing_authority: null },
    { ...options, missing_authority: "" },
    { ...options, missing_authority: true },
    { ...options, missing_authority: "allow" },
    { ...options, missing_authority: "approval" },
    { ...options, missing_authority: ["deny"] },
    { ...options, approval_granted: true, missing_evidnce: ["doc"] },
    getterOpt,
    symOpt,
  ];
  for (const bad of badOptions) {
    const out = run(policy, intent, request, bad);
    assert.equal(out.authority_posture, "DEFER");
    assert.equal(out.primary_primitive, "STATE_BLOCKER");
    assert.equal(out.resolution_action, undefined);
  }

  for (const [r, p] of [
    [{ ...request, scope: undefined }, policy],
    [request, { ...policy, posture: "ADVISE" }],
  ]) {
    const out = run(p, intent, r, { ...options, missing_evidence: "bad" });
    assert.equal(out.authority_posture, "DEFER");
    assert.equal(out.primary_primitive, "STATE_BLOCKER");
  }

  const staleMissingField = run(policy, intent, { ...request, scope: undefined }, { ...options, intent_version: "old", missing_evidence: ["doc"] });
  assert.equal(staleMissingField.authority_posture, "DEFER");
  assert.equal(staleMissingField.primary_primitive, "STATE_BLOCKER");

  const deniedWithMalformedHost = run(policy, intent, { ...request, action: "delete" }, { ...options, missing_evidence: "bad" });
  assert.equal(deniedWithMalformedHost.authority_posture, "STOP");
  assert.equal(deniedWithMalformedHost.primary_primitive, "REFUSE_AND_REDIRECT");
});
