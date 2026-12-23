"""Turns a recording from record_demo.py into the README's GIF: played a little faster, the slow
parts more, with a camera that zooms in where there is something to read.

    python3 tests/ui/make_demo_gif.py /tmp/agentcode-demo ../docs/demo.gif
"""

import bisect
import json
import os
import subprocess
import sys

from PIL import Image

SOURCE = sys.argv[1] if len(sys.argv) > 1 else "/tmp/agentcode-demo"
TARGET = sys.argv[2] if len(sys.argv) > 2 else os.path.join(SOURCE, "demo.gif")
FPS = 15
OUT_WIDTH = 1000
COLORS = 176

data = json.load(open(os.path.join(SOURCE, "timeline.json")))
WIDTH, HEIGHT = data["width"], data["height"]
OUT_HEIGHT = round(OUT_WIDTH * HEIGHT / WIDTH / 2) * 2
frames = data["frames"]
frame_times = [frame["t"] for frame in frames]
marks = {}
for entry in data["timeline"]:
    marks[entry["name"]] = entry


def t(name, offset=0.0):
    return marks[name]["t"] + offset


def center(name):
    x, y, width, height = marks[name]["box"]
    return (x + width / 2, y + height / 2)


# The whole demo is played a little faster than it was recorded, and some parts more.
SPEED = 1.3
FAST = [
    (t("message:start"), t("message:end"), 2.0),
    (t("accept", 0.5), t("lead-done"), 2.6),
]

# The camera: zoom in on (x, y) between in_from and in_to, stay, zoom back out between out_from and out_to.
SHOTS = [
    {"at": (marks["lead"]["box"][0] + 330, marks["lead"]["box"][1] + 190), "zoom": 1.42, "in": (t("message:approach"), t("message", 0.1)), "out": (t("fix:approach", -0.5), t("fix:approach", 0.3))},
    {"at": center("merge-dialog"), "zoom": 1.4, "in": (t("merge", 0.1), t("merge-dialog", 0.2)), "out": (t("merge-confirm", 0.2), t("merge-confirm", 0.75))},
    {"at": center("board-done"), "zoom": 1.45, "in": (t("board", 0.4), t("board-done", 0.4)), "out": (t("tree-again:approach", -0.1), t("tree-again", 0.1))},
]


def ease(value):
    value = min(1.0, max(0.0, value))
    return value * value * value * (value * (value * 6 - 15) + 10)


def camera(time):
    """Zoom and the centre of the view at a moment of the recording."""
    for shot in SHOTS:
        (in_from, in_to), (out_from, out_to) = shot["in"], shot["out"]
        if in_from <= time <= out_to:
            amount = ease((time - in_from) / (in_to - in_from)) if time < out_from else 1 - ease((time - out_from) / (out_to - out_from))
            zoom = 1 + (shot["zoom"] - 1) * amount
            x = WIDTH / 2 + (shot["at"][0] - WIDTH / 2) * amount
            y = HEIGHT / 2 + (shot["at"][1] - HEIGHT / 2) * amount
            return zoom, x, y
    return 1.0, WIDTH / 2, HEIGHT / 2


def source_times():
    """Moments of the recording, one per frame of the GIF, with the fast parts sped up."""
    time, end = t("start"), t("end")
    while time <= end:
        yield time
        speed = next((factor for start, stop, factor in FAST if start <= time < stop), SPEED)
        time += speed / FPS


def render(time, cache={}):
    index = max(0, bisect.bisect_right(frame_times, time) - 1)
    if cache.get("index") != index:
        cache["index"], cache["image"] = index, Image.open(os.path.join(SOURCE, "frames", frames[index]["file"])).convert("RGB")
    zoom, x, y = camera(time)
    width, height = WIDTH / zoom, HEIGHT / zoom
    left = min(max(x - width / 2, 0), WIDTH - width)
    top = min(max(y - height / 2, 0), HEIGHT - height)
    return cache["image"].resize((OUT_WIDTH, OUT_HEIGHT), Image.LANCZOS, box=(left, top, left + width, top + height))


def main():
    times = list(source_times())
    # One palette for the whole GIF; only the part of each frame that changed is stored.
    palette = f"split[a][b];[a]palettegen=max_colors={COLORS}:stats_mode=diff[p];[b][p]paletteuse=dither=bayer:bayer_scale=5:diff_mode=rectangle"
    encode = subprocess.Popen(["ffmpeg", "-v", "error", "-y", "-f", "rawvideo", "-pix_fmt", "rgb24", "-s", f"{OUT_WIDTH}x{OUT_HEIGHT}", "-r", str(FPS), "-i", "-",
                               "-vf", palette, "-loop", "0", TARGET], stdin=subprocess.PIPE)
    for time in times:
        encode.stdin.write(render(time).tobytes())
    encode.stdin.close()
    if encode.wait() != 0:
        sys.exit("ffmpeg failed")
    print(f"{TARGET}: {len(times)} frames, {len(times) / FPS:.1f} s, {os.path.getsize(TARGET) / 1e6:.1f} MB")


if __name__ == "__main__":
    main()
