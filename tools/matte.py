"""Stream a local shot into a straight-alpha VP9 clip and a matching inspection mask."""
import argparse
import json
import os
import signal
import subprocess as sp
import time
from contextlib import contextmanager

import cv2
import numpy as np
import onnxruntime as ort


def tensor(rgb):
    return rgb.transpose(2, 0, 1)[None]


def stabilize(current, previous, rgb, prior_rgb):
    # Stable pixels can keep history even through abrupt model errors.
    # Moving boundaries must refresh immediately, including low contrast
    # pixels beside motion. A neighbourhood gate protects fast fingers.
    delta = cv2.absdiff(rgb, prior_rgb).max(axis=2)
    motion = np.maximum(delta, cv2.blur(delta, (7, 7))).astype(np.float32)
    stable = np.clip((22 - motion) / 18, 0, 1)
    return current + (previous - current) * (0.84 * stable)


def suppress_trails(alpha):
    # A low-confidence trace can linger in a newly revealed static area.
    # Preserve the soft hair fringe only near a confident foreground core.
    core = np.uint8(alpha > 0.52)
    core = cv2.morphologyEx(core, cv2.MORPH_OPEN, np.ones((3, 3), np.uint8))
    # A chair corner or a leaf can also have high confidence. Exclude
    # compact, detached specks from the support map only. Keep elongated
    # pieces and anything entering the frame (hands). The soft fringe below
    # still recovers fine strands and fingers close to a larger component.
    count, labels, stats, _ = cv2.connectedComponentsWithStats(core)
    if count > 2:
        x, y, w, h, area = stats.T
        height, width = core.shape
        near_border = (x <= 1) | (y <= 1) | (x + w >= width - 1) | (y + h >= height - 1)
        keep = (area >= core.size * 0.0015) | (np.maximum(w, h) >= max(height, width) * 0.05)
        keep |= near_border | (np.maximum(w, h) >= 3 * np.minimum(w, h))
        keep[0] = False
        core = np.uint8(keep[labels])
    fringe = cv2.dilate(core, np.ones((11, 11), np.uint8))
    return np.minimum(alpha, cv2.blur(fringe.astype(np.float32), (9, 9)))


def clean_edges(rgb, alpha):
    # Approximate edge foreground with neighbours confidently inside the
    # subject. This reduces the old wall colour showing through fine hair.
    weight = np.maximum(0, alpha - 0.78)
    avg = cv2.blur(weight, (15, 15))
    edge = (alpha > 0) & (alpha < 0.995) & (avg > 0.001)
    colour = cv2.blur(rgb * weight[:, :, None], (15, 15))[edge] / avg[edge, None]
    amount = np.minimum(1, avg[edge] / 0.012) * np.minimum(1, (1 - alpha[edge]) * 1.35)
    result = rgb.copy()
    result[edge] = np.clip(rgb[edge] + amount[:, None] * (colour - rgb[edge]), 0, 255)
    return result


def guided(alpha, rgb):
    # Local linear fit to luma. Restrict it to uncertain edges so shirt and
    # wallpaper texture cannot punch holes in a solid mask.
    guide = cv2.cvtColor(rgb, cv2.COLOR_RGB2GRAY).astype(np.float32) / 255
    mean = lambda x: cv2.blur(x, (7, 7))
    g = mean(guide)
    a = mean(alpha)
    slope = (mean(guide * alpha) - g * a) / (mean(guide * guide) - g * g + 0.002)
    detail = mean(slope) * guide + mean(a - slope * g)
    return np.clip(alpha + (detail - alpha) * (3 * alpha * (1 - alpha)), 0, 1)


def inference_size(w, h, engine, quality, inset):
    side = 256 if engine == "rvm" else 928 if quality == "full" else 512
    if inset and engine == "modnet" and quality == "full":
        # Preserve small contours at a minimum 576px. Do not upscale an inset
        # all the way to the close-up preset. MODNet uses a stride of 32.
        side = min(side, max(576, ((max(w, h) + 31) // 32) * 32))
    return tuple(max(64, round(n * side / max(w, h) / 32) * 32) for n in (w, h))


class MatteBudget:
    """Skip warm-up, then require two consecutive slow windows before stopping."""

    def __init__(self, frames, seconds, started):
        self.frames = frames
        self.deadline = started + seconds
        self.last = None
        self.slow = False
        self.pair_start = None
        self.slow_pair = False

    def overrun(self, done, now):
        if done < 3 or self.frames - done < 30:
            return False
        if self.last is None:
            self.last = (done, now)
            return False
        count, start = self.last
        if now - start < 30 or done - count < 10:
            return False
        self.last = (done, now)

        def too_slow(first, since):
            remaining = (self.frames - done) * (now - since) / (done - first)
            return remaining > 1.3 * (self.deadline - now)

        slow = too_slow(count, start)
        stop = slow and self.slow
        self.slow = slow
        # Alternating contention can reset every other sample. Check the same
        # forecast on disjoint pairs, so one stall cannot count twice.
        if self.pair_start is None:
            self.pair_start = (count, start)
        else:
            slow_pair = too_slow(*self.pair_start)
            stop = stop or (slow_pair and self.slow_pair)
            self.slow_pair = slow_pair
            self.pair_start = None
        return stop


class Portrait:
    def __init__(self, args):
        opts = ort.SessionOptions()
        opts.add_session_config_entry("session.intra_op.allow_spinning", "0")
        opts.intra_op_num_threads = 6
        opts.inter_op_num_threads = 1
        self.model = ort.InferenceSession(args.model, opts, providers=["CPUExecutionProvider"])
        self.args = args
        self.prior_rgb = None
        self.resets = 0

    def frame(self, rgb):
        h, w = rgb.shape[:2]
        full = self.args.quality == "full"
        rvm = self.args.engine == "rvm"
        size = inference_size(w, h, self.args.engine, self.args.quality, self.args.inset)
        small = cv2.resize(rgb, size, interpolation=cv2.INTER_AREA)
        reset = self.prior_rgb is None
        if not reset and cv2.absdiff(small, self.prior_rgb).mean() > 45:
            self.resets += 1
            reset = True

        if rvm:
            if reset:
                self.state = [np.zeros((1, 1, 1, 1), np.float32)] * 4
            ratio = min(1.0, (480 if full else 288) / max(w, h))
            inputs = {"src": tensor(rgb.astype(np.float32) / 255),
                      "downsample_ratio": np.array([ratio], np.float32)}
            inputs.update({f"r{i+1}i": x for i, x in enumerate(self.state)})
            fg, pha, *self.state = self.model.run(None, inputs)
            alpha = pha[0, 0]
            rgb = np.uint8(np.clip(fg[0].transpose(1, 2, 0) * 255, 0, 255))
        else:
            x = tensor(small.astype(np.float32) / 127.5 - 1)
            alpha = self.model.run(None, {"input": x})[0][0, 0]
            if not reset:
                alpha = stabilize(alpha, self.previous, small, self.prior_rgb)
            alpha = suppress_trails(alpha)
            self.previous = alpha
            alpha = cv2.resize(alpha, (w, h), interpolation=cv2.INTER_LINEAR)
            if full:
                alpha = guided(alpha, rgb)
                rgb = clean_edges(rgb, alpha)
        self.prior_rgb = small
        return rgb, np.uint8(np.clip(alpha * 255 + 0.5, 0, 255))


@contextmanager
def process(args, **opts):
    proc = sp.Popen(["ffmpeg", "-nostdin", "-loglevel", "error", "-filter_threads", "2",
                     "-threads", "2", *args], **opts)
    try:
        yield proc
        if proc.stdin:
            proc.stdin.close()
        if proc.wait():
            raise RuntimeError("FFmpeg failed during matting")
    finally:
        if proc.poll() is None:
            proc.kill()
            proc.wait()


def run(args):
    owner = os.getppid()
    budget = MatteBudget(args.frames, args.budget, time.monotonic()) if args.budget else None
    cv2.setNumThreads(1)
    portrait = Portrait(args)
    w, h = args.width, args.height
    decoder = ["-protocol_whitelist", "file,pipe", "-ss", str(args.start), "-i", args.source,
               "-map", "0:v:0", "-an", "-vf", f"fps={args.fps},scale={w}:{h}:flags=lanczos",
               "-frames:v", str(args.frames), "-pix_fmt", "rgb24", "-f", "rawvideo", "pipe:1"]
    encoder = ["-f", "rawvideo", "-pixel_format", "rgba", "-video_size", f"{w}x{h}",
               "-framerate", str(args.fps), "-i", "pipe:0",
               "-map", "0:v", "-c:v", "libvpx-vp9", "-pix_fmt", "yuva420p", "-crf", "13",
               "-b:v", "0", "-auto-alt-ref", "0", "-row-mt", "1", "-threads", "3",
               "-deadline", "realtime", "-cpu-used", "5", "-lag-in-frames", "0", args.output,
               "-map", "0:v", "-vf", "alphaextract", "-c:v", "libx264", "-threads", "2",
               "-pix_fmt", "yuv420p", "-preset", "superfast", "-crf", "8", args.mask]
    coverage = []
    rgba = np.empty((h, w, 4), dtype=np.uint8)
    with process(decoder, stdout=sp.PIPE) as dec, process(encoder, stdin=sp.PIPE) as enc:
        for index in range(args.frames):
            # A cancelled CLI may disappear without signalling its subprocess.
            if budget and os.getppid() != owner:
                raise SystemExit("Расчёт маски остановлен: родительский процесс завершён.")
            data = dec.stdout.read(w * h * 3)
            if len(data) != w * h * 3:
                raise RuntimeError(f"Short source: decoded {index} of {args.frames} frames")
            rgb, alpha = portrait.frame(np.frombuffer(data, np.uint8).reshape(h, w, 3))
            coverage.append(float(alpha.mean() / 255))
            rgba[:, :, :3] = rgb
            rgba[:, :, 3] = alpha
            enc.stdin.write(rgba)
            if budget and budget.overrun(index + 1, time.monotonic()):
                raise SystemExit(f"Маска {w}×{h}: готово {index+1}/{args.frames} кадров. "
                                 f"При текущей скорости не хватит {args.budget} с. Сократи интервал "
                                 "или повтори без параллельной нагрузки. Для маленького окна см. guide/matting.md.")
    print(json.dumps({"engine": args.engine, "quality": args.quality, "width": w, "height": h,
                      "inset": args.inset, "resets": portrait.resets,
                      "modnetInput": list(portrait.prior_rgb.shape[:2][::-1]) if args.engine == "modnet" else None,
                      "minCoverage": min(coverage), "maxCoverage": max(coverage),
                      "meanCoverage": sum(coverage) / len(coverage)}))


if __name__ == "__main__":
    def terminate(*_):
        raise SystemExit(143)

    signal.signal(signal.SIGTERM, terminate)
    parser = argparse.ArgumentParser()
    for arg in ("source", "model", "output", "mask", "engine", "quality"):
        parser.add_argument(arg)
    for arg in ("start", "fps"):
        parser.add_argument(arg, type=float)
    for arg in ("width", "height", "frames"):
        parser.add_argument(arg, type=int)
    parser.add_argument("--inset", action="store_true")
    parser.add_argument("--budget", type=int)
    run(parser.parse_args())
