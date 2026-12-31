# Ведущий на прозрачном фоне

В терминале версии вызови `cutroom matte 45 48`. Оба числа задают секунды **исходной** записи. Выбирай непрерывный фрагмент внутри одной сохранённой части таймлайна. Начни с 1–3 секунд, где человек двигается и видны руки. Инференс идёт на CPU. Длительность ограничена 60 секундами. Если склейка меняется, пересоздай слой для актуального интервала.

[Движок](../src/matte.js) и [обработка кадров](../tools/matte.py) работают локально без запросов к LLM. В Docker всё нужное для основной модели загружается во время сборки. Во время монтажа сеть не нужна. Файлы без звука лежат в версии:

- `clips/matte-<id>.webm` — RGB с прозрачностью VP9, до 1920 пикселей по длинной стороне по умолчанию.
- `clips/matte-<id>-mask.mp4` — белым показан передний план, серым полупрозрачные края.
- `clips/.matte-<id>.json` — контрольные суммы обоих файлов и статистика покрытия кадра.

Повторный вызов сверяет суммы. Ключ учитывает путь, inode, размер, время изменения содержимого и метаданных исходника, SHA-256 весов и скрипта, начало, число кадров, разрешение, частоту и режим качества. После переноса каталога или копирования записи возможен повторный просчёт. При ошибке исходник не меняется. Файлы появляются только после успешного кодирования всего отрезка.

## Установка вне Docker

Требуются Python 3.11, FFmpeg с libvpx-vp9 и libx264, ffprobe и Node 24. Команды для Linux выполняются в корне проекта.

```sh
python3.11 -m venv /tmp/cutroom-matte-env
export CUTROOM_PYTHON=/tmp/cutroom-matte-env/bin/python
"$CUTROOM_PYTHON" -m pip install numpy==2.1.3 opencv-python-headless==4.10.0.84 onnxruntime==1.23.2
export CUTROOM_MATTE_MODEL=/tmp/cutroom-matte-env/modnet.onnx
curl -fsSL --retry 3 'https://huggingface.co/Xenova/modnet/resolve/fa2fa546052fba4c08921230a26cc69a333fca12/onnx/model_fp16.onnx' -o "$CUTROOM_MATTE_MODEL"
echo "25f165da9bfd30830a575f1f0490f1acd995975cb349bc02f3d79332e1fe5cf6  $CUTROOM_MATTE_MODEL" | sha256sum -c -
node --test test/matte.test.js
```

[MODNet](https://github.com/ZHKKKe/MODNet#license) и [конвертация в ONNX](https://huggingface.co/Xenova/modnet) распространяются по Apache 2.0. В образе есть модель FP16 и файлы MODNet.LICENSE и MODNet.NOTICE. В режиме `full` сеть получает кадр с длинной стороной 928 пикселей. Стабилизация сохраняет историю на неподвижных участках, сбрасывает её при сильной смене кадра и ограничивает полупрозрачный след вокруг силуэта. Затем движок уточняет край по яркости и корректирует цвет по соседним непрозрачным участкам. В режиме API `draft` размер входа равен 512 пикселям, без двух последних операций.

Дополнительный вариант для сравнения — [Robust Video Matting](https://github.com/PeterL1n/RobustVideoMatting) с [четырьмя состояниями между кадрами](https://github.com/PeterL1n/RobustVideoMatting/blob/master/documentation/inference.md#onnx). У проекта лицензия GPL-3.0. Веса RVM в образ не входят. Для локального эксперимента укажи в `CUTROOM_RVM_MODEL` путь к доверенному [rvm_mobilenetv3_fp32.onnx v1.0.0](https://github.com/PeterL1n/RobustVideoMatting/releases/download/v1.0.0/rvm_mobilenetv3_fp32.onnx), SHA-256 `88d4531297118f595bf2fd60f6f566aec2e559393802d1f436c380f0cbbd2828`. Переменная имеет приоритет над MODNet. Сними её через `unset CUTROOM_RVM_MODEL`, чтобы вернуться к штатной модели.

## Проверка

Сравни кадры на светлой и тёмной подложках, особенно в момент поворота головы и жеста. На сложном фоне возможны захват спинки кресла, потеря тонких прядей и ореолы от контрового света. Проверь также готовый ролик. Если результат мешает восприятию, оставь обычный кадр. Показатели `minCoverage`, `meanCoverage`, `maxCoverage` выражают долю непрозрачности от 0 до 1. Они не оценивают правильность границы.

При диагностике VP9 нужен декодер libvpx-vp9. Стандартный декодер FFmpeg может игнорировать прозрачность. Укажи путь к созданному WebM в `CLIP`.

```sh
ffmpeg -c:v libvpx-vp9 -i "$CLIP" -vf alphaextract -frames:v 1 /tmp/cutroom-alpha.png
```

Вызов `renderMatte(dir, {input, start, duration, fps, width, height, quality, signal})` принимает доверенный абсолютный путь к оригиналу из версии или относительный путь внутри версии. При прямом вызове по умолчанию используется `out/cut.mp4`, тогда время относится уже к склейке. Функция возвращает `{file, mask, width, height, fps, frames, cached, metrics}`. Для монтажа через CLI используются оригинал и время исходника.
