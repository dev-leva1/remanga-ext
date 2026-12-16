# Developer Guide

[← Документация](README.md) · [Архитектура](ARCHITECTURE.md)

## Окружение

Для локальной работы требуется Node.js 24+ (см. `engines.node`) и npm. CI проверяет userscript и feedback-bot на двух версиях Node.js: 26 (Active LTS) и 24 (Maintenance LTS). Для браузерной проверки нужен менеджер userscript. Feedback-bot требует собственных зависимостей, PostgreSQL и тестового Telegram-бота.

```bash
git clone https://github.com/dev-leva1/remanga-ext.git
cd remanga-ext
npm ci
npm --prefix feedback-bot ci
npm run lint
npm test
npm run test:bot
npm run build
git diff --exit-code -- dist
node --check dist/remanga-extension.user.js
npm audit --audit-level=low
npm --prefix feedback-bot audit --audit-level=low
docker build -t remanga-feedback-bot-ci feedback-bot
```

| Команда | Назначение |
| --- | --- |
| `npm ci` | Установка зависимостей из `package-lock.json` |
| `npm --prefix feedback-bot ci` | Установка зависимостей feedback-bot из его lockfile |
| `npm run build` | Сборка userscript в `dist/remanga-extension.user.js` |
| `npm run build:userscript` | Альтернативная команда сборки userscript |
| `npm run dev` | Сборка и подсказка об установке в Tampermonkey |
| `npm run lint` | ESLint для всего репозитория (userscript, бот, тесты, скрипты) |
| `npm run lint:fix` | Автоисправление ESLint; проверяйте diff |
| `npm test` | Unit-тесты userscript, офлайн-контрактные тесты API, сборщика, release-notes и CI-политик (`node:test`) |
| `npm run test:bot` | Unit-тесты feedback-bot (`npm --prefix feedback-bot test`) |
| `node --check dist/remanga-extension.user.js` | Проверка синтаксиса собранного userscript |
| `git diff --exit-code -- dist` | Проверка воспроизводимости сборки (dist не расходится с исходниками) |
| `npm audit --audit-level=low` | Аудит зависимостей корня (любая уязвимость — ошибка) |
| `npm --prefix feedback-bot audit --audit-level=low` | Аудит зависимостей feedback-bot |
| `docker build -t remanga-feedback-bot-ci feedback-bot` | Проверка сборки Docker-образа бота |

Сборщик `build.js` объединяет исходники по манифесту и формирует заголовок userscript из версии и CHANGELOG. Результат: `dist/remanga-extension.user.js`. Не вносите исправления вручную в `dist/`.

## Структура

| Путь | Назначение |
| --- | --- |
| `src/main.js` | Bootstrap и жизненный цикл |
| `src/core/` | Config, API, статистика, обновления, SPA-навигация |
| `src/features/` | Автоматизация и функции интерфейса |
| `src/ui/` | Настройки, уведомления, обратная связь, стили |
| `src/utils/` | Валидация, DOM, логирование, changelog |
| `feedback-bot/` | Отдельный Telegram-сервис |
| `test/`, `feedback-bot/test/` | Unit-тесты на `node:test` |
| `scripts/` | Вспомогательные скрипты (release notes, проверка контекста релиза, политика CI и классификатор PR metadata) |
| `dist/` | Собранный userscript и логотип |
| `docs/` | Документация |

## CI-проверки

Workflow `.github/workflows/ci.yml` запускается на pull request, push в `main`, merge queue и вызывается из release workflow. Границы доверия PR/форков, исключение CodeQL и ручные настройки GitHub описаны в [SECURITY.md](SECURITY.md#модель-доверия-ci-для-публичных-pr). Обязательные проверки для `main`:

- `verify-26` и `verify-24` — матрица Node 26/24: `npm ci`, `npm run lint`, сборка с проверкой `git diff --exit-code -- dist`, `node --check`, `npm test`, установка и тесты feedback-bot, `docker build` образа feedback-bot, оба `npm audit --audit-level=low`.
- `gitleaks` — поиск секретов в git-истории с `.gitleaks.toml`.
- `workflow-security` — `actionlint` и `zizmor` для файлов GitHub Actions.
- `links` — проверка markdown-ссылок через lychee. В CI исключены `remanga.org` и зеркало `xn--80aaig9ahr.xn--c1avg` / `реманга.орг` (GitHub-раннеры получают 403); локально проверяйте ссылки на сайт отдельно.
- `dependency-review` — проверка новых зависимостей в PR (блокирует уязвимости severity `low` и выше).
- `codeql` — анализ `javascript-typescript` с `security-extended` в отдельном workflow `.github/workflows/codeql.yml` (PR, push в `main`, еженедельное расписание).

Локально воспроизводите релевантные проверки перед PR: lint, тесты userscript и feedback-bot, сборку с проверкой воспроизводимости `dist`, проверку синтаксиса, audit и Docker build бота.

## PR size labels

Workflow `.github/workflows/pr-metadata.yml` автоматически считает advisory-метку размера PR по GitHub file metadata (`additions + deletions`, включая `previous_filename` при rename) и обновляет один sticky-отчёт в комментарии PR. Классификатор size/risk, test delta и definitions labels-as-code находятся в `scripts/ci/pr-metadata.js`; общий результат анализа (`analyzePullRequestFiles`) используется для метки, high-risk сигналов и отчёта. Границы доверия и активация записи описаны в [SECURITY.md](SECURITY.md#модель-доверия-ci-для-публичных-pr).

Категории: production (исходники, конфиги, CI), tests (`test/`, `feedback-bot/test/`, `*.test.js`), docs (`docs/`, Markdown, LICENSE), lockfiles (`package-lock.json` и аналоги), generated/assets (`dist/`, minified/map/asset-файлы), migrations (`**/migrations/`). Размер PR считается по meaningful production churn (`production + migrations`), а для test-only PR — по tests. Lockfiles, generated/assets и docs не влияют на размер: generated/docs/lockfile-only PR и PR с нулём meaningful строк (включая пустой rename) получают **unrated** без `size:*` labels — нулевой шум никогда не превращается в `size:XS`, потому что пороги начинаются с 1. Миграции показываются отдельной категорией и не скрываются из review.

| Label | Meaningful lines |
| --- | --- |
| `size:XS` | 1–9 |
| `size:S` | 10–29 |
| `size:M` | 30–99 |
| `size:L` | 100–499 |
| `size:XL` | 500–999 |
| `size:XXL` | ≥1000 |

Workflow запускается только из доверенного `main` и читает PR через GitHub API, не исполняя PR-код. Job `analyze` всегда выводит dry-run план (`add`/`remove`) и Markdown-отчёт, ничего не пишет. Запись включается отдельно repository variable `PR_METADATA_APPLY=true` после review; job `apply` обновляет только семейство `size:*` (ровно один label или ни одного для unrated), добавляет `high-risk` при срабатывании risk rules (не удаляя эту метку, если её снял/оставил мейнтейнер), сохраняет ручные labels и публикует/обновляет один sticky-комментарий с фиксированным marker. Перед записью проверяются актуальность head/state, что текущий workflow run не устарел относительно более нового запуска на тот же head (`actions: read`), и полнота пагинированного списка файлов; при stale/incomplete данных ничего не пишется, повторный идентичный запуск — no-op.

Sticky-отчёт — advisory, не merge gate: содержит meaningful churn, таблицы категорий и затронутых компонентов, size, test delta `+`/`-`/net по декларациям `test`/`it`/`describe` из `test/` и `feedback-bot/test/` (без fixtures, hooks, lockfiles и `dist`; это не coverage), а также high-risk причины по versioned rules v1 (API/Auth/Credentials, Storage/Migrations, Automation/Concurrency, Feedback-bot DB/Security, CI/Release/Build/Permissions; generated-only diff не считается риском). Каждая причина содержит code, метку, число файлов и совпавшие текущие/прежние пути и выводится в отчёте; `high-risk` — эвристический сигнал для ревью, а не полноценный security audit. При отсутствующем или обрезанном patch тестовый delta помечается как `partial`/`unknown`, а не выдаётся за полный подсчёт. Обновляется только комментарий с marker, автор которого — бот (`github-actions[bot]`, type `Bot`); человеческие комментарии не затрагиваются, лишние bot-копии с тем же marker удаляются. Текст PR не интерполируется в отчёт.

## Проверки

Запустите автоматические проверки выше. Убедитесь, что изменения сгенерированных файлов ожидаемы:

```bash
git diff --stat
git diff --check
```

Автоматические проверки не заменяют ручную smoke-проверку. Вручную установите локально собранный файл в тестовый профиль браузера. Используйте собственный аккаунт, ограниченный набор глав и допустимые правилами сайта действия.

- [ ] Настройки открываются, сохраняются и сбрасываются без обязательной перезагрузки.
- [ ] SPA-переходы не оставляют старые overlay, observers и дублирующиеся кнопки.
- [ ] Массовые операции показывают корректный прогресс, учитывают ошибки и пропуски.
- [ ] Автолайк и автокомментарии по умолчанию выключены; изменение настройки корректно применяется.
- [ ] Функции каталога, обложек и профилей работают только в подходящих контекстах.
- [ ] Обратная связь позволяет выбрать технический контекст без публикации секретов.
- [ ] Проверка обновлений корректно сравнивает версии.

При необходимости включите отладку в консоли браузера:

```javascript
localStorage.setItem('remanga_ext_debug', 'true');
```

После проверки выключите её: `localStorage.removeItem('remanga_ext_debug')`. Не публикуйте логи, содержащие токены или данные пользователей.

В PR перечисляйте фактически выполненные автоматические и ручные проверки.

## Выпуск

Релиз запускается тегом `vX.Y.Z`: release workflow прогоняет CI, проверяет версии, пересобирает `dist/`, формирует release notes из `CHANGELOG.md`, checksum и provenance attestation, затем публикует GitHub Release с assets. Порядок подготовки версии, тега и проверки релиза описан в [RELEASE.md](RELEASE.md). Для изменений бота используйте [его руководство](../feedback-bot/README.md).
