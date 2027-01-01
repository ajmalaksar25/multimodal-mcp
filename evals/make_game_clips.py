"""Cuts 24 clips of real gameplay and puts one bug in 20 of them, at known times.

Save these two openly licensed videos in a folder as kart.mp4 and xonotic.mp4:
  https://archive.org/details/supertuxkart1 (public domain)
  https://archive.org/details/LGRXonotic (CC BY-SA 4.0)
Then, with a font file for the error text:
  python evals/make_game_clips.py <path to ffmpeg> <that folder> <output folder> <font.ttf>
"""
import json
import pathlib
import random
import subprocess
import sys
from concurrent.futures import ThreadPoolExecutor

FFMPEG, SOURCE, OUT, FONT = sys.argv[1:5]
FPS = 30
FIRST_CUT = {"kart": 4, "xonotic": 22}
BUGS = ["clean", "black", "texture", "error", "freeze", "invert"]


def bug_filter(bug, at):
    shown = f"enable='between(t,{at},{at + 0.19:.2f})'"
    font = pathlib.Path(FONT).as_posix().replace(":", "\\:")
    return {
        "clean": "null",
        "black": f"drawbox=c=black:t=fill:{shown}",
        "texture": f"drawbox=x=480:y=250:w=220:h=170:c=magenta:t=fill:{shown}",
        "error": f"drawbox=y=640:h=50:c=black@0.8:t=fill:{shown},"
        f"drawtext=fontfile='{font}':text='NullReferenceException in EnemySpawner'"
        f":x=20:y=652:fontsize=28:fontcolor=red:{shown}",
        "freeze": f"loop=loop=24:size=1:start={round(at * FPS)},setpts=N/{FPS}/TB",
        "invert": f"negate={shown}",
    }[bug]


def make(clip):
    fit = "scale=1280:720:force_original_aspect_ratio=decrease,pad=1280:720:(ow-iw)/2:(oh-ih)/2"
    subprocess.run(
        [FFMPEG, "-loglevel", "error", "-y", "-ss", str(clip["start"]),
         "-i", f"{SOURCE}/{clip['game']}.mp4", "-t", "10", "-an",
         "-vf", f"fps={FPS},{fit},{bug_filter(clip['bug'], clip['at'])}",
         "-c:v", "libx264", "-preset", "veryfast", "-crf", "20",
         "-pix_fmt", "yuv420p", f"{OUT}/{clip['file']}"],
        check=True,
    )


random.seed(7)
clips = [
    {
        "file": f"{game}-{bug}-{i // len(BUGS) + 1}.mp4",
        "game": game,
        "bug": bug,
        "start": first + 12 * i,
        "at": round(random.randint(2, 7) + random.choice([0.3, 0.4, 0.5, 0.6]), 1),
    }
    for game, first in FIRST_CUT.items()
    for i, bug in enumerate(BUGS * 2)
]
with ThreadPoolExecutor(3) as pool:
    list(pool.map(make, clips))
answers = [
    {"file": c["file"], "bug": c["bug"], "atSec": None if c["bug"] == "clean" else c["at"]}
    for c in clips
]
pathlib.Path(OUT, "clips.json").write_text(json.dumps(answers, indent=2) + "\n")
