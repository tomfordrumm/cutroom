# Техническая проверка базы · 31 декабря 2026

[Обзор](README.md) · [Что проверяли на видео](experiments.md)

## Идентификаторы

| Объект | Значение |
|---|---|
| Тег | `baseline/2026-12-31` |
| Коммит Cutroom | `b71379b6f9146efba2e8b1d76b5f3507876ab85a` |
| Дерево Git | `ded231d0bfc256219978a5927d4a5ab9923c1bce` |
| OpenRoughCut из `orc.ref` | `21d606282a7ecfe8ee3655ea948b4d9fd1d91ee4` |
| Локальный образ | `cutroom:baseline-b71379b6`, linux/arm64, Node v24.24.0 |
| ID первого образа | `sha256:6439385f515d0050d3e58ffb920a3943dc91bff64de2ccb71129e4acb5a50c81` |
| SHA-256 исходного e1-manifest.txt | `c09cd6ff3b56639fe632a2f98a37ae0bc3488c1b9ddcfb17e763cd01ddee9f74` |
| SHA-256 исходного f1-manifest.txt | `214c8958591c95a78054c09100f21b292e1d4c2cacad0a07e132623f38a2c221` |

## Что проверено

- Сопоставлены SHA-256 до фиксации, в архиве Git и в каталоге сборки для 800 файлов. Совпали все. Отдельно сверены 51 файл `packages/core` и снимки E1/F1. `git diff --check v0.2.11 baseline/2026-12-31` без замечаний.
- Образ собран из архива тега и конкретной ревизии OpenRoughCut с использованием кеша Docker. В метке образа указан SHA Cutroom. Зафиксированы входные исходники. Базовые образы, системные пакеты, внешние загрузки и решения моделей могут меняться. Побитовое совпадение будущих образов и видео не гарантируется.
- В первом запуске тестов стенд не предоставил `Dockerfile` для `release.test.js`. После подключения этого файла из архива без изменения кода прошли 389 основных тестов с рендером и 5 проверок глубины. Пропущенных и упавших нет.
- В отдельном контейнере с пустым томом ответил `/healthz`, главная страница отдала HTML с корневым элементом. Это проверяет запуск сервера и наличие страницы. Браузерные сценарии, вход в CLI и монтаж свежего материала в этом запуске не проверялись.

Команды ниже повторно выполнены из корня проекта в новом каталоге. Прошли все 394 проверки, повторно получены ответы сервера и HTML.

## Как повторить

Нужны Git, Bash, Docker с BuildKit и соседний репозиторий OpenRoughCut с коммитом из `orc.ref`. Запускать в корне Cutroom. Сборка может загружать зависимости. Тестовые контейнеры запускаются без сети и без подключения рабочих томов. Команды оставляют каталог сборки и локальный образ.

```bash
set -euo pipefail
tag=baseline/2026-12-31
rev=$(git rev-parse "$tag^{commit}")
test "$rev" = b71379b6f9146efba2e8b1d76b5f3507876ab85a
git diff --check v0.2.11 "$tag"
work=$(mktemp -d)
echo "$work"
mkdir "$work/source" "$work/orc"
git archive "$rev" | tar -xf - -C "$work/source"
orc=$(cat "$work/source/orc.ref")
git -C ../OpenRoughCut archive "$orc" packages/core | tar -xf - -C "$work/orc"
cd "$work"
image=cutroom:baseline-b71379b6-check
docker build --build-context orc=./orc --build-arg CUTROOM_REVISION="$rev" -t "$image" ./source
mounts=()
for f in Dockerfile .github orc.ref install.sh update.sh compose.yml test docs web/src README.md
do
  mounts+=(-v "$PWD/source/$f:/opt/cutroom/$f:ro")
done
docker run --rm --network none -e CUTROOM_TEST_RENDER=1 "${mounts[@]}" "$image" \
  sh -ec 'echo "$CUTROOM_REVISION"; node --version; npm test && node --test gfx/src/library/tests/*.test.js'
docker run --rm --network none "$image" sh -ec '
  node src/server.js &
  app=$!
  trap "kill $app" EXIT
  node --input-type=module <<"JS"
const base = "http://127.0.0.1:8080";
for (let attempt = 0; attempt < 60; attempt++) {
  const response = await fetch(base + "/healthz").catch(() => null);
  if (response?.ok && (await response.json()).ok) break;
  if (attempt === 59) throw Error("healthz");
  await new Promise(resolve => setTimeout(resolve, 200));
}
const page = await fetch(base + "/");
if (!page.ok || !(await page.text()).includes("id=\"root\"")) throw Error("HTML");
console.log("healthz OK, HTML OK");
JS'
```

Контрольный результат в выводе — SHA тега, затем 389 и 5 прошедших тестов, по нулю ошибок и пропусков, `healthz OK, HTML OK`. Для сравнения с будущим кодом можно использовать `git diff baseline/2026-12-31 HEAD -- src gfx web instructions packs tools test`. Изменения Dockerfile и зависимостей нужно учитывать отдельно.
