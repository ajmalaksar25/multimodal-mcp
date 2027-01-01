---
name: multimodal
description: >-
  Watch videos, listen to audio, and generate or edit images and video through
  the multimodal MCP server (Gemini, Vertex AI, OpenAI and OpenRouter). Use when a
  task needs media you cannot take in or make yourself: finding a bug in a
  screen recording, summarizing a video or YouTube link, transcribing a meeting,
  generating or editing an image, making a short video, or reading an image if
  you cannot see images.
---

# multimodal

Use these MCP tools to inspect or create media. Each tool picks a suitable model
on its own; only call `list_models` (with `capability` or `query`) to pick another.

## When to reach for each tool

- `analyze_image`: only if you cannot see images yourself, or for a second
  opinion or many images at once. Override the
  default description with a focused `prompt` for OCR, bugs, or design checks.
- `analyze_audio`: defaults to a verbatim transcript with speakers, timestamps,
  and a summary; pass `prompt` for targeted questions.
- `analyze_video`: defaults to scene-by-scene notes with `[MM:SS]` timestamps
  and a summary; accepts local clips, public URLs, and YouTube links.
  - It looks at one frame per second by default and misses most things shorter
    than that. Use `fps: 5` for screen recordings and UI bugs.
  - For games and other busy footage, also pass `model: "gemini-helium"`. It
    costs more, but the default model misses freezes and mixes up times there.
  - To zoom in, pass `start_sec` and `end_sec` with `fps` 10-24. Times in the
    answer still count from the start of the whole video.
- `generate_image`: create images, or pass `input_images` to edit or combine
  files. On Gemini, `aspect_ratio` and `image_size` work best on Pro models.
- `generate_video`: create short clips from text and optional `input_images`
  (first image is the starting frame); takes 30 seconds to several minutes.
- `generate_text`: cheap text work or a second opinion from another model.

## Rules and gotchas

- **Paths, URLs, and arrays**: always pass absolute paths for local files and
  `output_dir` (the server's working directory depends on the host). Analyze
  tools also accept public `http(s)` URLs, YouTube links (`analyze_video`), or
  an array of inputs for one question; set `mime_type` if a URL has no extension.
- **File checks**: local files must be regular files whose leading bytes match
  a supported image, audio, or video format. Folders may be restricted with
  `MULTIMODAL_MCP_ALLOWED_DIRS` (default output folders always work).
- **Generated files and previews**: `generate_image` and `generate_video` save
  under `~/.multimodal-mcp/` (or `output_dir`) and return file paths. Set
  `preview: true` on `generate_image` (off by default) to also get a small copy
  of the first image to check; oversized or unreadable images return a text note.
- **Paid gating**: paid or unpriced image models and every `generate_video` call
  require `confirm_paid: true`. Set it only when the user agreed to pay.
- **Providers**: `provider` is `gemini` (AI Studio), `vertex` (GCP + ADC),
  `openai`, or `openrouter` (`backend` is an alias). `gemini` and `vertex` do
  everything; `openai` does text, image analysis, and image generation;
  `openrouter` does text and image analysis, with free models only. They may
  keep what they are sent, so don't send confidential files there.
- **Cost and progress**: calls return `cost_usd` (omitted if unknown) and token
  counts. Slow calls send MCP progress every 10 seconds if the client asks.

## Examples

```jsonc
// Debug a screenshot
analyze_image { "image": "/abs/path/error.png", "prompt": "Transcribe the error text and explain what is broken." }
// Find a brief glitch in a screen recording
analyze_video { "video": "/abs/path/bug.mp4", "fps": 5, "prompt": "Quote any error that appears, with its time in seconds." }
// Look closer at one moment
analyze_video { "video": "/abs/path/bug.mp4", "start_sec": 7, "end_sec": 9, "fps": 24, "prompt": "Describe each change in order." }
// Summarize a YouTube link
analyze_video { "video": "https://www.youtube.com/watch?v=VIDEO_ID", "prompt": "List the main topics with timestamps." }
// Edit an image and check a preview
generate_image { "prompt": "Remove the background, center the product on white", "input_images": ["/abs/path/shoe.png"], "preview": true }
// Make a video (only after the user agrees to pay)
generate_video { "prompt": "Ocean waves on a dark beach at dusk", "duration_sec": 4, "confirm_paid": true }
```

## CLI

Run `multimodal-mcp setup` once for guided first-time setup (or `login`, and
`doctor` to test access). Matching commands: `analyze`, `generate`, `video`,
`text`, `models`, and `stats` (same local log as `get_usage_stats`).
