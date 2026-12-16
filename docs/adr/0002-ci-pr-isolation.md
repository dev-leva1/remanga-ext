---
status: accepted
---

# Изоляция CI для PR из публичных форков

## Решение

Candidate jobs (`ci.yml`, `codeql.yml`) выполняют код PR только через `pull_request` на GitHub-hosted runner без секретов, с минимальными permissions и `persist-credentials: false`; npm cache для PR отключён. `pull_request_target` по умолчанию запрещён политикой и тестами; `workflow_run` запрещён всегда. CodeQL сохраняет анализ fork PR и документирует единственное необходимое write-исключение `security-events: write`.

Единственный привилегированный publisher релиза — `release.yml` на защищённом теге `vX.Y.Z`. Он не использует PR-метаданные и artifacts. До установки зависимостей publisher отдельно чекаутит `main` в `trust/` и запускает оттуда `scripts/ci/validate-release-context.js`: проверяются репозиторий, событие `push`, тип/формат `refs/tags`, совпадение `TAG` с ref и вхождение коммита в историю `main` через GitHub compare API. Затем чекаутится тег, который обязан указывать на коммит из `main`; сборка и публикация идут из проверенного кода тега после полного CI.

Отдельное доверенное исключение — `pr-metadata.yml` на `pull_request_target` для advisory-меток `size:*`/`high-risk` и одного sticky-отчёта. Workflow всегда чекаутит только `main` по `ref: main` без PR-кода и работает лишь с GitHub API (`pull request`/`files`/`comments`/`labels`/`actions runs`): проверяет открытый PR, актуальность head SHA из события и workflow run, полный пагинированный список файлов и `changed_files`, не исполняет diff/скрипты/artifacts PR, не интерполирует raw title/body. Job `analyze` работает в dry-run с read-only permissions; job `apply` включается только repository variable `PR_METADATA_APPLY=true` после review и получает минимальные `pull-requests: write` и `actions: read`, обновляя только `size:*` и add-only `high-risk`, сохраняя ручные labels и обновляя только свой bot-комментарий с фиксированным marker (проверка автора, дедупликация bot-копий, человеческие комментарии не трогаются). Политика `scripts/ci/workflow-policy.js` допускает `pull_request_target` только через эту узкую проверку (`assertTrustedPrMetadataWorkflow`: `ref: main`, без override repository, cache и выражений в `run`).

## Рассмотренные варианты

- `pull_request_target` или `workflow_run` с write-token для комментариев/меток — отклонено как общий механизм: исполняет или смешивает недоверенный PR-код с привилегированным контекстом; допускается только узкий trusted publisher метаданных без чекаута PR-кода.
- Отказ от CodeQL на fork PR ради удаления `security-events: write` — отклонено: ослабляет security coverage; штатная модель code scanning безопаснее и документирована.
- Публикация по `workflow_run` после CI на `main` — отклонено: существующий tag-driven релиз уже требует защищённого тега и проверяет коммит в `main`, а `workflow_run` добавил бы лишнюю границу доверия и обход тегов.
- Полный запрет same-repo PR — невозможен на уровне `pull_request`: collaborator с push-доступом уже доверен; защита обеспечивается read-only permissions, ревью и rulesets.

## Последствия

- Нужны ручные GitHub settings: read-only default token, fork approval, SHA pinning, rulesets для `main`/тегов, immutable releases, secret scanning и Dependabot; список — в [SECURITY.md](../SECURITY.md).
- Нельзя добавлять `pull_request_target`/`workflow_run`, секреты или write permissions в candidate workflows без пересмотра ADR и негативных тестов; `pull_request_target` разрешён только для `pr-metadata.yml` через `assertTrustedPrMetadataWorkflow`.
- Негативные fixtures и тесты (`test/ci-security.test.js`, `test/pr-metadata.test.js`, `test/fixtures/ci/`) покрывают fork, stale/closed PR, подмену репозитория/tag/workflow_run/checkout, commit не из `main`, malicious workflows, неполные API-данные и повторный запуск.
- Реальный fork PR и настройки GitHub остаются ручной проверкой владельца.
