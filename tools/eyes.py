"""Read only requested frames from the clean cut. No face identity or image storage."""
import json
import sys
import cv2
import numpy as np


def eye_line(detector, frame, width, height):
    _, found = detector.detect(cv2.resize(frame, (width, height), interpolation=cv2.INTER_AREA))
    valid = []
    for row in ([] if found is None else found):
        if float(row[14]) < 0.75 or not np.isfinite(row).all():
            continue
        x, y, w, h = map(float, row[:4])
        left, right = row[4:6], row[6:8]
        if w < 32 or h < 32 or np.linalg.norm(left - right) < w * 0.18:
            continue
        centre = (left + right) / 2
        if not (x < centre[0] < x+w and y < centre[1] < y+h):
            continue
        valid.append({"x": float(centre[0])/width, "y": float(centre[1])/height,
                      "box": [x/width, y/height, w/width, h/height], "score": float(row[14])})
    if len(valid) != 1:
        return {"skip": "multiple" if valid else "missing"}
    return valid[0]


def run(video, model, frames):
    cap = cv2.VideoCapture(video)
    if not cap.isOpened():
        raise ValueError("Видео склейки недоступно")
    w, h = cap.get(cv2.CAP_PROP_FRAME_WIDTH), cap.get(cv2.CAP_PROP_FRAME_HEIGHT)
    scale = min(1, 960 / max(w, h))
    width, height = round(w * scale), round(h * scale)
    detector = cv2.FaceDetectorYN.create(model, "", (width, height), 0.6, 0.3, 20)
    rows = {}
    index = -1
    for target in sorted(set(frames)):
        if target > index + 90:
            if not cap.set(cv2.CAP_PROP_POS_FRAMES, target):
                raise ValueError("Ошибка перехода к стыку")
            index = round(cap.get(cv2.CAP_PROP_POS_FRAMES)) - 1
        while index < target:
            if not cap.grab():
                raise ValueError("Кадр вне склейки")
            index += 1
        ok, image = cap.retrieve()
        rows[target] = eye_line(detector, image, width, height) if ok else {"skip": "missing"}
    cap.release()
    return rows


if __name__ == "__main__":
    cv2.setNumThreads(1)
    print(json.dumps(run(sys.argv[1], sys.argv[2], json.loads(sys.argv[3]))))
