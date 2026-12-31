export interface PollOptions {
  intervalMs: number;
  timeoutMs: number;
  label?: string;
}

export async function pollUntil<T>(
  initial: T,
  poll: (prev: T) => Promise<T>,
  isDone: (value: T) => boolean,
  opts: PollOptions,
): Promise<T> {
  let current = initial;
  const start = Date.now();
  while (!isDone(current)) {
    if (Date.now() - start > opts.timeoutMs) {
      throw new Error(
        `${opts.label ?? "operation"} timed out after ${Math.round(opts.timeoutMs / 1000)}s.`,
      );
    }
    await new Promise((r) => setTimeout(r, opts.intervalMs));
    current = await poll(current);
  }
  return current;
}
