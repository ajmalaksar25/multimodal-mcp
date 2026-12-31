import type { RequestHandlerExtra } from "@modelcontextprotocol/sdk/shared/protocol.js";
import type {
  ServerNotification,
  ServerRequest,
} from "@modelcontextprotocol/sdk/types.js";

type Extra = RequestHandlerExtra<ServerRequest, ServerNotification>;

// Many clients give up on a call that stays silent for a minute.
const REPORT_EVERY_MS = 10_000;

export function reportingProgress<Args, Result>(
  handle: (args: Args) => Promise<Result>,
) {
  return async (args: Args, extra: Extra): Promise<Result> => {
    const progressToken = extra._meta?.progressToken;
    if (progressToken === undefined) return handle(args);

    const start = Date.now();
    const timer = setInterval(() => {
      if (extra.signal.aborted) return;
      const seconds = Math.round((Date.now() - start) / 1000);
      extra
        .sendNotification({
          method: "notifications/progress",
          params: {
            progressToken,
            progress: seconds,
            message: `Still working after ${seconds} s`,
          },
        })
        .catch(() => {});
    }, REPORT_EVERY_MS);
    try {
      return await handle(args);
    } finally {
      clearInterval(timer);
    }
  };
}
