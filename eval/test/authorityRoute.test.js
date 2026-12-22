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
