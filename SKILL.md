---
name: multimodal
description: >-
  Read images, audio and video, and create images and video, through the
  multimodal MCP (Gemini, Vertex AI and OpenAI). Use when you need to SEE or
  GENERATE media you otherwise can't: describe/OCR a screenshot or image,
  transcribe audio, summarize a video, critique a design, generate or edit images
  (text-to-image and image-to-image), or make a short video. Triggers: "what's in
  this image", "read this screenshot", "transcribe", "generate an image", "make a
  logo/icon", "edit this picture", "image-to-image", "make a video".
---

# multimodal

A gateway to multimodal models from Google and OpenAI, exposed as MCP tools (and a
matching CLI). Use it whenever a task needs vision/audio/video understanding, or
image or video generation, that you can't do directly.

## When to use

- **See an image you were given**: a screenshot, photo, diagram, chart, or UI mock
  on disk → `analyze_image` (default prompt = thorough description; override for OCR,
  "what's broken in this UI?", chart-reading, design critique).
- **Transcribe / understand audio** → `analyze_audio` (default = verbatim transcript
  + speaker labels + summary).
- **Understand a video** → `analyze_video` (default = scene-by-scene with timestamps).
- **Create an image asset** → `generate_image` (text-to-image). Pass `input_images`
  to edit/compose from references (image-to-image). Set `aspect_ratio` / `image_size`
  for layout/resolution.
- **Create a video** → `generate_video`. Always paid, and the call takes minutes.
- **Cheap text / second opinion** → `generate_text`.
- **Choose another model than the default** → `list_models` with `capability` or
  `query`. Not needed otherwise: every tool picks a suitable model by itself.

## Tools

| Tool | Key args | Returns |
|---|---|---|
| `list_models` | `capability?`, `query?`, `provider?`, `include_paid?`, `refresh?` | overview, or matching models with prices |
| `generate_text` | `prompt`, `model?`, `system?`, `provider?` | text |
| `analyze_image` | `image` (abs path, URL, or array), `prompt?`, `model?`, `provider?` | description text |
| `analyze_audio` | `audio` (abs path, URL, or array), `prompt?`, `provider?` | transcript text |
| `analyze_video` | `video` (abs path, URL, YouTube link, or array), `prompt?`, `provider?` | description text |
| `generate_image` | `prompt`, `input_images?` (paths), `aspect_ratio?`, `image_size?`, `model?`, `output_dir?`, `confirm_paid?`, `provider?` | saved file paths |
| `generate_video` | `prompt`, `confirm_paid` (required), `input_images?`, `duration_sec?`, `aspect_ratio?`, `resolution?`, `model?`, `output_dir?` | saved file paths (takes minutes) |
| `get_usage_stats` | `since?`, `until?` (ISO dates) | usage summary (calls, tokens, est. cost by model/tool/backend) |

## Conventions & gotchas

- **URLs and several files**: the analyze tools also take public http(s) URLs (and
  YouTube links for video), or an array to ask one question about several.
- **Cost**: model calls return `cost_usd` and token counts; `cost_usd` is absent
  when the price is unknown.
- **Files must be real media**: a local file that isn't image, audio or video data is
  refused. The user may also limit the folders (`MULTIMODAL_MCP_ALLOWED_DIRS`).
- **Pass absolute file paths** to the analyze tools. The server's working directory
  is whatever the host launched it in, so relative paths are unreliable.
- **`generate_image` returns file paths, not pixels.** Read the returned path to view
  or use the image; it is saved under `~/.multimodal-mcp/images/` unless `output_dir`
  is given.
- **Paid models are gated.** The default image model is cheap. Models that `list_models`
  marks `confirm_paid`, every video model, and any id not in the lists require
  `confirm_paid: true`.
- **Image-to-image / editing**: put the source image path(s) in `input_images` and
  describe the edit in `prompt`.
- **Aspect ratio / resolution** (`aspect_ratio`, `image_size`) are best honored by the
  Pro image models.
- **Providers**: default is `gemini` (AI Studio). Pass `provider: "vertex"` for
  Vertex AI (needs a Google Cloud project + ADC) or `provider: "openai"` for text,
  image analysis and image generation. `backend` is the older name.

## Examples

```jsonc
// OCR + debug a screenshot
analyze_image { "image": "/abs/path/error.png", "prompt": "Transcribe all text and explain the error." }

// Generate a hero image at 16:9
generate_image { "prompt": "minimalist mountain landscape at dawn, vector style", "aspect_ratio": "16:9" }

// Edit an existing image (image-to-image)
generate_image { "prompt": "remove the background, keep only the product", "input_images": ["/abs/path/shoe.png"] }

// High-quality generation with a paid model
generate_image { "prompt": "app icon, rounded, gradient", "model": "gemini-3-pro-image", "confirm_paid": true }
```

## CLI equivalent

The same capabilities are available in the terminal: `multimodal-mcp analyze <file>`,
`multimodal-mcp generate "<prompt>" --ref <path> --aspect 16:9`,
`multimodal-mcp video "<prompt>" --confirm-paid`,
`multimodal-mcp models`, `multimodal-mcp stats`. Run `multimodal-mcp setup` once (guided:
open key page, paste, verify, store) — or `login` — and `doctor` to check setup. Each call
logs a usage record to `~/.multimodal-mcp/usage.jsonl`
(set `MULTIMODAL_MCP_NO_USAGE_LOG=1` to disable); `stats` / `get_usage_stats` summarize it.
