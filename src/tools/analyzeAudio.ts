import { makeAnalyzeTool } from "./shared.js";

export const { config: analyzeAudioConfig, handle: handleAnalyzeAudio } =
  makeAnalyzeTool({
    kind: "audio",
    supportedHint: "mp3, ogg, opus, wav, flac, aiff, aac, m4a",
    mimeExample: "audio/mpeg",
    description: "Transcribe audio or answer questions about it, with Gemini.",
    defaultTask: "a transcript with timestamps and speakers, plus a summary",
    defaultPrompt:
      "Transcribe this audio verbatim. If multiple speakers are present, label them as Speaker 1, Speaker 2, etc. Insert [HH:MM:SS] timestamps at sentence boundaries. After the transcript, add a one-paragraph summary.",
  });
