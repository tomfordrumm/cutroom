"""Recognize high-contrast cuts shared by the sample and the rendered edit."""
import json
from pathlib import Path

import cv2
import numpy as np


def grid(gray):
    return cv2.resize(gray, (3, 6), interpolation=cv2.INTER_AREA).astype(float)


def read_steps(folder):
    # A change peak alone might be a camera move. Require consecutive samples.
    try:
        folder = Path(folder)
        layout = json.loads((folder / "geometry.json").read_text())
        motion = json.loads((folder / "motion.json").read_text())
        sheet = cv2.imread(str(folder / "sheet.jpg"), cv2.IMREAD_GRAYSCALE)
        if sheet is None or layout["duration"] != motion["duration"]:
            return []
        steps = []
        last = None
        for frame, sample in zip(layout["frames"], motion["frames"]):
            t, x, y, w, h = (frame[k] for k in ("t", "x", "y", "w", "h"))
            if t != sample["t"] or min(x, y) < 0 or min(w, h) <= 0 or x+w > sheet.shape[1] or y+h > sheet.shape[0]:
                return []
            current = grid(sheet[y:y+h, x:x+w])
            if (last is not None and 0 < t - previous <= 0.09 and
                    t in motion["cuts"] and sample["change"] >= 0.25 and
                    abs(current.mean() - last.mean()) >= 60):
                steps.append((t / motion["duration"], t, last, current))
            last, previous = current, t
        return steps
    except (OSError, KeyError, TypeError, ValueError, ZeroDivisionError, cv2.error):
        return []


def take_step(steps, fraction, before, after):
    # One sample cut can explain at most one join. Check direction, timing
    # and coarse composition on BOTH sides, not just average contrast.
    a, b = grid(before), grid(after)
    for step in sorted(steps, key=lambda s: abs(s[0] - fraction)):
        pos, t, left, right = step
        if abs(pos - fraction) > 0.05:
            break
        if ((b.mean() - a.mean()) * np.sign(right.mean() - left.mean()) >= 60
                and max(np.abs(a - left).mean(), np.abs(b - right).mean()) <= 45):
            steps.remove(step)
            return t
    return None
