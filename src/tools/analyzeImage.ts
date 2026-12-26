import { detectImageMimeType } from "../lib/image.js";
import { analyzeImage } from "../providers/gemini.js";
import { makeAnalyzeTool } from "./shared.js";

const { config, handle } = makeAnalyzeTool({
  toolName: "analyze_image",
  title: "Analyze Image",
  mediaKey: "image",
  mediaNoun: "image",
  capability: "image_understanding",
  supportedHint: "jpg, png, webp, gif, heic, heif",
  mimeExample: "image/png",
  description:
    "Describe or analyze an image (local path or URL; several at once as an array; jpg, png, webp, gif, heic, heif) via Gemini. Files <=18 MB are sent inline; larger files are uploaded through the Gemini Files API and polled until ACTIVE before generation. Default prompt produces a thorough description; override prompt for OCR, design critique, screenshot debugging, etc.",
  pathDescribe:
    "Absolute path to a local image file. Supported: jpg, png, webp, gif, heic, heif.",
  promptDescribe:
    "Instruction for the model. Defaults to a thorough-description prompt.",
  defaultPrompt:
    "Describe this image in detail. Cover: (1) the main subject(s), (2) any visible text (transcribe verbatim if legible), (3) the setting and context, (4) notable details, layout, or unusual elements, (5) anything that would matter to someone using this for design, debugging, or analysis. Be specific.",
  detectMime: detectImageMimeType,
  analyze: (opts) => analyzeImage(opts),
});

export const analyzeImageConfig = config;
export const handleAnalyzeImage = handle;
