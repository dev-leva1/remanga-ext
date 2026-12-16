# Выпуск версий

[← Документация](README.md) · [CHANGELOG](../CHANGELOG.md) · [GitHub Releases](https://github.com/dev-leva1/remanga-ext/releases)

## Источник истины

- Версия userscript — `package.json`; корневая версия `package-lock.json` должна совпадать.
- История изменений — `CHANGELOG.md`. `scripts/release-notes.js` берёт секцию `## vX.Y.Z - Название` с хотя бы одним пунктом `- ...`; сборщик включает её в заголовок userscript.
- Git-тег `vX.Y.Z` фиксирует конкретный проверенный коммит в `main`.
- GitHub Release содержит заметки из CHANGELOG, assets `remanga-extension.user.js` и `SHA256SUMS.txt`, а также provenance attestation.
- `dist/remanga-extension.user.js` остаётся в git; CI и release workflow пересобирают его и требуют отсутствия diff.
- Feedback-bot имеет независимый `package.json`; его версия не меняется автоматически при выпуске userscript.

## Подготовка в PR

1. Выберите следующую версию: PATCH для исправлений, MINOR для совместимых функций, MAJOR для несовместимых изменений. Автоувеличения версии нет.
2. Обновите версию в `package.json` и `package-lock.json`, например `npm version patch --no-git-tag-version` в отдельной ветке.
3. Добавьте в верх `CHANGELOG.md` секцию `## vX.Y.Z - Название` со списком изменений `- ...`.
4. Соберите userscript: `npm ci && npm run build`; включите обновлённый `dist/remanga-extension.user.js` и `CHANGELOG.md` в PR.
5. Локально выполните `npm run lint`, `npm test`, `npm run test:bot`, `node --check dist/remanga-extension.user.js` и [ручные проверки](DEVELOPER_GUIDE.md#проверки). В PR должны пройти все обязательные проверки из [CI-проверки](DEVELOPER_GUIDE.md#ci-проверки).
6. После ревью и merge используйте проверенный SHA из `main`.

## Публикация тегом

Релиз запускается только пушем тега `vX.Y.Z` по правилам SemVer (`^v[0-9]+\.[0-9]+\.[0-9]+$`). Не создавайте релиз вручную и не запускайте workflow без тега.

```bash
git switch main
git pull --ff-only
VERSION="$(node -p 'require("./package.json").version')"
TAG="v$VERSION"

# Вывод должен быть пустым; если тег или релиз уже существует, остановитесь.
git ls-remote --tags origin "refs/tags/$TAG"

git tag "$TAG"
git push origin "refs/tags/$TAG"
```

Workflow `.github/workflows/release.yml`:

1. `verify` вызывает полный CI (`.github/workflows/ci.yml`) на коммите тега.
2. `publish` до установки зависимостей чекаутит `main` в `trust/` и оттуда запускает `scripts/ci/validate-release-context.js`: проверяются репозиторий, событие tag push, `TAG`/ref и коммит в истории `main` (границы доверия — в [SECURITY.md](SECURITY.md#модель-доверия-ci-для-публичных-pr)).
3. `publish` проверяет формат тега, совпадение с `package.json` и `package-lock.json` и отсутствие существующего релиза `TAG`.
4. Пересобирает проект, проверяет `git diff --exit-code -- dist` и `node --check dist/remanga-extension.user.js`.
5. Генерирует заголовок и заметки из `CHANGELOG.md`, создаёт `dist/SHA256SUMS.txt`.
6. Создаёт provenance attestation для `dist/remanga-extension.user.js` через `actions/attest`.
7. Создаёт draft release (`gh release create --verify-tag --draft`), загружает `remanga-extension.user.js` и `SHA256SUMS.txt`, затем публикует `--draft=false --latest`. Порядок draft → assets → publish обязателен для immutable releases: после публикации assets изменить нельзя.

## Настройки репозитория

Однократно включите и поддерживайте:

- **Ruleset для `main`**: запрет удаления и `non_fast_forward`, обязательный PR; required checks: `verify-26`, `verify-24`, `gitleaks`, `workflow-security`, `links`, `dependency-review`, `codeql`.
- **Ruleset для тегов `refs/tags/v*`**: запрет `deletion`, `non_fast_forward` и `update` — тег нельзя переместить или удалить.
- **Immutable releases**: опубликованные релизы и их assets защищены от изменения и удаления; тег нельзя переиспользовать.
- **Actions**: `sha_pinning_required: true` (все actions закреплены полным commit SHA), права `GITHUB_TOKEN` по умолчанию `read`; workflow выдаёт права отдельным jobs.
- **Безопасность**: secret scanning и push protection (validity checks и non-provider patterns для этого репозитория не включены); Dependabot alerts и automated security fixes; еженедельные обновления из `.github/dependabot.yml`; CodeQL workflow `javascript-typescript` (`security-extended`).

## Проверка релиза

```bash
# Последний релиз отдаёт asset по каноническому URL и содержит новую версию.
curl -fsSL https://github.com/dev-leva1/remanga-ext/releases/latest/download/remanga-extension.user.js | grep -m1 '@version'

# Скачать asset и checksums, проверить контрольную сумму.
gh release download vX.Y.Z --repo dev-leva1/remanga-ext \
  --pattern remanga-extension.user.js --pattern SHA256SUMS.txt --dir /tmp/remanga-release
(cd /tmp/remanga-release && sha256sum --check SHA256SUMS.txt)

# Attestation сборки и attestation immutable release.
gh attestation verify /tmp/remanga-release/remanga-extension.user.js -R dev-leva1/remanga-ext
gh release verify vX.Y.Z -R dev-leva1/remanga-ext
gh release verify-asset vX.Y.Z /tmp/remanga-release/remanga-extension.user.js -R dev-leva1/remanga-ext
```

Дополнительно проверьте установку и обновление в менеджере userscript.

## Ошибки и повторный релиз

- Если tag уже существует или релиз для него есть, workflow завершается ошибкой до публикации.
- Не перемещайте и не удаляйте существующие теги и не перезаписывайте релизы. При ошибке на любом шаге исправьте причину в новом PR и выпустите новую версию (обычно PATCH) с новым тегом.
- Draft, созданный при неудачной публикации, не попадает в `latest`, но не используется повторно: сначала разберитесь по логам Actions, затем двигайтесь вперёд новым тегом.

## Prerelease и стабильные версии

Канал `/releases/latest/download/...` указывает только на последний стабильный опубликованный релиз. Workflow принимает только стабильные теги `vX.Y.Z` без суффиксов и публикует с `--latest`; prerelease-теги не поддерживаются. Не публикуйте prerelease через этот workflow.

## Канал установки и обновлений

Канонический URL:

```text
https://github.com/dev-leva1/remanga-ext/releases/latest/download/remanga-extension.user.js
```

Он используется в `@updateURL`, `@downloadURL`, встроенной проверке обновлений (`UpdateChecker`, интервал 12 часов, ручная проверка во вкладке «Общее») и публичной документации. Для `GM.xmlHttpRequest` в заголовке разрешены `@connect github.com` и `@connect githubusercontent.com`: GitHub редиректит скачивание на `release-assets.githubusercontent.com`. Ветка `main` не является каналом установки или обновлений.

Пользователям v1.8.1 и более ранних версий нужно один раз открыть новую ссылку установки, скачать userscript и подтвердить обновление существующего скрипта, не удаляя его заранее. Убедитесь, что установлена одна копия и `@updateURL`/`@downloadURL` указывают на новый URL.

## Исторические релизы

Версии v1.5.0–v1.8.0 восстановлены 25 ноября 2026 года из CHANGELOG и привязаны к историческим коммитам; assets к ним не загружались. В v1.8.1 также нет assets. Не переносите поздние изменения `main` в старые теги: для исправлений выпускайте новую версию.
