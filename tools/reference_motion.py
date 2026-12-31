"""Measure short coherent tracks and scene changes on the existing 12 Hz Y plane."""
import json
import sys

import cv2
import numpy as np


def coverage(a, b):
    # A subtitle or a hand can change many pixels, but few cells of the frame.
    delta = cv2.absdiff(a[::2, ::2], b[::2, ::2])
    cells = cv2.resize((delta > 20).astype(np.float32), (6, 10), interpolation=cv2.INTER_AREA)
    return float((cells >= .15).mean())


def transitions(frames, cuts):
    # Bracket a sustained change between quieter samples. A return to the
    # original composition (e.g. a flash), a pan or one isolated peak is weak.
    activity = [0.] + [coverage(a, b) for a, b in zip(frames, frames[1:])]
    bursts = []
    i = 1
    while i < len(frames):
        if activity[i] < .3 or i in cuts:
            i += 1
            continue
        start = i - 1
        while i < len(frames) and activity[i] >= .3 and i not in cuts:
            i += 1
        end = i - 1
        if not 2 <= end - start <= 8 or start in cuts or i in cuts:
            continue
        peak = max(range(start + 1, i), key=activity.__getitem__)
        if activity[peak] < .55 or coverage(frames[start], frames[end]) < .5:
            continue
        if coverage(frames[max(0, start-2)], frames[min(len(frames)-1, end+2)]) < .45:
            continue
        bursts.append((activity[peak], dict(start=start, end=end, peak=peak)))
    return sorted((event for _, event in sorted(bursts, key=lambda x: -x[0])[:8]), key=lambda x: x["start"])


def track(frames, cuts):
    """Reuse a feature slot only after ending its previous trajectory."""
    n, h, w = frames.shape
    points = np.zeros((n, 144, 2), np.float32)
    born = np.full(points.shape[1], n)
    ages = np.zeros(points.shape[:2], np.int32)
    for i, current in enumerate(frames):
        if i and i not in cuts:
            slots = np.flatnonzero(born < i)
            if slots.size and np.array_equal(frames[i-1], current):
                points[i, slots] = points[i-1, slots]
            elif slots.size:
                p = points[i-1, slots]
                options = dict(winSize=(15, 15), maxLevel=2)
                q, good, err = cv2.calcOpticalFlowPyrLK(frames[i-1], current, p, None, **options)
                back, ok, _ = cv2.calcOpticalFlowPyrLK(current, frames[i-1], q, None, **options)
                keep = ((good & ok).ravel() > 0) & (err.ravel() < 23)
                keep &= (np.linalg.norm(back - p, axis=1) < 1) & ((q >= 1) & (q < (w-1, h-1))).all(axis=1)
                points[i, slots[keep]] = q[keep]
                born[slots[~keep]] = n
        else:
            born.fill(n)
        empty = np.flatnonzero(born == n)
        if empty.size:
            mask = np.full_like(current, 255)
            x, y = points[i, born < i].round().astype(int).T
            mask[y, x] = 0
            extra = cv2.goodFeaturesToTrack(current, len(empty), .015, 5, mask=cv2.erode(mask, np.ones((9, 9), np.uint8)))
            if extra is not None:
                slots = empty[:len(extra)]
                points[i, slots] = extra[:, 0]
                born[slots] = i
        ages[i] = i - born
    return points, ages


def measure(path, size, start):
    # Fit one similarity transform per sample to the SAME support points.
    # Complex multiplication represents simultaneous rotation and scaling.
    centers = path.mean(axis=1)
    centered = path - centers[:, None]
    z = centered[:, :, 0] + 1j * centered[:, :, 1]
    spread = np.ptp(path[0], axis=0)
    if np.linalg.norm(spread) < 14 or min(spread) < 5:
        return
    fit = (z * z[0].conj()).sum(axis=1) / (abs(z[0])**2).sum()
    if np.max(np.mean(abs(z - fit[:, None] * z[0]), axis=1)) > 1.25 or max(abs(np.angle(fit))) > .3:
        return
    scale = abs(fit)
    travel = np.linalg.norm(centers[-1] - centers[0])
    zoom = abs(scale[-1] - 1)
    # Tiny clusters yield unreliable scale. Four isolated corners can
    # suffice for a simple tile, but not a thin stripe of repeating text.
    if path.shape[1] < 6 and min(spread) < 18:
        return
    scalable = zoom >= .1 and np.linalg.norm(spread) >= 24 and min(spread) >= 12
    if not scalable and travel < max(7, min(size)*.045):
        return
    speed = np.sqrt(np.mean(np.sum(np.diff(path, axis=0)**2, axis=2), axis=1))
    distance = np.sqrt(np.mean(np.sum((path[-1] - path[0])**2, axis=1)))
    if min(speed) < .65 or distance < speed.sum() * .82:
        return
    steps = len(speed)
    mid = steps // 2
    event = dict(start=start, end=start+steps,
                 xy=np.rint(centers[[0, mid, -1]] / size * 100).astype(int).tolist(),
                 points=path.shape[1])
    if scalable:
        event["scale"] = [round(float(scale[k]), 2) for k in (mid, steps)]
    if steps >= 3:
        # Share of the path in equal TIME thirds, including partial samples.
        marks = np.interp(np.linspace(0, steps, 4), np.arange(steps+1), np.r_[0, speed.cumsum()])
        event["thirds"] = np.diff(np.rint(marks / marks[-1] * 100)).astype(int).tolist()
    if min(spread / size) > .53:
        event["wide"] = True
    score = float(distance) * min(2, np.sqrt(path.shape[1] / 5)) * (1.3 if "scale" in event else 1)
    return score, event


def actions(frames, cuts):
    n, h, w = frames.shape
    points, ages = track(frames, cuts)
    candidates = []
    active = np.linalg.norm(np.diff(points, axis=0), axis=2) > .45
    for end in range(2, n):
        if active[end-1].sum() < 4:
            continue
        for steps in range(2, min(end, 18)+1):
            start = end - steps
            slots = np.flatnonzero(ages[end] >= steps)
            if len(slots) < 4:
                break
            a, b = points[start, slots], points[end, slots]
            moving = active[start, slots] & active[end-1, slots] & (np.linalg.norm(b-a, axis=1) >= 3)
            if moving.sum() < 4:
                continue
            slots = slots[moving]
            # Stationary background excluded. RANSAC tolerates another object
            # moving independently, then check every intermediate sample.
            model, mask = cv2.estimateAffinePartial2D(a[moving], b[moving], ransacReprojThreshold=1.5, maxIters=64)
            if model is None or mask.sum() < 4:
                continue
            slots = slots[mask.ravel() > 0]
            result = measure(points[start:end+1, slots], (w, h), start)
            if result:
                candidates.append((*result, slots))
    chosen = []
    for _, event, slots in sorted(candidates, key=lambda x: -x[0]):
        if any(event["start"] < e["end"] and event["end"] > e["start"] for e in chosen):
            continue
        start, end = event["start"], event["end"]
        # Repeated rows can fool even bidirectional flow. Require visible
        # disappearance at the origin AND arrival at the destination.
        delta = cv2.blur(cv2.absdiff(frames[start], frames[end]), (7, 7))
        x, y = points[[start, end]][:, slots].round().astype(int).transpose(2, 0, 1)
        if min((delta[y, x] >= 10).mean(axis=1)) < .55:
            continue
        for k in range(1, min(n-end, 13)):
            still = np.linalg.norm(points[end+k, slots] - points[end, slots], axis=1) < 1.5
            if (still & (ages[end+k, slots] >= k)).mean() < .7:
                break
            if k >= 2:
                event["hold"] = k
        chosen.append(event)
        if len(chosen) == 10:
            break
    return sorted(chosen, key=lambda e: e["start"])


def analyze(frames, peaks):
    cuts = {i for i in peaks if coverage(frames[max(0, i-2)], frames[min(len(frames)-1, i+1)]) >= .45}
    moves = actions(frames, cuts)
    changes = transitions(frames, cuts)
    changes = [e for e in changes if not any(m.get("wide") and m["start"] < e["end"] and m["end"] > e["start"] for m in moves)]
    return dict(actions=moves, transitions=changes, cuts=sorted(cuts))


if __name__ == "__main__":
    cv2.setNumThreads(1)
    width, height = map(int, sys.argv[1:3])
    raw = np.memmap("frames.yuv", mode="r", dtype=np.uint8)
    gray = raw.reshape(-1, height * 3 // 2, width)[:, :height]
    print(json.dumps(analyze(gray, json.loads(sys.argv[3])), allow_nan=False))
