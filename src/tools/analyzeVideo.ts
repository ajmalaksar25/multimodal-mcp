import { makeAnalyzeTool } from "./shared.js";

export const { config: analyzeVideoConfig, handle: handleAnalyzeVideo } =
  makeAnalyzeTool({
    kind: "video",
    supportedHint: "mp4, mov, webm, mpeg, avi, wmv, flv, 3gp",
    mimeExample: "video/mp4",
    description:
      "Watch videos, YouTube links included, and describe them or answer questions, with Gemini.",
    defaultTask: "a description scene by scene with timestamps, plus a summary",
    defaultPrompt:
      "Describe this video. Cover: (1) the scenes in order with rough timestamps in [MM:SS] format at scene boundaries, (2) any visible text or on-screen graphics, (3) what is being said (transcribe key audio), (4) the main subject(s) and activity, (5) notable visual details or unusual elements. End with a one-paragraph summary.",
  });
