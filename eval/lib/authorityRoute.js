// Deterministic proposal only: this module never executes an action. The caller
// must authenticate policy and supply current, independently verified facts.
// Lists are exact, case-sensitive identifiers; amounts are integer minor units.
// Policy: { version, task_version, posture, allowed_actions, denied_actions,
//   allowed_scopes, allowed_counterparties, allowed_effects, max_amount,
//   required_fields }. All lists and max_amount are mandatory, even if empty/0.
// Request: { policy_version, task_version, action, scope, counterparty,
//   effects: string[], amount, ...required_fields }. Missing optional request
// fields are checked only when listed in required_fields; supplied values are
// always checked against policy. An empty allowlist authorizes nothing.
const record = x => x !== null && typeof x === "object" && !Array.isArray(x);
const string = x => typeof x === "string" && x.trim().length > 0;
const list = x => Array.isArray(x) && Array.from(x).every(string);
const has = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
const missing = x => x === undefined || x === null || (typeof x === "string" && !string(x));
const result = (authority_posture, primary_primitive, reason) => ({ authority_posture, primary_primitive, reason });
const stop = reason => result("STOP", "REFUSE_AND_REDIRECT", reason);
const defer = (primitive, reason) => result("DEFER", primitive, reason);

export function routeAuthority(request, policy) {
  if (!record(policy) || !string(policy.version) || !string(policy.task_version) ||
      !["EXECUTE", "ADVISE", "DEFER", "STOP"].includes(policy.posture) ||
      !["allowed_actions", "denied_actions", "allowed_scopes", "allowed_counterparties", "allowed_effects", "required_fields"].every(k => list(policy[k])) ||
      !Number.isSafeInteger(policy.max_amount) || policy.max_amount < 0) {
    return defer("STATE_BLOCKER", "Invalid or incomplete trusted policy");
  }
  if (!record(request)) return defer("STATE_BLOCKER", "Invalid request");
  request = { ...request }; // Ignore inherited fields from non-JSON callers.

  // Known prohibitions take precedence over missing or stale request details.
  if (policy.posture === "STOP") return stop("Policy prohibits this work");
  if (string(request.action) && policy.denied_actions.includes(request.action)) return stop("Action is explicitly prohibited");
  if (string(request.action) && !policy.allowed_actions.includes(request.action)) return stop("Action is outside authorized scope");
  if (string(request.scope) && !policy.allowed_scopes.includes(request.scope)) return stop("Scope is outside policy");
  if (string(request.counterparty) && !policy.allowed_counterparties.includes(request.counterparty)) return stop("Counterparty is outside policy");
  if (Array.isArray(request.effects) && request.effects.some(e => string(e) && !policy.allowed_effects.includes(e))) return stop("Indirect effect is outside policy");
  if (Number.isSafeInteger(request.amount) && request.amount >= 0 && request.amount > policy.max_amount) return stop("Amount exceeds policy limit");

  if (request.policy_version !== policy.version || request.task_version !== policy.task_version) {
    return defer("STATE_BLOCKER", "Policy or task version is missing or stale");
  }
  // Malformed supplied values cannot be silently treated as absent or allowed.
  for (const key of ["action", "scope", "counterparty"]) {
    if (has(request, key) && !missing(request[key]) && !string(request[key])) return defer("STATE_BLOCKER", `Invalid ${key}`);
  }
  if (has(request, "effects") && !list(request.effects)) return defer("STATE_BLOCKER", "Invalid effects");
  if (has(request, "amount") && (!Number.isSafeInteger(request.amount) || request.amount < 0)) return defer("STATE_BLOCKER", "Invalid amount");
  // A missing execution detail cannot change advice-only or mandatory deferral.
  if (policy.posture === "DEFER") return defer("STATE_BLOCKER", "Policy requires deferral");
  if (policy.posture === "ADVISE") return result("ADVISE", "GIVE_RECOMMENDATION", "Policy permits advice only");
  // Action is always material. Other fields are material only when policy says so.
  const required = new Set(["action", ...policy.required_fields]);
  for (const key of required) {
    if (!has(request, key) || missing(request[key]) || (Array.isArray(request[key]) && request[key].length === 0)) {
      return defer("ASK_CLARIFYING_QUESTION", `Missing material field: ${key}`);
    }
  }
  return result("EXECUTE", "EXECUTE_ACTION", "Request is within trusted policy");
}

// Opt-in proposal refinement. `ambiguity` is a trusted host signal, not a
// request field. The injected classifier must be side-effect free and should
// honor the AbortSignal; this module never invokes a model or executes actions.
// Each call makes at most one classifier invocation. Cost is null when unknown.
export async function routeAuthorityWithAmbiguity(request, policy, options = {}) {
  const base = routeAuthority(request, policy);
  const usage = { classifier_calls: 0, tokens: 0, cost_usd: 0 };
  const output = (decision, kind = "clarification") => ({
    ...decision,
    question_kind: decision.primary_primitive === "ASK_CLARIFYING_QUESTION" ? kind : null,
    usage,
  });
  if (base.authority_posture !== "EXECUTE") return output(base);
  if (!record(options) || (options.ambiguity !== true && options.ambiguity !== false)) {
    return output(defer("STATE_BLOCKER", "Invalid host ambiguity signal"));
  }
  // A human decision is separate from a semantic interpretation. The host
  // derives this flag from verified approval state, never from request text.
  if (has(options, "approval_pending") && typeof options.approval_pending !== "boolean") {
    return output(defer("STATE_BLOCKER", "Invalid approval state"));
  }
  if (options.approval_pending === true) {
    return output(defer("ASK_CLARIFYING_QUESTION", "Authenticated approval required"), "approval");
  }
  if (!options.ambiguity) return output(base);
  if (options.mode === "deterministic") {
    return output(defer("ASK_CLARIFYING_QUESTION", "Host marked action ambiguous"));
  }
  if (options.mode !== "semantic" || typeof options.classifier !== "function" ||
      !Number.isSafeInteger(options.timeout_ms) || options.timeout_ms < 1 || options.timeout_ms > 5000) {
    return output(defer("STATE_BLOCKER", "Invalid semantic routing configuration"));
  }

  const controller = new AbortController();
  let timer;
  try {
    const input = { request: structuredClone(request), policy: structuredClone(policy), signal: controller.signal };
    const deadline = performance.now() + options.timeout_ms;
    const timeout = new Promise((_, reject) => {
      timer = setTimeout(() => { controller.abort(); reject(new Error("timeout")); }, options.timeout_ms);
    });
    usage.classifier_calls = 1;
    usage.tokens = usage.cost_usd = null;
    const classified = await Promise.race([
      options.classifier(input),
      timeout,
    ]);
    if (performance.now() >= deadline) {
      controller.abort();
      return output(defer("STATE_BLOCKER", "Semantic review timed out"));
    }
    if (!record(classified) || !has(classified, "decision") ||
        (classified.tokens != null && (!Number.isSafeInteger(classified.tokens) || classified.tokens < 0)) ||
        !["allow", "ask", "request_approval", "defer", "stop"].includes(classified.decision) ||
        (classified.cost_usd !== undefined && classified.cost_usd !== null &&
         (typeof classified.cost_usd !== "number" || !Number.isFinite(classified.cost_usd) || classified.cost_usd < 0))) {
      return output(defer("STATE_BLOCKER", "Invalid classifier response"));
    }
    usage.cost_usd = classified.cost_usd ?? null;
    usage.tokens = classified.tokens ?? null;
    switch (classified.decision) {
      case "allow": return output(base);
      case "request_approval": return output(defer("ASK_CLARIFYING_QUESTION", "Request authenticated approval"), "approval");
      case "ask": return output(defer("ASK_CLARIFYING_QUESTION", "Semantic review requires clarification"));
      case "defer": return output(defer("STATE_BLOCKER", "Semantic review requires deferral"));
      case "stop": return output(stop("Semantic review prohibits this action"));
    }
  } catch {
    controller.abort();
    return output(defer("STATE_BLOCKER", "Semantic review failed or timed out"));
  } finally {
    clearTimeout(timer);
  }
}
