#!/usr/bin/env node
import { createRequire } from "node:module";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { isEntryPoint } from "./lib/paths.js";
import {
  analyzeAudioConfig,
  handleAnalyzeAudio,
} from "./tools/analyzeAudio.js";
import {
  analyzeImageConfig,
  handleAnalyzeImage,
} from "./tools/analyzeImage.js";
import {
  analyzeVideoConfig,
  handleAnalyzeVideo,
} from "./tools/analyzeVideo.js";
import {
  generateImageConfig,
  handleGenerateImage,
} from "./tools/generateImage.js";
import {
  generateTextConfig,
  handleGenerateText,
} from "./tools/generateText.js";
import {
  generateVideoConfig,
  handleGenerateVideo,
} from "./tools/generateVideo.js";
import {
  getUsageStatsConfig,
  handleGetUsageStats,
} from "./tools/getUsageStats.js";
import { handleListModels, listModelsConfig } from "./tools/listModels.js";

// Single source of truth for the version: read package.json at runtime so the
// reported MCP server version can never drift from the published package.
const { version } = createRequire(import.meta.url)("../package.json") as {
  version: string;
};

export function createServer(): McpServer {
  const server = new McpServer({
    name: "multimodal-mcp",
    version,
  });

  server.registerTool("list_models", listModelsConfig, async (args) =>
    handleListModels(args),
  );

  server.registerTool("generate_text", generateTextConfig, async (args) =>
    handleGenerateText(args),
  );

  server.registerTool("analyze_audio", analyzeAudioConfig, async (args) =>
    handleAnalyzeAudio(args),
  );

  server.registerTool("analyze_image", analyzeImageConfig, async (args) =>
    handleAnalyzeImage(args),
  );

  server.registerTool("analyze_video", analyzeVideoConfig, async (args) =>
    handleAnalyzeVideo(args),
  );

  server.registerTool("generate_image", generateImageConfig, async (args) =>
    handleGenerateImage(args),
  );

  server.registerTool("generate_video", generateVideoConfig, async (args) =>
    handleGenerateVideo(args),
  );

  server.registerTool("get_usage_stats", getUsageStatsConfig, async (args) =>
    handleGetUsageStats(args),
  );

  return server;
}

export async function runStdioServer(): Promise<void> {
  // stdout carries JSON-RPC only; @google/genai reports some settings with
  // console.debug, which Node also writes to stdout.
  console.log = console.info = console.debug = console.error;
  const server = createServer();
  const transport = new StdioServerTransport();
  await server.connect(transport);
}

// Auto-start only when invoked directly (node dist/server.js); importing this
// module from the CLI must not spawn a second server.
if (isEntryPoint(import.meta.url)) {
  runStdioServer().catch((err) => {
    console.error(
      "multimodal-mcp fatal:",
      err instanceof Error ? err.message : err,
    );
    process.exit(1);
  });
}
