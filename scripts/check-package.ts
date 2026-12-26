// Starts an installed copy of the package the way an MCP client does and lists
// its tools: `tsx scripts/check-package.ts <path to the multimodal-mcp command>`.
// Needs no key and calls no model.
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const command = process.argv[2];
if (!command) throw new Error("Pass the path of the installed command.");

const client = new Client({ name: "check-package", version: "1" });
// Anything on stdout that isn't JSON-RPC lands here.
client.onerror = (error) => {
  console.error(error);
  process.exitCode = 1;
};
await client.connect(new StdioClientTransport({ command, args: ["serve"] }));
const { tools } = await client.listTools();
console.log(tools.map((t) => t.name).join("\n"));
if (!tools.some((t) => t.name === "generate_image")) process.exitCode = 1;
await client.close();
