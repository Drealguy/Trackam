export async function withTimeout<T>(work: Promise<T>, ms: number): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`Timed out after ${ms / 1000} seconds`)), ms);
  });
  try {
    return await Promise.race([work, timeout]);
  } finally {
    clearTimeout(timer);
  }
}

/** Repeats a task until the returned function is called. A failure doesn't stop it. */
export function repeat(
  task: () => Promise<void>,
  options: { intervalMs: number; timeoutMs: number; onError: (error: unknown) => void },
): () => void {
  let stopped = false;
  let timer: NodeJS.Timeout | undefined;

  async function run(): Promise<void> {
    try {
      await withTimeout(task(), options.timeoutMs);
    } catch (error) {
      options.onError(error);
    }
    if (!stopped) timer = setTimeout(run, options.intervalMs);
  }

  void run();
  return () => {
    stopped = true;
    clearTimeout(timer);
  };
}

/** Runs tasks one at a time, in order. A failed or stuck task doesn't block the rest. */
export function createQueue(timeoutMs: number) {
  let last: Promise<unknown> = Promise.resolve();
  return function enqueue<T>(task: () => Promise<T>): Promise<T> {
    const run = last.then(() => withTimeout(task(), timeoutMs));
    last = run.catch(() => undefined);
    return run;
  };
}
