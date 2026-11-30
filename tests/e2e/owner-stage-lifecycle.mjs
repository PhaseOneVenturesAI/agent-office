export function onceAsync(run) {
  let result;
  return () => result ??= Promise.resolve().then(run);
}

export async function failedDisposals(steps) {
  const results = await Promise.allSettled(steps.map(([, dispose]) => Promise.resolve().then(dispose)));
  return steps.filter((_, index) => results[index].status === 'rejected').map(([name]) => name);
}

export function handleInterrupts(cleanup) {
  const controller = new AbortController();
  const handlers = new Map(Object.entries({ SIGINT: 130, SIGTERM: 143 }).map(([signal, exitCode]) => [signal, () => {
    if (controller.signal.aborted) return;
    controller.abort(Error(`Interrupted by ${signal}`));
    process.exitCode = exitCode;
    void cleanup().catch(() => { /* The caller awaits the same cleanup and records its result. */ });
  }]));
  for (const [signal, handler] of handlers) process.on(signal, handler);
  return {
    signal: controller.signal,
    remove() { for (const [signal, handler] of handlers) process.off(signal, handler); },
  };
}
