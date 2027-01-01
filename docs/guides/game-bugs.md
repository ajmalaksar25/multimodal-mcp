# Let your coding agent watch a playtest recording

Brief playtest bugs in Unity, Godot, Unreal, or web games rarely show in screenshots. Coding agents like Claude Code and Codex can't watch video. Open source multimodal-mcp sends your clip to Google's Gemini and gives the agent the answer, with times.

## Set up once

1. Get [Node.js](https://nodejs.org) 22.2 or later and a free [Gemini key](https://aistudio.google.com/app/apikey).
2. In Claude Code, type `/plugin install multimodal --marketplace ajmalaksar25/multimodal-mcp`.
3. Type `/plugin configure multimodal@ajmalaksar`, paste the key, and restart Claude Code.

Other apps: [install guide](https://github.com/ajmalaksar25/multimodal-mcp#install).

## Record

Record 10 to 60 seconds around the bug. Windows 11: `Win+Alt+R` for a game, or `Win+Shift+S` and pick the video option in Snipping Tool. Mac: `Shift+Command+5`. Save it and give your agent the path.

## What to ask

Replace `playtest.mp4` with your path:

```
Use multimodal to check playtest.mp4 with the model gemini-helium at 5 fps. List every moment where the screen goes black or flashes, colours are wrong, textures are missing, error text appears, or the picture freezes while the game should be moving. Give the time of each. Then find the cause in the code.
```

## What we measured

We took 24 ten-second clips of real gameplay from open source SuperTuxKart (kart racer) and Xonotic (shooter). In 20 we added one bug at a known time: a 0.2s black screen, missing texture, error text, inverted colours, or a freeze of about 0.8s. We left four alone.

At 5 fps, Gemini Helium found 20 of 20, including all four freezes (1 fps: 12 of 20, no freezes). The cheaper default, Gemini 3.5 Flash-Lite, found 9 of 20 at 5 fps and often gave the wrong time. Use Helium for games.

Helium reported five things we couldn't confirm, mostly freezes; check each time. We added these bugs; we haven't tested physics, animation, wrong game rules, or bugs in the wild. [See the full test](../../evals/README.md#game-bugs-1-january-2027).

## Good to know

By default it checks 1 frame per second and misses most things under a second. It goes up to 24 fps and takes start and end times.

Helium at 5 fps costs about $0.20 a minute on a paid key. Google's free tier covers Helium, with limits.

Clips go to Google, which may use free-tier video to improve its products. Don't send passwords, customer data, or anything secret.

Something wrong or missing? [Open an issue](https://github.com/ajmalaksar25/multimodal-mcp/issues).
