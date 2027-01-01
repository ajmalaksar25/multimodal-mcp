import { makeAnalyzeTool } from "./shared.js";

export const { config: analyzeAudioConfig, handle: handleAnalyzeAudio } =
  makeAnalyzeTool({
    kind: "audio",
    supportedHint: "mp3, ogg, opus, wav, flac, aiff, aac, m4a",
    mimeExample: "audio/mpeg",
    description: "Transcribe audio or answer questions about it, with Gemini.",
    defaultTask: "a transcript with timestamps and speakers, plus a summary",
    defaultPrompt:
      "Transcribe this audio verbatim. Start a new line whenever the speaker changes, in the form [MM:SS] Speaker 1: what they say, with the time in minutes and seconds since the start. Number the speakers in the order they are first heard. After the transcript, leave a blank line and add a one-paragraph summary.",
  });
