import { makeAnalyzeTool } from "./shared.js";

export const { config: analyzeImageConfig, handle: handleAnalyzeImage } =
  makeAnalyzeTool({
    kind: "image",
    supportedHint: "jpg, png, webp, gif, heic, heif",
    mimeExample: "image/png",
    description:
      "Look at images: describe them, read their text, review a design, debug a screenshot, read a chart.",
    defaultTask: "a thorough description",
    defaultPrompt:
      "Describe this image in detail. Cover: (1) the main subject(s), (2) any visible text (transcribe verbatim if legible), (3) the setting and context, (4) notable details, layout, or unusual elements, (5) anything that would matter to someone using this for design, debugging, or analysis. Be specific.",
  });
