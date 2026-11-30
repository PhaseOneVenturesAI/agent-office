const b9Messages = new Map(Object.entries({
  B9_FAILED: 'AgentHarness could not complete New project.',
  B9_TIMEOUT: 'AgentHarness did not finish in time.',
  B9_EXEC_FAILED: 'AgentHarness could not start.',
  B9_PROJECT_FAILED: 'AgentHarness could not register the disposable T3 project.',
  B9_THREAD_FAILED: 'AgentHarness could not start the verified Studio thread.',
  B9_REGISTRY_FAILED: 'AgentHarness could not update the staging registry.',
  B9_INVALID_OUTPUT: 'AgentHarness returned invalid project or thread metadata.',
}));

export function b9FailureCode(result) {
  if (result.error?.code === 'ETIMEDOUT') return 'B9_TIMEOUT';
  if (result.error) return 'B9_EXEC_FAILED';
  if (result.status === 0) return 'B9_INVALID_OUTPUT';
  // Use the attempted step only to select a fixed message. B9's error text and
  // stderr can contain subprocess arguments, protected paths or credentials.
  let step;
  try { step = JSON.parse(result.stdout)?.attempted; } catch { /* No structured step. */ }
  if (typeof step === 'string') {
    if (step.startsWith('Add T3 project ')) return 'B9_PROJECT_FAILED';
    if (step.startsWith('Start T3 thread ')) return 'B9_THREAD_FAILED';
    if (step === 'Register project') return 'B9_REGISTRY_FAILED';
  }
  return 'B9_FAILED';
}

export function b9FailureLine(code) {
  const safe = b9Messages.has(code) ? code : 'B9_FAILED';
  return `${safe} ${b9Messages.get(safe)}`;
}

// Other diagnostic text can come from Playwright, local processes or an assertion.
// Scrub it before shortening it or putting it on the console or in the report.
export function safeDiagnostic(value) {
  return String(value ?? '')
    .replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, '')
    .replace(/\b(?:proxy-)?authorization[ \t]*:[^\r\n]*/gi, 'Authorization: [redacted]')
    .replace(/\b(?:bearer|basic)\s+(?:"[^"\r\n]*"|'[^'\r\n]*'|[^\s,"';<>]+)/gi, '[redacted authorization]')
    .replace(/(?:[^\s"'`<>()\[\]{}]*[\\/])?\.(?:agent-office|claude[\w.-]*)(?=$|[\s\\/"'`<>()\[\]{},;:])[^\s"'`<>()\[\]{},;]*/gi, '[redacted path]')
    .replace(/([\w.-]*(?:authorization|token|secret|password|credential|attestation|key)[\w.-]*["']?\s*[:=]\s*)(?:"[^"\r\n]*"|'[^'\r\n]*'|\[redacted(?: authorization)?\]|[^\s,;<>}\]]+)/gi, '$1[redacted]')
    .replace(/\b(?:sk[-_]|github_pat_|gh[pousr]_|xox[a-z]-|AKIA|AIza|eyJ)[\w.+/=-]+/g, '[redacted key]')
    .replace(/[A-Za-z0-9_+/-]{24,}(?:[.=][A-Za-z0-9_+/-]{8,})*/g, '[redacted value]')
    .replace(/\s+/g, ' ').trim().slice(0, 320);
}
