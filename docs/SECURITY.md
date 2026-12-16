# Security policy / Безопасность

## Поддерживаемые версии

Проверяйте проблемы на актуальной опубликованной версии и, по возможности, на текущем `main`. Архивные релизы сохранены для истории; отдельные ветки поддержки и гарантированные сроки исправлений не заявлены.

## Как сообщить об уязвимости

Не создавайте публичный Issue с деталями уязвимости, токенами или персональными данными.

1. Если на GitHub доступна функция **Report a vulnerability**, используйте [Security Advisories](https://github.com/dev-leva1/remanga-ext/security/advisories).
2. Если она недоступна, воспользуйтесь [Telegram-ботом обратной связи](https://t.me/remanga_extension_bot) и попросите безопасный способ передачи подробностей сопровождающему. Не отправляйте рабочие секреты даже в приватном сообщении.

Приложите версию userscript/коммит, затронутый компонент, условия воспроизведения, ожидаемое и фактическое поведение, оценку влияния. Используйте обезличенные данные и собственную тестовую среду.

Проект не гарантирует срок ответа. Просим согласовать публичное раскрытие до публикации эксплуатационных деталей.

## Границы безопасности

Userscript действует в контексте авторизованного аккаунта ReManga. См. [данные и разрешения](PRIVACY.md). Соблюдайте ограничения сайта и не проверяйте уязвимости на чужих аккаунтах или данных.

For security reports in English, use the same private reporting channels.

## Модель доверия CI для публичных PR

Репозиторий публичный, а `GITHUB_TOKEN` и секреты могут быть доступны только доверенному коду. Явная граница: **candidate jobs** проверяют недоверенный код PR, **privileged publisher** публикует только проверенный код из `main`. Решение и компромиссы зафиксированы в [ADR 0002](adr/0002-ci-pr-isolation.md).

### Инвентаризация workflows

| Workflow / trigger | Роль | Trust model |
| --- | --- | --- |
| `.github/workflows/ci.yml`: `pull_request`, `push` в `main`, `merge_group`, `workflow_call` | Candidate checks: `verify`, `gitleaks`, `workflow-security`, `links`, `dependency-review` | Только GitHub-hosted `ubuntu-24.04`; top-level `permissions: {}`, у jobs `contents: read`; нет `secrets`; checkout с `persist-credentials: false`; npm cache отключён для `pull_request`. Код PR никогда не запускается под `pull_request_target`/`workflow_run` и не получает write-token. |
| `.github/workflows/codeql.yml`: `pull_request`, `push` в `main`, `schedule`, `workflow_dispatch` | Анализ кода и загрузка SARIF | Candidate job на GitHub-hosted runner без секретов, `actions: read`, `contents: read`, checkout с `persist-credentials: false`. Единственное write-исключение — `security-events: write`, необходимое CodeQL для загрузки результатов; покрытие PR из форков сохраняется, переносить анализ в privileged trigger нельзя. Для fork PR GitHub ограничивает токен штатной моделью code scanning. |
| `.github/workflows/ci.yml` через `release.yml` `verify` (`workflow_call`) | Полный CI на теге релиза | Код тега, права только `contents: read`, без секретов. |
| `.github/workflows/release.yml`: `push` тега `v*.*.*` | Privileged publisher | Запускается только защищённым maintainer-тегом. `publish` получает `contents: write`, `id-token: write`, `attestations: write`, `artifact-metadata: write`, но не чекаутит и не исполняет PR-код, не читает PR artifacts/diff/метаданные и не использует `workflow_run`. До `npm ci` шаг `scripts/ci/validate-release-context.js` отклоняет чужой репозиторий, не-`push`/не-tag событие, несовпадение `TAG`/`GITHUB_REF`, инъекцию в тег и коммит, отсутствующий в истории `main` (GitHub compare API). Затем проверяются формат тега, `package.json`, `package-lock.json`, отсутствие релиза и воспроизводимость `dist` из кода тега. |

В репозитории нет publishers на `pull_request_target` или `workflow_run`. Любой PR-контекст (включая fork, stale/closed PR, подменённые `workflow_run`/`TAG`/репозиторий) отклоняется как вход publisher; это покрыто негативными тестами `test/ci-security.test.js` и fixtures в `test/fixtures/ci/`. Политика workflow проверяется `scripts/ci/workflow-policy.js`.

### Ограничения защиты same-repo PR

- PR из ветки того же репозитория (same-repo) запускает `pull_request` с токеном базового репозитория, ограниченным job permissions (`contents: read`), без секретов. Это не изолирует его от базового repo так же строго, как fork: collaborator с push-доступом уже является доверенным, но его код всё равно должен проходить ревью и обязательные checks.
- `pull_request` выполняет код PR на GitHub-hosted runner; не добавляйте в candidate workflows секреты, write permissions, self-hosted runners или общий изменяемый cache. Для PR npm cache намеренно отключён.
- Защита от публикации непроверенного кода опирается на rulesets: обязательный PR и checks для `main`, запрет force-push/update/delete защищённых тегов, immutable releases. Без этих настроек workflow-гарантий недостаточно.
- Реальный fork PR и настройки GitHub проверить из репозитория автоматически нельзя — это ручная проверка владельца (см. ниже).

### Ручные настройки GitHub (владелец)

Поддерживайте включёнными:

- **Actions → General**: default `GITHUB_TOKEN` permissions = `Read repository contents and packages permissions`; `sha_pinning_required: true`; fork pull request workflows: approval для всех внешних контрибьюторов (как минимум first-time contributors), отключённая отправка write-токенов в PR workflows; не разрешать Actions создавать/одобрять PR без явной необходимости.
- **Rulesets**: для `main` — запрет deletion/non-fast-forward, обязательный PR, required checks `verify-26`, `verify-24`, `gitleaks`, `workflow-security`, `links`, `dependency-review`, `codeql`; для `refs/tags/v*` — запрет deletion/non-fast-forward/update. Отдельно ограничьте, кто может создавать теги и пушить в `main`.
- **Immutable releases**, secret scanning и push protection, Dependabot alerts/security updates, CodeQL default/code scanning с `security-extended` не отключать.
- **Проверка fork PR вручную**: создайте тестовый PR из внешнего fork и убедитесь, что он требует approval, не получает secrets, candidate jobs выполняют только `contents: read` без npm cache, а `codeql` загружает SARIF в рамках штатной code scanning модели; затем закройте PR без merge. Отметьте факт и дату проверки в PR/issue.
