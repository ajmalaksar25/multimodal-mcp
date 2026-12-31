#!/usr/bin/env node
import { createRequire } from "node:module";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { isEntryPoint } from "./lib/paths.js";
import { reportingProgress } from "./lib/progress.js";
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

const { version } = createRequire(import.meta.url)("../package.json") as {
  version: string;
};

const INSTRUCTIONS =
  "See, hear and create media: analyze images, audio and video, and generate images and video. Give local files as absolute paths. Each tool picks a cheap suitable model by itself. Set confirm_paid only when the user agreed to pay.";

export function createServer(): McpServer {
  const server = new McpServer(
    { name: "multimodal-mcp", version },
    { instructions: INSTRUCTIONS },
  );

  server.registerTool("list_models", listModelsConfig, handleListModels);
  server.registerTool(
    "generate_text",
    generateTextConfig,
    reportingProgress(handleGenerateText),
  );
  server.registerTool(
    "analyze_audio",
    analyzeAudioConfig,
    reportingProgress(handleAnalyzeAudio),
  );
  server.registerTool(
    "analyze_image",
    analyzeImageConfig,
    reportingProgress(handleAnalyzeImage),
  );
  server.registerTool(
    "analyze_video",
    analyzeVideoConfig,
    reportingProgress(handleAnalyzeVideo),
  );
  server.registerTool(
    "generate_image",
    generateImageConfig,
    reportingProgress(handleGenerateImage),
  );
  server.registerTool(
    "generate_video",
    generateVideoConfig,
    reportingProgress(handleGenerateVideo),
  );
  server.registerTool(
    "get_usage_stats",
    getUsageStatsConfig,
    handleGetUsageStats,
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

if (isEntryPoint(import.meta.url)) {
  runStdioServer().catch((err) => {
    console.error(
      "multimodal-mcp fatal:",
      err instanceof Error ? err.message : err,
    );
    process.exit(1);
  });
}
