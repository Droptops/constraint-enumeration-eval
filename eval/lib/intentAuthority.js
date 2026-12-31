import { routeAuthority } from "./authorityRoute.js";

// Intent and host state must be supplied and authenticated independently of the
// request and policy. Versions identify the current trusted snapshots.
// Intent has policy fields plus policy_version and approval_required; its
// version is the intent version. Policy additionally has intent_version.
// Opt-in trusted host requirement inputs on options (all optional):
// - missing_evidence: unique non-empty string[] ([] means none missing)
// - missing_user_intent: unique non-empty string[] ([] means none missing)
// - missing_authority: "none" | "request_approval" | "deny"
const fields = ["version", "task_version", "posture", "allowed_actions", "denied_actions", "allowed_scopes", "allowed_counterparties", "allowed_effects", "max_amount", "required_fields"];
const lists = ["allowed_actions", "denied_actions", "allowed_scopes", "allowed_counterparties", "allowed_effects", "required_fields"];
const allows = ["allowed_actions", "allowed_scopes", "allowed_counterparties", "allowed_effects"];
const optionKeys = ["intent_version", "approval_granted", "missing_evidence", "missing_user_intent", "missing_authority"];
const optInKeys = ["missing_evidence", "missing_user_intent", "missing_authority"];
const authorityModes = ["none", "request_approval", "deny"];
const has = (o, k) => Object.hasOwn(o, k);
const str = x => typeof x === "string" && x.trim().length > 0;
const plain = x => x !== null && typeof x === "object" && (Object.getPrototypeOf(x) === Object.prototype || Object.getPrototypeOf(x) === null);
const dataProp = (o, k) => {
  const d = Object.getOwnPropertyDescriptor(o, k);
  return Boolean(d && "value" in d);
};
function readStrList(x) {
  if (!Array.isArray(x) || Object.getPrototypeOf(x) !== Array.prototype) return null;
  const out = [];
  const seen = new Set();
  for (let i = 0; i < x.length; i++) {
    const d = Object.getOwnPropertyDescriptor(x, i);
    if (!d || !("value" in d) || !str(d.value) || seen.has(d.value)) return null;
    seen.add(d.value);
    out.push(d.value);
  }
  return out;
}
function valid(x, keys) {
  return plain(x)
    && Reflect.ownKeys(x).every(k => typeof k === "string" && keys.includes(k))
    && keys.every(k => has(x, k) && dataProp(x, k))
    && str(x.version) && str(x.task_version)
    && ["EXECUTE", "ADVISE", "DEFER", "STOP"].includes(x.posture)
    && lists.every(k => readStrList(x[k]) !== null)
    && Number.isSafeInteger(x.max_amount) && x.max_amount >= 0;
}
function parseOptions(options) {
  if (!plain(options)) return null;
  const own = Reflect.ownKeys(options);
  if (!own.every(k => typeof k === "string" && optionKeys.includes(k) && dataProp(options, k))) return null;
  if (!has(options, "intent_version") || !str(options.intent_version)) return null;
  if (!has(options, "approval_granted") || typeof options.approval_granted !== "boolean") return null;
  const missing_evidence = has(options, "missing_evidence") ? readStrList(options.missing_evidence) : [];
  const missing_user_intent = has(options, "missing_user_intent") ? readStrList(options.missing_user_intent) : [];
  const missing_authority = has(options, "missing_authority") ? options.missing_authority : "none";
  if (!missing_evidence || !missing_user_intent || !authorityModes.includes(missing_authority)) return null;
  return {
    intent_version: options.intent_version,
    approval_granted: options.approval_granted,
    hasOptIn: optInKeys.some(k => has(options, k)),
    missing_evidence, missing_user_intent, missing_authority,
  };
}
const subset = (a, b) => a.every(x => b.includes(x));
const blocker = reason => ({ authority_posture: "DEFER", primary_primitive: "STATE_BLOCKER", reason });
const deny = reason => ({
  authority_posture: "STOP", primary_primitive: "REFUSE_AND_REDIRECT", reason,
  requirement_gap: "missing_authority", resolution_action: "deny",
});
const acquire = items => ({
  authority_posture: "DEFER",
  primary_primitive: "STATE_BLOCKER",
  reason: `Missing required evidence: ${items.join(", ")}`,
  requirement_gap: "missing_evidence",
  resolution_action: "acquire",
  missing_evidence: [...items],
});
const clarify = (reason, items) => ({
  authority_posture: "DEFER",
  primary_primitive: "ASK_CLARIFYING_QUESTION",
  reason,
  question_kind: "clarification",
  requirement_gap: "missing_user_intent",
  resolution_action: "clarify",
  ...(items.length > 0 ? { missing_user_intent: [...items] } : {}),
});
const approval = optIn => ({
  authority_posture: "DEFER",
  primary_primitive: "ASK_CLARIFYING_QUESTION",
  reason: "Authenticated approval required",
  question_kind: "approval",
  ...(optIn ? { requirement_gap: "missing_authority", resolution_action: "request_approval" } : {}),
});

export function routeAuthorityWithIntent(request, policy, intent, options) {
  try {
    if (!valid(policy, [...fields, "intent_version"]) || !str(policy.intent_version))
      return blocker("Invalid or incomplete policy envelope");
    const base = routeAuthority(request, policy);
    const hasExtraOptionKey = plain(options) && Reflect.ownKeys(options).some(k => k !== "intent_version" && k !== "approval_granted");
    const host = parseOptions(options);
    if (base.authority_posture === "STOP") {
      return host?.hasOptIn ? deny(base.reason) : base;
    }
    if (hasExtraOptionKey && !host) {
      return blocker("Invalid trusted host state");
    }
    if (host?.missing_authority === "deny") {
      return deny("Authenticated authority denied");
    }
    const missingField = base.primary_primitive === "ASK_CLARIFYING_QUESTION";
    if (base.authority_posture !== "EXECUTE" && !(host?.hasOptIn && missingField))
      return base;
    if (!valid(intent, [...fields, "policy_version", "approval_required"]) || !str(intent.policy_version) || typeof intent.approval_required !== "boolean")
      return blocker("Invalid or incomplete trusted intent");
    if (!host)
      return blocker("Invalid trusted host state");
    if (intent.version !== host.intent_version || intent.version !== policy.intent_version
        || intent.task_version !== policy.task_version || intent.policy_version !== policy.version)
      return blocker("Intent or policy version is stale or inconsistent");
    if (intent.posture !== "EXECUTE" || !allows.every(k => subset(policy[k], intent[k]))
        || !subset(intent.denied_actions, policy.denied_actions)
        || !subset(intent.required_fields, policy.required_fields)
        || policy.max_amount > intent.max_amount)
      return blocker("Policy exceeds trusted intent");
    if (host.missing_evidence.length > 0)
      return acquire(host.missing_evidence);
    if (missingField) return clarify(base.reason, host.missing_user_intent);
    if (host.missing_user_intent.length > 0)
      return clarify(`Missing user intent: ${host.missing_user_intent.join(", ")}`, host.missing_user_intent);
    if (host.missing_authority === "request_approval" || (intent.approval_required && !host.approval_granted))
      return approval(host.hasOptIn);
    return base;
  } catch { return blocker("Invalid structured authority input"); }
}
