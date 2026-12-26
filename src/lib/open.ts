import { spawn } from "node:child_process";

// Best-effort: open a URL in the user's default browser. Never throws — the URL
// is always printed by the caller as a fallback.
export function openBrowser(url: string): void {
  const isWin = process.platform === "win32";
  const cmd = isWin
    ? "cmd"
    : process.platform === "darwin"
      ? "open"
      : "xdg-open";
  const args = isWin ? ["/c", "start", "", url] : [url];
  try {
    const child = spawn(cmd, args, { stdio: "ignore", detached: true });
    child.on("error", () => {}); // a missing opener is an event, not a throw
    child.unref();
  } catch {
    // opening a browser is best-effort
  }
}
