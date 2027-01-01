"""Makes the screen recordings in evals/media and their answers in evals/videos.json.

Each one shows an error for 0.2 seconds. Needs Pillow and ffmpeg:
  uv run --with pillow python evals/make_videos.py <path to ffmpeg>
"""
import json
import pathlib
import random
import subprocess
import sys

from PIL import Image, ImageDraw, ImageFont

HERE = pathlib.Path(__file__).parent
FPS, SECONDS, SIZE = 30, 15, (854, 480)
MESSAGES = [
    "token expired", "disk is full", "no such user", "card declined",
    "file is locked", "wrong region", "quota reached", "invalid date",
]


def font(size):
    return ImageFont.truetype("arial.ttf", size)


def frame(t, shown_at, text):
    image = Image.new("RGB", SIZE, "#f4f5f7")
    draw = ImageDraw.Draw(image)
    draw.rectangle((0, 0, SIZE[0], 54), fill="#22304a")
    draw.text((20, 13), "Acme Console", font=font(24), fill="white")
    draw.text((50, 90), "Dashboard" if t < 2 else "Settings", font=font(36), fill="#111")
    if t >= 2:
        draw.rounded_rectangle((50, 230, 200, 285), 10, fill="#2f6fed")
        draw.text((94, 242), "Save", font=font(26), fill="white")
    if shown_at <= t < shown_at + 0.2:
        draw.rectangle((360, 340, 834, 410), fill="#c62828")
        draw.text((378, 360), text, font=font(26), fill="white")
    elif t >= shown_at + 0.2:
        draw.rectangle((360, 340, 834, 410), fill="#2e7d32")
        draw.text((378, 360), "Saved", font=font(26), fill="white")
    return image.tobytes()


def main(ffmpeg):
    rng = random.Random(7)
    cases = []
    for number, message in enumerate(MESSAGES, 1):
        shown_at = round(rng.uniform(4, 13), 2)
        code = str(rng.randint(1000, 9999))
        name = f"flash-{number}.mp4"
        command = [
            ffmpeg, "-loglevel", "error", "-y", "-f", "rawvideo", "-pix_fmt", "rgb24",
            "-s", f"{SIZE[0]}x{SIZE[1]}", "-r", str(FPS), "-i", "-",
            "-c:v", "libx264", "-crf", "26", "-pix_fmt", "yuv420p", str(HERE / "media" / name),
        ]
        frames = b"".join(
            frame(i / FPS, shown_at, f"Error {code}: {message}") for i in range(SECONDS * FPS)
        )
        subprocess.run(command, input=frames, check=True)
        cases.append({"file": name, "code": code, "shownAtSec": shown_at})
    (HERE / "videos.json").write_text(json.dumps(cases, indent=2) + "\n")


main(sys.argv[1])
