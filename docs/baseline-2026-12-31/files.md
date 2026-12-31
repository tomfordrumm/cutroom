# Состав базы от 31 декабря 2026

[Обзор](README.md) · [История экспериментов](experiments.md)

Сравнение `v0.2.11` → `baseline/2026-12-31`. 60 изменённых и 96 новых файлов, +10 025 / −525 строк. Каждый файл учтён один раз по основной функции. В общей точке входа могут встречаться правки из нескольких областей. Столбец «Этапы» показывает все коммиты, затронувшие файл. Строки посчитаны по конечной разнице, промежуточные переписывания в них не суммируются.

Для просмотра конкретного файла используйте `git diff v0.2.11 baseline/2026-12-31 -- путь`. Для точного содержимого базы используйте `git show baseline/2026-12-31:путь`. Здесь и далее пути считаются от корня проекта.

## Графика, движение и рендер · 35

| Файл | Статус | Этапы | + | − |
|---|---|---|---:|---:|
| `gfx/src/Main.tsx` | изменён | E1, F1 | 17 | 8 |
| `gfx/src/components/BaseVideo.tsx` | новый | F1 | 31 | 0 |
| `gfx/src/components/Pieces.tsx` | изменён | F1 | 3 | 2 |
| `gfx/src/components/ShaderCut.tsx` | изменён | F1 | 3 | 2 |
| `gfx/src/components/decodedFrame.ts` | новый | F1 | 11 | 0 |
| `gfx/src/components/fullMediaOpacity.ts` | новый | F1 | 15 | 0 |
| `gfx/src/components/media.tsx` | изменён | E1, F1 | 39 | 4 |
| `gfx/src/components/workflow/Records.tsx` | изменён | E1 | 4 | 1 |
| `gfx/src/components/workflow/SendLift.tsx` | новый | E1 | 42 | 0 |
| `gfx/src/components/workflowMotion.ts` | изменён | E1 | 1 | 0 |
| `gfx/src/layout.ts` | изменён | F1 | 1 | 1 |
| `gfx/src/library/ClickCue.tsx` | новый | E1 | 43 | 0 |
| `gfx/src/library/DualGauge.tsx` | новый | E1 | 121 | 0 |
| `gfx/src/library/WordShift.tsx` | новый | E1 | 70 | 0 |
| `gfx/src/library/action-cuts.tsx` | новый | E1 | 48 | 0 |
| `gfx/src/library/cue-timing.js` | новый | E1 | 6 | 0 |
| `gfx/src/library/index.ts` | изменён | E1 | 8 | 0 |
| `gfx/src/library/transitions-more.tsx` | изменён | E1 | 3 | 0 |
| `gfx/src/library/transitions.tsx` | изменён | E1 | 4 | 2 |
| `gfx/src/library/useMeasure.ts` | новый | E1 | 23 | 0 |
| `gfx/src/moves.ts` | изменён | E1, После F1 | 1 | 1 |
| `gfx/src/types.ts` | изменён | E1 | 24 | 0 |
| `instructions/guide/motion.md` | изменён | E1 | 7 | 0 |
| `packs/base/components/ClickCue.tsx` | новый | E1 | 1 | 0 |
| `packs/base/components/WordShift.tsx` | новый | E1 | 1 | 0 |
| `packs/base/instructions/README.md` | изменён | E1 | 1 | 0 |
| `packs/base/pack.json` | изменён | E1 | 4 | 3 |
| `src/graphics.js` | изменён | E1, F1 | 90 | 27 |
| `src/scenes.js` | изменён | E1 | 8 | 2 |
| `src/theme.js` | изменён | E1 | 19 | 0 |
| `src/workflow.js` | изменён | E1 | 2 | 0 |
| `test/base-video.test.js` | новый | F1 | 83 | 0 |
| `test/full-media-opacity.test.js` | новый | F1 | 34 | 0 |
| `test/motion-focus.test.js` | новый | E1 | 52 | 0 |
| `test/send-lift.test.js` | новый | E1 | 13 | 0 |

## Документация · 7

| Файл | Статус | Этапы | + | − |
|---|---|---|---:|---:|
| `README.md` | изменён | После F1 | 1 | 1 |
| `docs/full-review.md` | изменён | После F1 | 38 | 2 |
| `docs/matting.md` | новый | После F1 | 41 | 0 |
| `docs/motion.md` | новый | После F1 | 47 | 0 |
| `docs/semantic-review.md` | новый | Наблюдение | 32 | 0 |
| `docs/taste-learning.md` | новый | После F1 | 67 | 0 |
| `docs/visual-reference.md` | новый | После F1 | 24 | 0 |

## Интерфейс, API и база данных · 11

| Файл | Статус | Этапы | + | − |
|---|---|---|---:|---:|
| `src/db.js` | изменён | E1 | 44 | 24 |
| `src/server.js` | изменён | E1 | 54 | 6 |
| `src/video-actions.js` | изменён | E1 | 19 | 3 |
| `test/comment-region.test.js` | новый | E1 | 57 | 0 |
| `test/db-migrations.test.js` | новый | E1 | 44 | 0 |
| `web/src/components/FrameRegion.tsx` | новый | E1 | 69 | 0 |
| `web/src/components/Timeline.tsx` | изменён | E1 | 25 | 46 |
| `web/src/components/VideoChat.tsx` | изменён | E1 | 13 | 18 |
| `web/src/lib/api.ts` | изменён | E1 | 15 | 5 |
| `web/src/pages/Board.tsx` | изменён | E1 | 117 | 69 |
| `web/src/pages/Video.tsx` | изменён | E1 | 314 | 134 |

## История предпочтений и размер контекста · 12

| Файл | Статус | Этапы | + | − |
|---|---|---|---:|---:|
| `src/editor-context.js` | новый | E1 | 53 | 0 |
| `src/kit-learning.js` | новый | E1 | 157 | 0 |
| `src/motion-learning.js` | новый | E1 | 219 | 0 |
| `src/taste-learning.js` | новый | E1 | 348 | 0 |
| `src/taste-memory.js` | новый | E1 | 142 | 0 |
| `src/transition-feedback.js` | новый | F1 | 22 | 0 |
| `test/editor-context.test.js` | новый | E1 | 136 | 0 |
| `test/kit-learning.test.js` | новый | E1 | 74 | 0 |
| `test/motion-learning.test.js` | новый | E1 | 204 | 0 |
| `test/taste-learning.test.js` | новый | E1 | 245 | 0 |
| `test/taste-memory.test.js` | новый | E1 | 163 | 0 |
| `test/transition-feedback.test.js` | новый | F1 | 46 | 0 |

## Контроль кадра и исправления · 15

| Файл | Статус | Этапы | + | − |
|---|---|---|---:|---:|
| `src/action-frames.js` | новый | E1 | 63 | 0 |
| `src/full-review.js` | изменён | E1 | 91 | 24 |
| `src/fullwidth-text.js` | новый | F1 | 82 | 0 |
| `src/review-key.js` | изменён | E1 | 16 | 4 |
| `src/scene-overview.js` | новый | F1 | 41 | 0 |
| `src/scene-review.js` | изменён | E1 | 21 | 2 |
| `src/screen-signals.js` | новый | E1 | 96 | 0 |
| `src/visual-repair.js` | изменён | E1 | 31 | 27 |
| `test/full-review.test.js` | изменён | E1 | 70 | 1 |
| `test/fullwidth-text.test.js` | новый | F1 | 67 | 0 |
| `test/revision-review.test.js` | изменён | E1 | 39 | 0 |
| `test/scene-overview.test.js` | новый | F1 | 37 | 0 |
| `test/screen-signals.test.js` | новый | E1 | 130 | 0 |
| `tools/screen.py` | изменён | E1 | 39 | 3 |
| `tools/vision.py` | изменён | E1 | 29 | 12 |

## Отделение фона, глубина и фокус · 16

| Файл | Статус | Этапы | + | − |
|---|---|---|---:|---:|
| `gfx/src/library/FocusSlot-model.js` | новый | E1 | 57 | 0 |
| `gfx/src/library/FocusSlot.tsx` | новый | E1 | 96 | 0 |
| `gfx/src/library/MatteDepth.tsx` | новый | E1 | 133 | 0 |
| `gfx/src/library/OrbitCards-model.js` | новый | E1 | 82 | 0 |
| `gfx/src/library/OrbitCards.tsx` | новый | E1 | 78 | 0 |
| `gfx/src/library/depth-model.js` | новый | E1 | 90 | 0 |
| `gfx/src/library/tests/depth.test.js` | новый | E1 | 110 | 0 |
| `instructions/guide/matting.md` | новый | E1, F1 | 80 | 0 |
| `src/matte-overlay.js` | новый | E1 | 108 | 0 |
| `src/matte.js` | новый | E1 | 120 | 0 |
| `test/FocusSlot.test.js` | новый | E1 | 41 | 0 |
| `test/graphics-face-alpha.test.js` | новый | E1 | 31 | 0 |
| `test/matte.test.js` | новый | E1 | 85 | 0 |
| `test/matte_mask.py` | новый | E1, F1 | 95 | 0 |
| `test/orbit-cards.test.js` | новый | E1 | 88 | 0 |
| `tools/matte.py` | новый | E1, F1 | 245 | 0 |

## Режиссура, вступление и выбор сцен · 15

| Файл | Статус | Этапы | + | − |
|---|---|---|---:|---:|
| `instructions/first-edit.md` | новый | E1, F1 | 39 | 0 |
| `instructions/guide/actions.md` | изменён | E1 | 1 | 0 |
| `instructions/guide/direction.md` | изменён | E1, F1 | 38 | 0 |
| `instructions/guide/library.md` | изменён | E1 | 40 | 1 |
| `src/component-recipes.js` | новый | E1 | 83 | 0 |
| `src/direction.js` | изменён | E1 | 49 | 5 |
| `src/library-choice.js` | новый | E1 | 62 | 0 |
| `src/opening.js` | новый | E1 | 208 | 0 |
| `src/visual-plan.js` | изменён | E1 | 3 | 1 |
| `test/brief-check.test.js` | новый | E1 | 42 | 0 |
| `test/direction.test.js` | изменён | E1 | 39 | 0 |
| `test/edit-first.test.js` | новый | E1 | 50 | 0 |
| `test/library-choice.test.js` | новый | E1 | 36 | 0 |
| `test/opening.test.js` | новый | E1 | 152 | 0 |
| `test/visual-plan.test.js` | изменён | E1 | 9 | 0 |

## Референсы · 18

| Файл | Статус | Этапы | + | − |
|---|---|---|---:|---:|
| `src/reference-frames.js` | новый | E1 | 138 | 0 |
| `src/reference-motion.js` | новый | E1 | 85 | 0 |
| `src/reference-style.js` | новый | E1 | 268 | 0 |
| `src/reference-url.js` | новый | E1 | 137 | 0 |
| `src/reference.js` | новый | E1 | 134 | 0 |
| `test/reference-accent.test.js` | новый | E1 | 16 | 0 |
| `test/reference-api.test.js` | новый | E1 | 98 | 0 |
| `test/reference-cuts.test.js` | новый | E1 | 39 | 0 |
| `test/reference-intake.test.js` | новый | E1 | 117 | 0 |
| `test/reference-motion.test.js` | новый | E1 | 68 | 0 |
| `test/reference-style.test.js` | новый | E1 | 142 | 0 |
| `test/reference-tracks.test.js` | новый | E1 | 90 | 0 |
| `tools/reference_cuts.py` | новый | E1 | 51 | 0 |
| `tools/reference_motion.py` | новый | E1 | 183 | 0 |
| `web/src/components/ReferenceComparison.tsx` | новый | E1 | 98 | 0 |
| `web/src/components/ReferencePicker.tsx` | новый | E1 | 63 | 0 |
| `web/src/components/VideoReference.tsx` | новый | E1 | 106 | 0 |
| `web/src/lib/reference.ts` | новый | E1 | 54 | 0 |

## Сборка, инструкции и выполнение заданий · 9

| Файл | Статус | Этапы | + | − |
|---|---|---|---:|---:|
| `Dockerfile` | изменён | E1 | 12 | 1 |
| `instructions/AGENTS.md` | изменён | E1 | 4 | 0 |
| `package-lock.json` | изменён | E1 | 1 | 0 |
| `package.json` | изменён | E1 | 1 | 0 |
| `src/agent.js` | изменён | E1, Наблюдение | 37 | 19 |
| `src/cli.js` | изменён | E1 | 42 | 13 |
| `src/edit-job.js` | изменён | E1, F1, Наблюдение | 75 | 16 |
| `src/stage-usage.js` | изменён | E1 | 6 | 1 |
| `test/guide.test.js` | изменён | E1, После F1 | 18 | 0 |

## Склейки, речь, звук и субтитры · 15

| Файл | Статус | Этапы | + | − |
|---|---|---|---:|---:|
| `gfx/src/captionWindow.ts` | новый | E1 | 60 | 0 |
| `gfx/src/components/Captions.tsx` | изменён | E1 | 4 | 21 |
| `src/caption-clock.js` | новый | E1 | 156 | 0 |
| `src/caption-words.js` | новый | E1 | 35 | 0 |
| `src/cut-kinds.js` | изменён | E1 | 1 | 0 |
| `src/cut.js` | изменён | E1 | 36 | 2 |
| `src/dictionary.js` | изменён | E1 | 2 | 4 |
| `src/sound.js` | изменён | E1 | 20 | 5 |
| `src/speech-edges.js` | новый | E1 | 97 | 0 |
| `src/word-cuts.js` | изменён | E1 | 1 | 1 |
| `test/caption-clock.test.js` | новый | E1 | 117 | 0 |
| `test/caption-pages.test.js` | новый | E1 | 57 | 0 |
| `test/caption-window.test.js` | новый | E1 | 25 | 0 |
| `test/sound.test.js` | изменён | E1 | 19 | 1 |
| `test/speech-edges.test.js` | новый | E1 | 65 | 0 |

## Смысловая проверка · 3

| Файл | Статус | Этапы | + | − |
|---|---|---|---:|---:|
| `src/observe.js` | новый | Наблюдение | 157 | 0 |
| `src/semantic-review.js` | новый | Наблюдение | 83 | 0 |
| `test/semantic-review.test.js` | новый | Наблюдение | 102 | 0 |
