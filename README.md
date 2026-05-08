# multimodal-mcp

MCP server exposing multimodal models (Gemini, Vertex, OpenRouter) for image, video, and image-generation tasks. Designed to be the shared model gateway across personal projects, used from Claude Code via stdio.

> Status: **M1 sync + M3 image gen** — `list_models`, `generate_text`, `analyze_audio`, `analyze_image`, `analyze_video`, `generate_image` against Gemini AI Studio. See [Roadmap](#roadmap).

## Install

```bash
pnpm install
cp .env.example .env.local
# add your Gemini API key from https://aistudio.google.com/app/apikey
pnpm run build
```

## Use from Claude Code

Add to your Claude Code MCP config (`~/.claude/mcp.json` or project `.mcp.json`):

```json
{
  "mcpServers": {
    "multimodal": {
      "command": "node",
      "args": ["D:/Ajmal/Projects/multimodal-mcp/dist/server.js"],
      "env": {
        "GEMINI_API_KEY": "..."
      }
    }
  }
}
```

Or run directly during development:

```bash
pnpm run dev   # tsx src/server.ts on stdio
```

## Tools

| Tool | Purpose |
|---|---|
| `list_models` | List models in the registry, filterable by `capability`, `provider`, `include_paid`. |
| `generate_text` | Generate text from a Gemini model. Defaults to a cheap text-capable model; accepts explicit `model`, `system`, `temperature`, `max_output_tokens`. |
| `analyze_audio` | Transcribe or analyze a local audio file (mp3, ogg, wav, flac, aiff, aac, m4a). Files ≤18 MB go inline as base64; larger files upload via the Gemini Files API and are polled until `ACTIVE`. Override the default transcription prompt to summarize, answer questions, identify speakers, etc. |
| `analyze_image` | Describe or analyze a local image (jpg, png, webp, gif, heic, heif). Same inline / Files-API routing as `analyze_audio`. Default prompt produces a thorough description; override for OCR, design critique, screenshot debugging, chart reading, etc. |
| `analyze_video` | Describe or analyze a local video file (mp4, mov, webm, mpeg, avi, wmv, flv, 3gp). Same inline / Files-API routing, with a 15-min processing-poll timeout since video transcoding/indexing is slow. Default prompt produces a scene-by-scene description with `[MM:SS]` timestamps + summary. |
| `generate_image` | Generate one or more images from a text prompt via Gemini multimodal output (Nano Banana family). Default model `gemini-2.5-flash-image` (cheap). Paid models (`nano-banana-pro-preview`, `gemini-3-pro-image-preview`) require `confirm_paid: true`. Saves PNG/JPEG/WebP to `<package>/.multimodal-mcp/images/` (or `output_dir`) and returns absolute paths. |

## Environment

| Variable | Required for | Notes |
|---|---|---|
| `GEMINI_API_KEY` | M0 (text), M1–M3 (vision/image-gen) | https://aistudio.google.com/app/apikey |
| `GOOGLE_APPLICATION_CREDENTIALS` | M4 (Vertex backend) | Path to ADC JSON, or use `gcloud auth application-default login` |
| `GCP_PROJECT_ID` | M4 (Vertex backend) | |
| `OPENROUTER_API_KEY` | M5 | |
| `DAILY_BUDGET_USD` | M3+ | Hard cap before paid-model calls are refused |

## Roadmap

| M | Scope | Status |
|---|---|---|
| M0 | Scaffold + `list_models` + `generate_text` | ✓ |
| M1a | `analyze_audio` (inline + Files API for large files) | ✓ |
| M1b | `analyze_image` (inline + Files API for large files) | ✓ |
| M1c | `analyze_video` (sync, short clips, Files API for long ones) | ✓ |
| M2 | Async job runner + YouTube URL ingestion + long-video pipeline | |
| M2 | Async job runner + long video / YouTube analysis | |
| M3 | `generate_image` (Nano Banana family) + paid-gating | ✓ |
| M3+ | `edit_image` (image-to-image with reference) + budget enforcement | |
| M4 | Vertex backend (Veo, Imagen via predict API) | |
| M5 | OpenRouter as a provider | |
| M6 | Ink TUI (`config`, `models`, `jobs`, `usage`) | |
| M7 | Public release (npm + README polish) | |

## Development

```bash
pnpm run dev         # run MCP server via tsx (stdio)
pnpm test            # vitest
pnpm run typecheck   # tsc --noEmit
pnpm run build       # tsc → dist/
```

## License

MIT — see [LICENSE](./LICENSE).
