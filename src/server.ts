#!/usr/bin/env node
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";

import {
  analyzeAudioInputSchema,
  handleAnalyzeAudio,
} from "./tools/analyzeAudio.js";
import {
  generateTextInputSchema,
  handleGenerateText,
} from "./tools/generateText.js";
import {
  handleListModels,
  listModelsInputSchema,
} from "./tools/listModels.js";

export function createServer(): McpServer {
  const server = new McpServer({
    name: "multimodal-mcp",
    version: "0.1.0",
  });

  server.registerTool(
    "list_models",
    {
      title: "List Models",
      description:
        "List models available in the multimodal MCP registry. Optional filters: capability, provider, include_paid.",
      inputSchema: listModelsInputSchema,
    },
    async (args) => handleListModels(args),
  );

  server.registerTool(
    "generate_text",
    {
      title: "Generate Text",
      description:
        "Generate text from a Gemini model. Useful for cheap structured output or a second-opinion call.",
      inputSchema: generateTextInputSchema,
    },
    async (args) => handleGenerateText(args),
  );

  server.registerTool(
    "analyze_audio",
    {
      title: "Analyze Audio",
      description:
        "Transcribe or analyze a local audio file (mp3, ogg, wav, flac, aiff, aac, m4a) via Gemini. Files <=18 MB are sent inline; larger files are uploaded to the Files API automatically. Default prompt produces a timestamped transcript + summary; override via prompt.",
      inputSchema: analyzeAudioInputSchema,
    },
    async (args) => handleAnalyzeAudio(args),
  );

  return server;
}

async function main(): Promise<void> {
  const server = createServer();
  const transport = new StdioServerTransport();
  await server.connect(transport);
}

main().catch((err) => {
  console.error("multimodal-mcp fatal:", err);
  process.exit(1);
});
