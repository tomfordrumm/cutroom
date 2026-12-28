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
    return phone, dict(edges=round(ink, 5), spread=round(float(phone.std()), 2), fineLines=int(lines), edgeLines=edge_lines(image) if ink < .1 else 0)


def main():
    directory = sys.argv[1]
    result = []
    for arg in sys.argv[2:]:
        index = int(arg)
        paths = [os.path.join(directory, f"scene-{3*index+j:03d}.png") for j in (1, 2, 3)]
        data = [sample(p) for p in paths]
        changes = [round(float(np.mean(cv2.absdiff(a[0], b[0]) > 18)), 4) for a,b in zip(data, data[1:])]
        result.append(dict(samples=[d[1] for d in data], changes=changes))
    print(json.dumps(result))


if __name__ == "__main__":
    main()
