import { EventEmitter } from "node:events";
import { expect, it, vi } from "vitest";
import { openBrowser } from "../src/lib/open.js";

const child = Object.assign(new EventEmitter(), { unref: () => {} });
vi.mock("node:child_process", () => ({ spawn: () => child }));

it("survives a machine without a browser opener", () => {
  openBrowser("http://127.0.0.1/");
  // spawn reports a missing program as an event; unhandled, it ends the process.
  expect(() => child.emit("error", new Error("spawn ENOENT"))).not.toThrow();
});
