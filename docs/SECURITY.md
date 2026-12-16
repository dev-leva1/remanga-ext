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
| `.github/workflows/ci.yml`: `pull_request` (fork PR) | Candidate checks: `verify`, `performance-report` (advisory report-only), `gitleaks`, `workflow-security`, `links`, `dependency-review` | Только GitHub-hosted `ubuntu-24.04`; top-level `permissions: {}`, у jobs `contents: read`; нет `secrets`; checkout с `persist-credentials: false`; npm cache отключён для `pull_request`. Код PR не получает write-token и не может влиять на `main` или publisher. |
| `.github/workflows/ci.yml`: `pull_request` (same-repo PR) | Candidate checks | То же ограничение токена `contents: read` и отсутствие секретов/cache. Collaborator с push-доступом считается доверенным, но изменения проходят ревью и rulesets. |
| `.github/workflows/ci.yml`: `push` в `main`, `merge_group`, `workflow_call` | Проверка доверенного кода `main`/тега и merge queue | Те же read-only jobs; `workflow_call` из `release.yml` `verify` запускается с `contents: read` без секретов. |
| `.github/workflows/codeql.yml`: `pull_request`, `push` в `main`, `schedule`, `workflow_dispatch` | Анализ кода и загрузка SARIF | Candidate job на GitHub-hosted runner без секретов, `actions: read`, `contents: read`, checkout с `persist-credentials: false`. Единственное write-исключение — `security-events: write`, необходимое CodeQL для загрузки результатов; покрытие fork и same-repo PR сохраняется, переносить анализ в privileged trigger нельзя. Для fork PR GitHub ограничивает токен штатной моделью code scanning. |
| `.github/workflows/release.yml`: `push` тега `v*.*.*` | Privileged publisher | Запускается только защищённым maintainer-тегом. `publish` получает `contents: write`, `id-token: write`, `attestations: write`, `artifact-metadata: write`, но не исполняет PR-код и не читает PR artifacts/diff/метаданные. Сначала отдельно чекаутится `main` (`trust/`) и оттуда запускается `scripts/ci/validate-release-context.js`: он отклоняет чужой репозиторий, не-`push`/не-tag событие, несовпадение `TAG`/`GITHUB_REF`, инъекцию в тег и коммит, отсутствующий в истории `main` (GitHub compare API). Только после этого чекаутится тег, проверяются формат тега, `package.json`, `package-lock.json`, отсутствие релиза и воспроизводимость `dist` из проверенного коммита из истории `main`. |
| `.github/workflows/pr-metadata.yml`: `pull_request_target` (`opened`, `synchronize`, `reopened`, `ready_for_review`) | Trusted PR metadata publisher (advisory `size:*`/`high-risk` labels и sticky-отчёт) | Единственное исключение для `pull_request_target`: workflow всегда чекаутит `main` (`ref: main`, без override repository, cache и PR-кода) и исполняет только `scripts/ci/pr-metadata.js` из default branch. Скрипт читает PR/diff-метаданные, комментарии и список workflow runs через GitHub API как данные, проверяет открытый PR, совпадение head SHA с событием, что текущий run не устарел, полный пагинированный список файлов и `changed_files`; при stale/incomplete данных ничего не пишет. Job `analyze` — read-only dry-run план и отчёт; job `apply` гейтится repository variable `PR_METADATA_APPLY=true` после review, имеет минимальный `pull-requests: write` (плюс `actions: read` для проверки актуальности run), обновляет только управляемое семейство `size:*` (ровно один label или ни одного для unrated), add-only добавляет `high-risk` по versioned risk rules (ручное снятие остаётся за мейнтейнером), сохраняет ручные labels и обновляет только свой sticky-комментарий (marker + проверка bot author, дедупликация bot-копий, человеческие комментарии не трогаются). Raw PR title/body в отчёт и команды не интерполируются. |
| `pull_request_target` (кроме `pr-metadata.yml`), `workflow_run` | Не используются | Запрещены политикой `scripts/ci/workflow-policy.js` и негативными тестами; `pr-metadata.yml` проходит отдельную проверку `assertTrustedPrMetadataWorkflow`. |

Любой PR-контекст (включая fork, stale/closed PR, подменённые `workflow_run`/`TAG`/репозиторий) отклоняется как вход publisher; это покрыто негативными тестами `test/ci-security.test.js` и fixtures в `test/fixtures/ci/`. Политика workflow проверяет отсутствие запрещённых triggers, секретов, write-all, self-hosted runners и `persist-credentials: true`.

### Ограничения защиты same-repo PR

- PR из ветки того же репозитория (same-repo) запускает `pull_request` с токеном базового репозитория, ограниченным job permissions (`contents: read`), без секретов. Это не изолирует его от базового repo так же строго, как fork: collaborator с push-доступом уже является доверенным, но его код всё равно должен проходить ревью и обязательные checks.
- `pull_request` выполняет код PR на GitHub-hosted runner; не добавляйте в candidate workflows секреты, write permissions, self-hosted runners или общий изменяемый cache. Для PR npm cache намеренно отключён.
- Защита от публикации непроверенного кода опирается на rulesets: обязательный PR и checks для `main`, запрет force-push/update/delete защищённых тегов, immutable releases. Без этих настроек workflow-гарантий недостаточно.
- Реальный fork PR и настройки GitHub проверить из репозитория автоматически нельзя — это ручная проверка владельца (см. ниже).

### Ручные настройки GitHub (владелец)

Поддерживайте включёнными:

- **Actions → General**: default `GITHUB_TOKEN` permissions = `Read repository contents and packages permissions`; `sha_pinning_required: true`; fork pull request workflows: approval для всех внешних контрибьюторов (как минимум first-time contributors), отключённая отправка write-токенов в PR workflows; не разрешать Actions создавать/одобрять PR без явной необходимости.
- **Rulesets**: для `main` — запрет deletion/non-fast-forward, обязательный PR, required checks `verify-26`, `verify-24`, `gitleaks`, `workflow-security`, `links`, `dependency-review`, `codeql`; `performance-report` initially advisory (не required), включается в required checks после стабилизации baseline и review бюджетов по процессу в [DEVELOPER_GUIDE.md](DEVELOPER_GUIDE.md#performance-budgets); для `refs/tags/v*` — запрет deletion/non-fast-forward/update. Отдельно ограничьте, кто может создавать теги и пушить в `main`.
- **Immutable releases**, secret scanning и push protection, Dependabot alerts/security updates, CodeQL default/code scanning с `security-extended` не отключать.
- **PR metadata report/labels (активация после review)**: один раз создайте в репозитории labels `size:XS`…`size:XXL` и `high-risk` из definitions-as-code в `scripts/ci/pr-metadata.js` (`SIZE_LABEL_DEFINITIONS` и `HIGH_RISK_LABEL_DEFINITION`: name/color/description). До активации workflow работает только в dry-run (`analyze`), сверьте план и отчёт в логах PR. После review включите запись, задав repository variable `PR_METADATA_APPLY=true` (Settings → Secrets and variables → Actions → Variables); до этого job `apply` пропускается и write-токен не используется. Для отключения записи снимите/измените variable. `high-risk` — эвристический advisory-сигнал, не полноценный security audit; workflow его только добавляет и не снимает. Пороги, правила классификации и sticky-отчёт — в [DEVELOPER_GUIDE.md](DEVELOPER_GUIDE.md#pr-size-labels).
- **Проверка fork PR вручную**: создайте тестовый PR из внешнего fork и убедитесь, что он требует approval, не получает secrets, candidate jobs выполняют только `contents: read` без npm cache, а `codeql` загружает SARIF в рамках штатной code scanning модели; затем закройте PR без merge. Отметьте факт и дату проверки в PR/issue.
