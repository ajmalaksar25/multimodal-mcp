# Show Claude Code a screen recording of the bug

When something breaks in your app, describing a flash on screen in text is hard, especially if you don't read code. Claude Code can't watch video on its own. The open source tool multimodal-mcp sends your recording to Google's Gemini and gives Claude Code the answer, with times.

## Set up once

1. Install [Node.js](https://nodejs.org) 22.2 or later (a small program this tool runs on) and get a free [Gemini key](https://aistudio.google.com/app/apikey) from Google.
2. In Claude Code, type `/plugin install multimodal --marketplace ajmalaksar25/multimodal-mcp`.
3. Type `/plugin configure multimodal@ajmalaksar`, paste your key, and restart Claude Code.

## Record

Record 10 to 60 seconds around the bug. On Windows 11, press `Win+Shift+S` and pick the video option in Snipping Tool. On Mac, press `Shift+Command+5`. Save the file and give Claude Code its path (where it sits on your computer).

## What to ask

Replace `bug.mp4` with your file path. Here `5 fps` means five frames (still pictures) per second:

```
Use multimodal to watch bug.mp4 at 5 fps. Tell me what happens step by step, and quote any error that appears, with its time. Then find the cause and fix it.
```

## What we measured

We made 8 screen recordings of a simple app, each showing an error message for 0.2 seconds.

Looking once a second, it found 1 of 8. Looking five times a second, it found all 8 and quoted each within a tenth of a second of the right time. Four Gemini models (different versions of Gemini) gave the same result.

These were clean, scripted recordings of a simple app. A busy real screen can be harder. [See the full test](../../evals/README.md#results-1-january-2027).

## Good to know

By default it looks once a second and misses most things under a second. You can set `fps` up to 24, or pass a start and end time to check only part of a video.

At 5 frames per second with the default model, a paid key costs about $0.006 per minute of video. Google's free tier (free plan) covers it too, with limits.

Your recording goes to Google. On the free tier, Google may use it to improve its products. Don't send recordings with passwords, customer data, or anything secret.

Something wrong or missing? [Open an issue](https://github.com/ajmalaksar25/multimodal-mcp/issues).
