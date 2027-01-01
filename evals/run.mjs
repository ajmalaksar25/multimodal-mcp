// Scores models on the recordings in evals/media, with real (paid) calls:
//   pnpm run build && node evals/run.mjs gemini-3.5-flash-lite [more models]
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { handleAnalyzeAudio } from "../dist/tools/analyzeAudio.js";
import { handleAnalyzeVideo } from "../dist/tools/analyzeVideo.js";

const media = (name) =>
  fileURLToPath(new URL(`media/${name}`, import.meta.url));
const videos = JSON.parse(
  readFileSync(new URL("videos.json", import.meta.url), "utf8"),
);
const models = process.argv.slice(2);
if (models.length === 0) throw new Error("Name at least one model.");

const FIND_ERROR =
  'This screen recording may show an error message very briefly. Answer only with JSON: {"error": "<exact text or null>", "at_sec": <seconds from the start, with decimals, or null>}';

const MEETING = {
  facts: [/march 19/i, /42,000|42 ?k|forty.two thousand/i, /B ?12/i, /priya/i],
  lastLineAtSec: 14.5,
};

function costOf(results) {
  const costs = results.map((r) => r.structuredContent?.cost_usd);
  return costs.includes(undefined)
    ? "unknown"
    : costs.reduce((sum, cost) => sum + cost, 0).toFixed(4);
}

function textOf(result) {
  const text = result.content[0].text;
  if (result.isError) throw new Error(text);
  return text;
}

async function briefErrors(model, fps) {
  const results = await Promise.all(
    videos.map(({ file }) =>
      handleAnalyzeVideo({
        video: media(file),
        prompt: FIND_ERROR,
        temperature: 0,
        model,
        fps,
      }),
    ),
  );
  const offBy = results.flatMap((result, i) => {
    const answer = JSON.parse(textOf(result).match(/\{[\s\S]*\}/)?.[0] ?? "{}");
    const { code, shownAtSec } = videos[i];
    return String(answer.error).includes(code)
      ? [Math.abs(answer.at_sec - shownAtSec)]
      : [];
  });
  return {
    test: `brief errors, ${fps} fps`,
    model,
    score: `${offBy.length}/${videos.length}`,
    "off by at most (s)": offBy.length ? Math.max(...offBy).toFixed(2) : "",
    "cost ($)": costOf(results),
  };
}

async function meeting(model) {
  const result = await handleAnalyzeAudio({
    audio: media("meeting.mp3"),
    temperature: 0,
    model,
  });
  const text = textOf(result);
  const times = [...text.matchAll(/\[(\d+):(\d+)\]/g)].map(
    ([, min, sec]) => Number(min) * 60 + Number(sec),
  );
  const checks = [
    ...MEETING.facts.map((fact) => fact.test(text)),
    /speaker 1/i.test(text) && /speaker 2/i.test(text),
    Math.abs(Math.max(...times) - MEETING.lastLineAtSec) <= 2,
  ];
  return {
    test: "meeting transcript",
    model,
    score: `${checks.filter(Boolean).length}/${checks.length}`,
    "off by at most (s)": "",
    "cost ($)": costOf([result]),
  };
}

const rows = await Promise.all(
  models.flatMap((model) => [
    briefErrors(model, 1),
    briefErrors(model, 5),
    meeting(model),
  ]),
);
console.table(rows);
