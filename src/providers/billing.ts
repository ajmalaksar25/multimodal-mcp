// Thrown when a call fails after the provider took the job, so it may be billed.
export class MaybeBilledError extends Error {}

// Marks failures of `work` as possibly billed: all of them by default, for work
// on an answer that has arrived, or those that `when` picks.
export async function maybeBilled<T>(
  work: Promise<T>,
  when: (error: unknown) => boolean = () => true,
): Promise<T> {
  try {
    return await work;
  } catch (error) {
    if (!when(error)) throw error;
    throw new MaybeBilledError(
      error instanceof Error ? error.message : String(error),
      { cause: error },
    );
  }
}

const NEVER_SENT = ["ECONNREFUSED", "ENOTFOUND", "EAI_AGAIN"];

// True when the connection ended before the answer came. The provider may have
// done the work, unlike with a request it refused or one that was never sent.
export function wasCutOff(error: unknown): boolean {
  let cutOff = false;
  for (let e = error; e instanceof Error; e = e.cause) {
    const { status, code } = e as { status?: unknown; code?: unknown };
    if (typeof status === "number") return status === 504;
    if (NEVER_SENT.includes(String(code))) return false;
    cutOff ||= /fetch failed|terminated|timed out|unable to make request/i.test(
      e.message,
    );
  }
  return cutOff;
}
