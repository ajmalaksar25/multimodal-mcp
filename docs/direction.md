# Direction

*Decided 1 January 2027. Look at it again every three months, or when one of the signs below appears.*

## What changed

This project began when many agents couldn't see a screenshot. That reason is gone: the current Claude, GPT, Grok and DeepSeek models all read images. What is still missing:

| | Images | Audio | Video |
|---|---|---|---|
| Claude (Opus 5.6, Sonnet 5.6, Fable 5.2) | yes | no | no |
| GPT-6.3 Astra | yes | yes | in some Codex sign-ins |
| Grok 4.7, DeepSeek V4.1 | yes | no | no |
| Gemini | yes | yes | yes |

*Inputs as listed by OpenRouter on 1 January 2027; the Codex entry is from [openai/codex#67293](https://github.com/openai/codex/issues/67293).*

People ask for it: [video input for Claude Code](https://github.com/anthropics/claude-code/issues/12676) has been open since November 2025, and [claude-video](https://github.com/bradautomates/claude-video), which turns a video into still frames and a transcript, has over 24,000 stars.

## What this project is for

**Watching and listening for agents that can't, and checking closely.** A model that takes video looks at the recording itself, with its sound, and the agent gets a short answer instead of hundreds of frames in its context. It can then look again at any moment, at up to 24 frames per second.

Making images and video stays, because coding models return text. Reading images and generating text stay too, but get no new features.

## What keeps it useful as models improve

- **No fixed model list.** A new model shows up the day its provider lists it.
- **Measured, not assumed.** [`evals/`](../evals/README.md) scores models on recordings with known answers. Run it when a model comes out; the results decide what the tools recommend.
- **Length and cost.** Even for an agent that takes video, an hour of footage is cheaper to hand to a small model than to read itself.

## When to stop

- **Claude Code and Codex both take local audio and video in every plan:** stop adding to the analyze tools. Keep making media, and fix bugs.
- **They also make images and video:** put the project in maintenance, say so at the top of the README, and point to what replaces it.

## Next

1. Zoom into part of a video (`start_sec`, `end_sec`, `fps`). Done in 0.5.0.
2. More recordings in `evals/`: real app bugs, long meetings, accents and noise.
3. Long recordings: Google's newer models can move through a long video by themselves. Test it against the plain way before using it.
