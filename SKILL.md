---
name: multimodal
description: >-
  Read and create images/audio/video through the multimodal MCP (Google Gemini &
  Vertex). Use when you need to SEE or GENERATE media you otherwise can't:
  describe/OCR a screenshot or image, transcribe audio, summarize a video,
  critique a design, or generate/edit images (text-to-image and image-to-image)
  with the Nano Banana / Gemini image models. Triggers: "what's in this image",
  "read this screenshot", "transcribe", "generate an image", "make a logo/icon",
  "edit this picture", "image-to-image".
---

# multimodal

A gateway to Google's multimodal models, exposed as MCP tools (and a matching CLI).
Use it whenever a task needs vision/audio/video understanding or image generation
that you can't do directly.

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
- **Cheap text / second opinion** → `generate_text`.
- **Choose another model than the default** → `list_models` with `capability` or
  `query`. Not needed otherwise: every tool picks a suitable model by itself.

## Tools

| Tool | Key args | Returns |
|---|---|---|
| `list_models` | `capability?`, `query?`, `provider?`, `include_paid?`, `refresh?` | overview, or matching models with prices |
| `generate_text` | `prompt`, `model?`, `system?`, `backend?` | text |
| `analyze_image` | `image` (abs path, URL, or array), `prompt?`, `model?`, `backend?` | description text |
| `analyze_audio` | `audio` (abs path, URL, or array), `prompt?`, `backend?` | transcript text |
| `analyze_video` | `video` (abs path, URL, YouTube link, or array), `prompt?`, `backend?` | description text |
| `generate_image` | `prompt`, `input_images?` (paths), `aspect_ratio?`, `image_size?`, `model?`, `output_dir?`, `confirm_paid?`, `backend?` | saved file paths |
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
- **Backends**: default is `gemini` (AI Studio). Pass `backend: "vertex"` to route a
  call through Vertex AI (needs Google Cloud project + ADC). `provider` is the same
  setting and also takes `openai`.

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
`multimodal-mcp models`, `multimodal-mcp stats`. Run `multimodal-mcp setup` once (guided:
open key page, paste, verify, store) — or `login` — and `doctor` to check setup. Each call
logs a usage record to `~/.multimodal-mcp/usage.jsonl`
(set `MULTIMODAL_MCP_NO_USAGE_LOG=1` to disable); `stats` / `get_usage_stats` summarize it.
