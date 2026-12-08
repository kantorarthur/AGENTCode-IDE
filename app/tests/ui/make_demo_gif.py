"""Turns a recording from record_demo.py into the README's GIF: a camera that zooms in on each
click and on what is typed, and the slow parts (typing, the agent working) played faster.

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
FPS = 12
OUT_WIDTH = 1000
COLORS = 96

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


# Parts played faster: (from, to, speed).
FAST = [
    (t("name:start"), t("name:end"), 1.6),
    (t("message:start"), t("message:end"), 2.2),
    (t("agent-working", 0.4), t("agent-done"), 1.7),
    (t("task-working", 0.3), t("task-done", -0.2), 1.9),
]

# The camera: zoom in on (x, y) between in_from and in_to, stay, zoom back out between out_from and out_to.
SHOTS = [
    {"at": center("open-project"), "zoom": 1.75, "in": (t("open-project:approach", 0.2), t("open-project", -0.1)), "out": (t("open-project", 0.7), t("open-project", 1.5))},
    {"at": (center("open-src")[0], center("open-file")[1]), "zoom": 1.5, "in": (t("open-src:approach"), t("open-src", -0.1)), "out": (t("open-file", 0.6), t("open-file", 1.3))},
    {"at": center("name:start"), "zoom": 1.55, "in": (t("deploy-dialog"), t("name:start")), "out": (t("name:end", 0.3), t("choose-files:approach", 0.4))},
    {"at": center("scope-dialog"), "zoom": 1.3, "in": (t("scope-dialog"), t("only-chosen:approach", 0.3)), "out": (t("save-scope"), t("save-scope", 0.7))},
    {"at": center("message:start"), "zoom": 1.6, "in": (t("message:approach"), t("message:start")), "out": (t("send", 0.4), t("send", 1.2))},
    {"at": center("give-menu"), "zoom": 1.55, "in": (t("give:approach"), t("give", 0.3)), "out": (t("give-new-agent", 0.4), t("give-new-agent", 1.2))},
    {"at": center("task-done"), "zoom": 1.45, "in": (t("task-done", -1.6), t("task-done", -0.6)), "out": (t("end", 5), t("end", 6))},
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
    time, end = t("welcome", -0.3), t("end")
    while time <= end:
        yield time
        speed = next((factor for start, stop, factor in FAST if start <= time < stop), 1.0)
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
    palette = f"split[a][b];[a]palettegen=max_colors={COLORS}:stats_mode=full[p];[b][p]paletteuse=dither=bayer:bayer_scale=5:diff_mode=rectangle"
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
