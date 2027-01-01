# Evals

Recordings with known answers, to see what a model really catches.

```bash
pnpm run build
GEMINI_API_KEY=... node evals/run.mjs gemini-3.5-flash-lite gemini-3.8-flash
```

These are real calls and can cost money: about $0.13 for the two models above.

- **Brief errors:** eight 15-second screen recordings. Each shows an error with a code for 0.2 seconds. The model must quote it and say when it appeared.
- **Meeting transcript:** two synthetic voices, 18 seconds. Four facts, both speakers and the time of the last line must be right.

## Results, 1 January 2027

| Model | Brief errors, 1 frame per second (default) | Brief errors, 5 per second | Meeting |
|---|---|---|---|
| gemini-3.5-flash-lite | 1 of 8 | **8 of 8** | 6 of 6 |
| gemini-3.8-flash | 1 of 8 | **8 of 8** | 6 of 6 |
| gemini-helium | 1 of 8 | **8 of 8** | 6 of 6 |
| gemini-3-flash-preview | 1 of 8 | **8 of 8** | 6 of 6 |

At 5 frames per second, every time given was within 0.1 seconds. With gemini-3.5-flash-lite that costs about $0.006 per minute of video, against $0.0014 at the default rate.

The recordings are clean and made by a script (`make_videos.py`), and each test ran once per model. Real recordings are harder, so read this as "the frame rate matters", not as a general accuracy score.

The animation in the main README shows `flash-2.mp4` and the answers to "Quote any error that appears, with its time." from gemini-3.5-flash-lite. Asked three times each way, it missed the error every time at the default rate and found it every time at 5 per second.
