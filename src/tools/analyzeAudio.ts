import { detectAudioMimeType } from "../lib/audio.js";
import { analyzeAudio } from "../providers/gemini.js";
import { makeAnalyzeTool } from "./shared.js";

const { config, handle } = makeAnalyzeTool({
  toolName: "analyze_audio",
  title: "Analyze Audio",
  mediaKey: "audio",
  mediaNoun: "audio",
  capability: "audio_understanding",
  supportedHint: "mp3, ogg, wav, flac, aiff, aac, m4a",
  mimeExample: "audio/mpeg",
  description:
    "Transcribe or analyze audio (local path or URL; several at once as an array; mp3, ogg, wav, flac, aiff, aac, m4a) via Gemini. Files <=18 MB are sent inline; larger files are uploaded via the Gemini Files API and polled until ACTIVE before generation. Default prompt produces a timestamped transcript + summary.",
  pathDescribe:
    "Absolute path to a local audio file. Supported: mp3, ogg, wav, flac, aiff, aac, m4a.",
  promptDescribe:
    "Instruction for the model. Defaults to a verbatim transcription + summary prompt.",
  defaultPrompt:
    "Transcribe this audio verbatim. If multiple speakers are present, label them as Speaker 1, Speaker 2, etc. Insert [HH:MM:SS] timestamps at sentence boundaries. After the transcript, add a one-paragraph summary.",
  detectMime: detectAudioMimeType,
  analyze: (opts) => analyzeAudio(opts),
});

export const analyzeAudioConfig = config;
export const handleAnalyzeAudio = handle;
