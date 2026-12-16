---
status: accepted
---

# Канал релизов и CI/CD

## Решение

Установка и обновления userscript переведены с GitHub Raw из `main` на asset `remanga-extension.user.js` последнего стабильного GitHub Release (`https://github.com/dev-leva1/remanga-ext/releases/latest/download/remanga-extension.user.js`), потому что raw-канал не давал версионированных артефактов и проверки целостности. Релизы публикуются tag-driven workflow по тегу `vX.Y.Z` после полного CI, с `SHA256SUMS.txt`, provenance attestation и immutable releases. В CI добавлены lint, unit-тесты, проверка воспроизводимости `dist`, audit, CodeQL, dependency review, gitleaks, actionlint/zizmor и проверка ссылок; GitHub Actions закреплены по полному commit SHA, а `dist/remanga-extension.user.js` остаётся в git и проверяется сборкой.

## Рассмотренные варианты

- `raw.githubusercontent.com/.../main/dist/...` — просто, но нет версионирования, проверки целостности и контроля публикации.
- GitHub Releases с ручной публикацией — даёт артефакты, но оставляет место для дрейфа версии, CHANGELOG и `dist`.
- Tag-driven GitHub Releases (выбрано) — workflow сверяет тег, `package.json`, lockfile и `dist`, затем публикует проверенные ассеты.
- Auto-bump/release-please — лишняя сложность; версия и CHANGELOG готовятся вручную в PR.

## Последствия

- `@connect` расширен на `github.com` и `githubusercontent.com` (редирект на `release-assets.githubusercontent.com`).
- Релизы до v1.8.2 (включая v1.8.1) не содержат asset; старым установкам нужен однократный переход на новую ссылку после релиза v1.8.2.
- Теги и опубликованные релизы не перемещаются и не переиспользуются: ошибки исправляются новым выпуском.
- Выпуск требует PR с версией, CHANGELOG и пересобранным `dist`, затем пуша тега `vX.Y.Z`; ручное создание релиза не требуется.
- В настройках репозитория нужны immutable releases, rulesets для `main` и тегов, SHA pinning, secret scanning/push protection и Dependabot.
