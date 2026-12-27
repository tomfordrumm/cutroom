"""Sample the composited presenter, including the actual frames of masked joins."""
import json
import sys
import cv2
import numpy as np
from eyes import eye_line

def main(model, folder, groups, sheets="presenter-sheet"):
    cv2.setNumThreads(1)
    detector = None
    samples = {}
    for index, ids in enumerate(groups):
        images, points = [], []
        for n in ids:
            im = cv2.imread(f"{folder}/presenter-{n}.png")
            h, w = im.shape[:2]
            if detector is None:
                scale = min(1, 960 / max(h, w))
                size = (round(w * scale), round(h * scale))
                detector = cv2.FaceDetectorYN.create(model, "", size, 0.6, 0.3, 20)
            images.append(im)
            if n not in samples:
                samples[n] = eye_line(detector, im, *size)
            sample = samples[n]
            if "box" in sample:
                points.append([sample["x"] * w, sample["y"] * h, sample["box"][3] * h])
        # Use the same crop for the entire strip so scale jumps stay visible.
        x, y, height = np.median(points, axis=0) if points else (w/2, h/2, max(h,w))
        side = min(min(w, h), max(1, round(2.6 * height)))
        x = max(0, min(w - side, round(x - side/2)))
        y = max(0, min(h - side, round(y - side/2)))
        tiles = []
        for n, im in zip(ids, images):
            tile = cv2.resize(im[y:y+side, x:x+side], (240,240))
            tile = cv2.copyMakeBorder(tile, 25, 0, 2, 2, cv2.BORDER_CONSTANT)
            cv2.putText(tile, str(n), (8,18), cv2.FONT_HERSHEY_SIMPLEX, .5, (255,255,255), 1, cv2.LINE_AA)
            tiles.append(tile)
        if not cv2.imwrite(f"{folder}/{sheets}-{index}.jpg", np.hstack(tiles)):
            raise ValueError("Cannot write presenter sheet")
    print(json.dumps(samples))

if __name__ == "__main__":
    main(sys.argv[1], sys.argv[2], json.loads(sys.argv[3]), *sys.argv[4:5])
