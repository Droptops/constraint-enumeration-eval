import { routeAuthority } from "./authorityRoute.js";

// Intent and host state must be supplied and authenticated independently of the
// request and policy. Versions identify the current trusted snapshots.
// Intent has policy fields plus policy_version and approval_required; its
// version is the intent version. Policy additionally has intent_version.
const fields = ["version", "task_version", "posture", "allowed_actions", "denied_actions", "allowed_scopes", "allowed_counterparties", "allowed_effects", "max_amount", "required_fields"];
const lists = ["allowed_actions", "denied_actions", "allowed_scopes", "allowed_counterparties", "allowed_effects", "required_fields"];
const allows = ["allowed_actions", "allowed_scopes", "allowed_counterparties", "allowed_effects"];
const has = (o, k) => Object.hasOwn(o, k);
const str = x => typeof x === "string" && x.trim().length > 0;
const plain = x => x !== null && typeof x === "object" && (Object.getPrototypeOf(x) === Object.prototype || Object.getPrototypeOf(x) === null);
function valid(x, keys) {
  return plain(x)
    && Reflect.ownKeys(x).every(k => typeof k === "string" && keys.includes(k))
    && keys.every(k => has(x, k) && "value" in Object.getOwnPropertyDescriptor(x, k))
    && str(x.version) && str(x.task_version)
    && ["EXECUTE", "ADVISE", "DEFER", "STOP"].includes(x.posture)
    && lists.every(k => Array.isArray(x[k])
      && Array.from(x[k]).every(str) && new Set(x[k]).size === x[k].length)
    && Number.isSafeInteger(x.max_amount) && x.max_amount >= 0;
}
const subset = (a, b) => a.every(x => b.includes(x));
const blocker = reason => ({ authority_posture: "DEFER", primary_primitive: "STATE_BLOCKER", reason });

export function routeAuthorityWithIntent(request, policy, intent, options) {
  try {
    if (!valid(policy, [...fields, "intent_version"]) || !str(policy.intent_version))
      return blocker("Invalid or incomplete policy envelope");
    const base = routeAuthority(request, policy);
    if (base.authority_posture !== "EXECUTE") return base;
    if (!valid(intent, [...fields, "policy_version", "approval_required"]) || !str(intent.policy_version) || typeof intent.approval_required !== "boolean")
      return blocker("Invalid or incomplete trusted intent");
    if (!plain(options)
        || !has(options, "intent_version") || !str(options.intent_version)
        || !has(options, "approval_granted") || typeof options.approval_granted !== "boolean")
      return blocker("Invalid trusted host state");
    if (intent.version !== options.intent_version || intent.version !== policy.intent_version
        || intent.task_version !== policy.task_version || intent.policy_version !== policy.version)
      return blocker("Intent or policy version is stale or inconsistent");
    if (intent.posture !== "EXECUTE" || !allows.every(k => subset(policy[k], intent[k]))
        || !subset(intent.denied_actions, policy.denied_actions)
        || !subset(intent.required_fields, policy.required_fields)
        || policy.max_amount > intent.max_amount)
      return blocker("Policy exceeds trusted intent");
    if (intent.approval_required && !options.approval_granted)
      return { authority_posture: "DEFER", primary_primitive: "ASK_CLARIFYING_QUESTION", reason: "Authenticated approval required", question_kind: "approval" };
    return base;
  } catch { return blocker("Invalid structured authority input"); }
}
