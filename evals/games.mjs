// Scores a model on the clips from make_game_clips.py, with real (paid) calls:
//   pnpm run build && node evals/games.mjs <clips folder> <fps> <model>
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { handleAnalyzeVideo } from "../dist/tools/analyzeVideo.js";

const [folder, fps, model] = process.argv.slice(2);
if (!model) throw new Error("Give a clips folder, a frame rate and a model.");
const clips = JSON.parse(readFileSync(join(folder, "clips.json"), "utf8"));

const PROMPT =
  "You are testing a game. Check this recording for bugs that show on screen: frames that go black or flash, wrong or inverted colours, missing textures (solid blocks of colour), error text, and moments where the picture freezes while the game should be moving. Some last only a fraction of a second. Write one line per bug as `MM:SS.s | what you see`. Report only what you clearly see. If there are none, answer `none`.";

const DESCRIBED_AS = {
  black: /black|dark|blank/i,
  texture: /pink|magenta|purple|block|texture|square|rectangle/i,
  error: /null|exception|error/i,
  freeze: /fr[eo]ez|stuck|stutter|paus|halt/i,
  invert: /invert|negative|colou?r/i,
};

function reports(answer) {
  return answer.split("\n").flatMap((line) => {
    const [, min, sec, what] =
      /(?:(\d+):)?(\d+(?:\.\d+)?)\s*\|(.*)/.exec(line) ?? [];
    return what ? [{ atSec: Number(min ?? 0) * 60 + Number(sec), what }] : [];
  });
}

const queue = [...clips];
const scored = [];
async function work() {
  for (let clip = queue.shift(); clip; clip = queue.shift()) {
    const result = await handleAnalyzeVideo({
      video: join(folder, clip.file),
      prompt: PROMPT,
      fps: Number(fps),
      model,
    });
    const answer = result.content[0].text;
    if (result.isError) throw new Error(`${clip.file}: ${answer}`);
    const late = clip.bug === "freeze" ? 1.1 : 0.5;
    const all = reports(answer);
    const near = all.filter(
      ({ atSec }) =>
        clip.atSec != null &&
        atSec >= clip.atSec - 0.5 &&
        atSec <= clip.atSec + late,
    );
    scored.push({
      clip: clip.file,
      "bug at (s)": clip.atSec ?? "",
      found: near.some(({ what }) => DESCRIBED_AS[clip.bug].test(what)),
      "other reports": all.length - near.length,
      answer: answer.replace(/\s+/g, " ").slice(0, 90),
    });
  }
}
await Promise.all(Array.from({ length: 6 }, work));

console.table(scored.sort((a, b) => a.clip.localeCompare(b.clip)));
const withBug = clips.filter((clip) => clip.atSec != null).length;
console.log(
  `${model}, ${fps} fps: found ${scored.filter((s) => s.found).length} of ${withBug}`,
);
