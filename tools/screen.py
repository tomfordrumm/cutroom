"""Sample the actual composites, including custom layers. No OCR or network."""
import os
import sys
import json
import cv2
import numpy as np

cv2.setNumThreads(1)


def edge_lines(image):
    # Count distinct rows of glyph-sized contours reaching the physical edge.
    # Require nearby letter-like neighbours to exclude a window border or rule.
    h, w = image.shape
    gray = cv2.resize(image, (360, round(360*h/w)), interpolation=cv2.INTER_AREA)
    edges = cv2.Canny(gray, 48, 112)
    _, _, stats, _ = cv2.connectedComponentsWithStats(edges)
    glyphs = [(int(x), int(y+height/2), int(width)) for x, y, width, height, area in stats[1:]
              if 4 <= height <= 23 and 1 <= width <= 32 and area >= 5]
    lines = []
    for x, y, width in glyphs:
        if x > 2 and x+width < 358:
            continue
        if sum(1 for xx, yy, _ in glyphs if abs(yy-y) <= 5 and 3 < abs(xx-x) < 100) >= 4:
            if all(abs(prev-y)>7 for prev in lines):
                lines.append(y)
    return len(lines)


def faint_lines(phone):
    # Even sharp, high-gradient edges can be faint. Check the actual
    # luminance range around aligned glyph-sized contours.
    soft = cv2.Canny(phone, 12, 32)
    _, _, stats, _ = cv2.connectedComponentsWithStats(soft)
    rows = {}
    for x, y, w, h, area in stats[1:]:
        if not (5 <= h <= 24 and 2 <= w <= 24 and area >= 8):
            continue
        key = (y + h + 2) // 5
        patch = phone[max(0, y-1):y+h+1, max(0, x-1):x+w+1]
        faint = 9 <= int(np.ptp(patch)) <= 40
        rows.setdefault(key, []).append((x, faint))
    return sum(len(row) >= 6 and sum(f for _, f in row) >= len(row)*.75
               and max(row)[0] - min(row)[0] >= 45 for row in rows.values())


def sample(file):
    image = cv2.imread(file, cv2.IMREAD_GRAYSCALE)
    if image is None:
        raise ValueError("unreadable frame")
    h, w = image.shape
    # Inspect the main picture separately from the usual lower captions.
    crop = image[int(h*.08):int(h*.72), int(w*.04):int(w*.96)]
    phone = cv2.resize(crop, (320, round(320*crop.shape[0]/crop.shape[1])), interpolation=cv2.INTER_AREA)
    edges = cv2.Canny(phone, 48, 112)
    ink = float(np.mean(edges > 0))
    # A proxy for tiny glyphs. Textures can trigger it too, so never reject on it.
    _, _, stats, _ = cv2.connectedComponentsWithStats(edges)
    glyphs = [int(y) for x, y, width, height, area in stats[1:]
              if 3 <= height <= 8 and 2 <= width <= 12 and area >= 5]
    lines = sum(v >= 8 for v in np.bincount(np.array(glyphs, dtype=int)//9))
    return phone, dict(edges=round(ink, 5), spread=round(float(phone.std()), 2),
                       fineLines=int(lines), edgeLines=edge_lines(image) if ink < .1 else 0,
                       faintLines=int(faint_lines(phone)) if ink < .06 else 0)


def delta(a, b):
    # A small changed counter on a large uniform canvas can disappear in
    # the global average. Preserve the busiest region as a veto on stasis.
    diff = (cv2.absdiff(a, b) > 18).astype(np.float32)
    local = cv2.resize(diff, (10, 10), interpolation=cv2.INTER_AREA)
    return round(float(diff.mean()), 5), round(float(local.max()), 5)


def main():
    directory = sys.argv[1]
    result = []
    previous = None
    for arg in sys.argv[2:]:
        index = int(arg)
        paths = [os.path.join(directory, f"scene-{3*index+j:03d}.png") for j in (1, 2, 3)]
        data = [sample(p) for p in paths]
        frames = [d[0] for d in data]
        changes, peaks = zip(*(delta(a, b) for a, b in zip(frames, frames[1:])))
        # A pressed button can animate, then leave the viewer at the start.
        # Compare the states on both sides too. Never infer intent from pixels.
        net, peak = delta(frames[0], frames[2])
        row = dict(samples=[d[1] for d in data], changes=changes, peaks=peaks, net=net, netPeak=peak)
        if previous is not None:
            row["previous"], row["previousPeaks"] = zip(*(delta(a, b) for a, b in zip(previous, frames)))
        result.append(row)
        previous = frames
    print(json.dumps(result))


if __name__ == "__main__":
    main()
