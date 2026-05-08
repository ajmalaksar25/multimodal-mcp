#!/usr/bin/env node
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";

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
  handleListModels,
  listModelsConfig,
} from "./tools/listModels.js";

export function createServer(): McpServer {
  const server = new McpServer({
    name: "multimodal-mcp",
    version: "0.1.0",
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
