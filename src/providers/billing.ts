import { errorMessage } from "../lib/errors.js";

export class MaybeBilledError extends Error {}

export async function maybeBilled<T>(
  work: Promise<T>,
  when: (error: unknown) => boolean = () => true,
): Promise<T> {
  try {
    return await work;
  } catch (error) {
    if (!when(error)) throw error;
    throw new MaybeBilledError(errorMessage(error), { cause: error });
  }
}

const NEVER_SENT = ["ECONNREFUSED", "ENOTFOUND", "EAI_AGAIN"];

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
