# Контрактные тесты API ReManga

[← Документация](README.md) · [Архитектура](ARCHITECTURE.md)

Офлайн-тесты в `test/api-contract.test.js` фиксируют контракт `ApiClient` с API ReManga без обращения к сети. Запросы перехватываются через mock `GM.xmlHttpRequest` из `test/helpers/api-harness.js`; тесты работают от синтетического токена и не требуют аккаунта, cookies или доступа к сайту.

## Покрываемые endpoints и поля

| Метод и endpoint | Запрос | Проверяемые ответные поля / контракт |
| --- | --- | --- |
| `GET /api/v2/titles/chapters/` | `branch_id`, `user_data=1`, `ordering=-index`, `page` | Пагинация `next`/`previous`, массив `results`; поля главы `id`, `rated`, `viewed`, `score`, `chapter`, `tome`, `name`, `is_bought`, `is_free_today`, `is_published`, `is_paid`, `price`, `upload_date` |
| `GET /api/v2/users/current/` | без тела | `id` (также поддерживаются `user.id` и `data.id`), `username`, `email`, `is_premium` |
| `GET /api/v2/search/catalog/` | `count`, `ordering=-score`, `page`, `unstrict_search_fields=genres`, `unstrict_search_fields=categories` | `count`, `next`, `previous`, `results[]` с `id`, `dir`, `title`, `is_forbidden`; `getRandomTitle()` отбрасывает `is_forbidden` и пустой `dir`, делает fallback и сообщает об отсутствии доступных тайтлов |
| `GET /api/v2/users/{id}/` | путь с ID пользователя | Поля профиля для тултипа: `id`, `username`, `avatar.high`, `avatar.low`, `level`, `chapters_read`, `main_club.name`, `is_online` |
| `POST /api/activity/views/` | `{ "chapter": id }` | `204 No Content` → `null`; также принимается JSON-объект |
| `POST /api/activity/votes/` | `{ "chapter_ids": [id, ...] }` | `204 No Content` → `null`; также принимается JSON-объект |
| `POST /api/v3/activity/comments/` | `{ "text", "is_pinned": false, "target_type": "chapter", "target_id", "page": -1 }` | `204 No Content` → `null`; также принимается JSON-объект |

Для каждого endpoint проверяются host-aware URL (`api.remanga.org` и `api.xn--80aaig9ahr.xn--c1avg`), метод, тело, таймаут 15 с, безопасные заголовки (`Content-Type: application/json`, `Authorization: Bearer <синтетический токен>`), валидация входных данных до отправки и failure contract:

- `204` и пустой успешный ответ возвращают `null`;
- non-2xx отклоняются с `API ошибка <status>: <очищенное тело>`;
- невалидный JSON отклоняется с `API вернул невалидный JSON: <очищенное тело>` и сохраняет причину;
- сетевая ошибка и таймаут дают `Сетевая ошибка` и `Таймаут запроса`;
- неожиданная форма ответа (`{}`, массив, отсутствие обязательных полей, неверные типы) отклоняется с `Неожиданный формат ответа API: ...`;
- невалидные endpoint, options, `responseType`, ID глав, страницы, текст комментария и токен отклоняются до вызова сети.

## Fixtures

Fixtures лежат в `test/fixtures/api/`:

- `chapters-page-1.json`, `chapters-page-2.json` — две страницы списка глав;
- `current-user.json` — текущий пользователь;
- `catalog-page.json` — каталог с разрешённым и запрещённым тайтлом;
- `user-profile.json` — профиль для тултипа.

Все данные синтетические: ID в диапазоне `1000..9999`, email только на `@example.invalid`, нейтральные строки `Demo ...`. Тест `API fixtures не содержат секретов, PII и production-подобных данных` проверяет fixtures на токены, cookie/auth-поля, JWT-подобные строки, известные примеры production ID, домены ReManga и несинтетические email.

## Как обновлять fixtures безопасно

Не сохраняйте сырые ответы API, HAR, cookies, `localStorage`, токены, логи и скриншоты реального аккаунта. Fixtures собираются вручную или из документированного формата и обезличиваются до коммита:

1. Оставляйте только поля, перечисленные в таблице выше; не добавляйте персональные данные, реальные названия/тексты, историю чтения, комментарии и вложения.
2. Используйте синтетические ID `1000..9999`, нейтральные строки и email только на `@example.invalid`; не копируйте числовые ID из production-примеров и документации.
3. Не добавляйте реальные домены, URL аккаунтов, пути к аватарам/контенту реальных пользователей и любые поля с токенами, паролями или cookie.
4. Если документированный формат API изменился, обновите fixture и соответствующие проверки формы/полей в `test/api-contract.test.js`. Тест формы должен падать при отсутствии поля или изменении его типа.
5. Запустите `node --test test/api-contract.test.js` и `npm test`; оба запуска должны проходить офлайн, без сети и аккаунта.

Автотесты никогда не выполняют реальные write-запросы (отметка, лайк, комментарий). Проверка поведения с реальным API — только отдельный ручной smoke на собственном аккаунте с ограниченным набором глав и соблюдением правил сайта; не используйте automated-тесты для записи на production.
