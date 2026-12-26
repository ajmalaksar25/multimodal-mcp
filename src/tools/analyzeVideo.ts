import {
  detectVideoMimeType,
  INLINE_VIDEO_THRESHOLD_BYTES,
  VIDEO_PROCESSING_TIMEOUT_MS,
} from "../lib/video.js";
import { makeAnalyzeTool } from "./shared.js";

const { config, handle } = makeAnalyzeTool({
  toolName: "analyze_video",
  title: "Analyze Video",
  mediaKey: "video",
  mediaNoun: "video",
  capability: "video_understanding",
  supportedHint: "mp4, mov, webm, mpeg, avi, wmv, flv, 3gp",
  mimeExample: "video/mp4",
  description:
    "Describe or analyze a video (local path or URL, YouTube links included; several at once as an array; mp4, mov, webm, mpeg, avi, wmv, flv, 3gp) via Gemini. Files <=18 MB are sent inline; larger files are uploaded via the Gemini Files API and polled until ACTIVE (timeout 15 min — videos transcode/index slowly). Default prompt produces a scene-by-scene description with timestamps + summary.",
  pathDescribe:
    "Absolute path to a local video file. Supported: mp4, mov, webm, mpeg, avi, wmv, flv, 3gp.",
  promptDescribe:
    "Instruction for the model. Defaults to a scene-by-scene description + summary prompt.",
  defaultPrompt:
    "Describe this video. Cover: (1) the scenes in order with rough timestamps in [MM:SS] format at scene boundaries, (2) any visible text or on-screen graphics, (3) what is being said (transcribe key audio), (4) the main subject(s) and activity, (5) notable visual details or unusual elements. End with a one-paragraph summary.",
  detectMime: detectVideoMimeType,
  inlineThresholdBytes: INLINE_VIDEO_THRESHOLD_BYTES,
  processingTimeoutMs: VIDEO_PROCESSING_TIMEOUT_MS,
});

export const analyzeVideoConfig = config;
export const handleAnalyzeVideo = handle;
