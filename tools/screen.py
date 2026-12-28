"""Sample the actual composites, including custom layers. No OCR or network."""
import os
import sys
import json
import cv2
import numpy as np

cv2.setNumThreads(1)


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
    return phone, dict(edges=round(ink, 5), spread=round(float(phone.std()), 2), fineLines=int(lines))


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
