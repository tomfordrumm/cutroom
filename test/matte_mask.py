"""Model-independent regression fixtures for the alpha support filter."""
import unittest
from types import SimpleNamespace
from unittest.mock import MagicMock, patch

import numpy as np

from tools import matte
from tools.matte import MatteBudget, inference_size, suppress_trails


class MatteWork(unittest.TestCase):
    def test_inset_only_changes_full_modnet_when_there_is_room(self):
        size = inference_size
        self.assertEqual(size(720, 1280, "modnet", "full", False), (512, 928))
        self.assertEqual(size(360, 640, "modnet", "full", False), (512, 928))
        self.assertEqual(size(360, 640, "modnet", "full", True), (352, 640))
        self.assertEqual(size(270, 480, "modnet", "full", True), (320, 576))
        self.assertEqual(size(540, 960, "modnet", "full", True), (512, 928))
        for engine, quality in [("modnet", "draft"), ("rvm", "full"), ("rvm", "draft")]:
            self.assertEqual(size(360, 640, engine, quality, True), size(360, 640, engine, quality, False))

    def test_stop_only_after_two_sustained_overruns(self):
        budget = MatteBudget(1518, 1800, 0)
        self.assertFalse(budget.overrun(3, 10))
        self.assertFalse(budget.overrun(18, 40))
        self.assertFalse(budget.overrun(28, 60))
        self.assertTrue(budget.overrun(33, 70))

    def test_transient_contention_and_near_complete_work_are_allowed(self):
        budget = MatteBudget(1518, 1800, 0)
        for done, elapsed in [(3, 5), (18, 35), (70, 65), (85, 95), (125, 125), (1490, 1799)]:
            self.assertFalse(budget.overrun(done, elapsed))

    def test_slow_pairs_do_not_double_count_a_single_stall(self):
        for speeds in ([4, 50, 4, 4], [50, 4, 4, 4], [4, 11, 4, 11]):
            with self.subTest(speeds=speeds):
                budget = MatteBudget(226, 1800, 0)
                now = 12
                self.assertFalse(budget.overrun(3, now))
                for n, seconds in enumerate(speeds, start=1):
                    now += seconds * 10
                    self.assertFalse(budget.overrun(3 + 10 * n, now))

    def test_full_size_loop_aborts_both_codecs_on_overrun_or_lost_owner(self):
        args = SimpleNamespace(quality="full", width=720, height=1280, frames=226, budget=1800,
                               start=0, fps=30, engine="modnet", inset=False, source="s", output="v", mask="m")
        # 3 warm-up frames, then alternating 10-frame bursts. No codecs,
        # inference, real clock or full-size arrays in this test.
        times = [0]
        for seconds in [4] * 3 + ([4] * 10 + [24] * 10) * 2:
            times.append(times[-1] + seconds)
        for owner, expected, message in [([17] * 44, 43, "43/226"), ([17] * 6 + [1], 5, "родительский")]:
            with self.subTest(expected=expected), patch.object(matte, "Portrait") as model, \
                    patch.object(matte, "np"), patch.object(matte, "cv2"), patch.object(matte, "time") as clock, \
                    patch.object(matte.os, "getppid", side_effect=owner), patch.object(matte.sp, "Popen") as popen:
                dec, enc = MagicMock(), MagicMock()
                popen.side_effect = [dec, enc]
                dec.stdout.read.return_value.__len__.return_value = args.width * args.height * 3
                dec.poll.return_value = enc.poll.return_value = None
                clock.monotonic.side_effect = times
                model.return_value.frame.return_value = (None, SimpleNamespace(mean=lambda: 120))
                with self.assertRaisesRegex(SystemExit, message):
                    matte.run(args)
                self.assertEqual(enc.stdin.write.call_count, expected)
                for codec in (dec, enc):
                    codec.kill.assert_called_once()
                    codec.wait.assert_called_once()


class MatteSupport(unittest.TestCase):
    def test_islands_and_fine_detail(self):
        for h, w in [(928, 512), (512, 288)]:
            with self.subTest(shape=(h, w)):
                a = np.zeros((h, w), np.float32)
                a[80:360, 60:180] = 1  # main silhouette
                a[140:149, 220:234] = 0.94  # detached, high-confidence chair fragment
                a[201:208, 213:222] = 0.72  # a leaf next to the head
                a[90:93, 57:60] = 0.32  # soft hair next to the main silhouette
                a[225:231, 180:208] = 0.91  # attached finger
                a[290:294, 219:238] = 0.89  # narrow detached fingertip
                a[390:399, :10] = 0.91  # a hand entering from the frame edge
                b = suppress_trails(a)
                self.assertEqual(b[140:149, 220:234].max(), 0)
                self.assertEqual(b[201:208, 213:222].max(), 0)
                self.assertGreater(b[91, 58], 0.2)
                for y, x in [(229, 205), (292, 228), (396, 4), (203, 140)]:
                    self.assertAlmostEqual(b[y, x], a[y, x])

    def test_disconnected_large_subject_and_empty_mask(self):
        a = np.zeros((512, 288), np.float32)
        self.assertFalse(suppress_trails(a).any())
        a[80:360, 60:180] = 1
        a[390:450, 200:260] = 1
        np.testing.assert_array_equal(suppress_trails(a), a)
