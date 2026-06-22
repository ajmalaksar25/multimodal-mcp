#!/usr/bin/env node
import { pathToFileURL } from "node:url";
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

export async function runStdioServer(): Promise<void> {
  const server = createServer();
  const transport = new StdioServerTransport();
  await server.connect(transport);
}

// Auto-start only when invoked directly (node dist/server.js); importing this
// module from the CLI must not spawn a second server.
if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  runStdioServer().catch((err) => {
    console.error(
      "multimodal-mcp fatal:",
      err instanceof Error ? err.message : err,
    );
    process.exit(1);
  });
}
