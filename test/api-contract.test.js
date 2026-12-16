const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {
  API_FIXTURE_DIR,
  API_HOSTS,
  TEST_TOKEN,
  createApiHarness,
  emptyResponse,
  jsonResponse,
  listApiFixtures,
  loadApiFixture,
  rawResponse
} = require('./helpers/api-harness');

const SAFE_HEADERS = {
  'Content-Type': 'application/json',
  Authorization: `Bearer ${TEST_TOKEN}`
};

function assertFields(value, schema, label) {
  assert.ok(value !== null && typeof value === 'object' && !Array.isArray(value), `${label}: ожидался объект`);
  Object.entries(schema).forEach(([field, check]) => {
    assert.ok(Object.prototype.hasOwnProperty.call(value, field), `${label}: отсутствует поле ${field}`);
    assert.ok(check(value[field]), `${label}.${field}: дрейф типа или значения (${JSON.stringify(value[field])})`);
  });
  return value;
}

const isBoolean = value => typeof value === 'boolean';
const isInteger = value => Number.isInteger(value);
const isPositiveInteger = value => isInteger(value) && value > 0;
const isNonEmptyString = value => typeof value === 'string' && value.trim().length > 0;
const isString = value => typeof value === 'string';
const isBooleanOrNull = value => value === null || isBoolean(value);
const isPaginationValue = value => value === null || isPositiveInteger(value);

function assertChapterShape(chapter, label) {
  return assertFields(chapter, {
    id: isPositiveInteger,
    rated: isBoolean,
    viewed: isBooleanOrNull,
    score: value => isInteger(value) && value >= 0,
    chapter: isNonEmptyString,
    tome: value => isInteger(value) && value >= 0,
    name: isString,
    is_bought: isBoolean,
    is_free_today: isBoolean,
    is_published: isBoolean,
    is_paid: isBoolean,
    price: isString,
    upload_date: isNonEmptyString
  }, label);
}

function assertChaptersPageShape(page, label) {
  assertFields(page, {
    next: isPaginationValue,
    previous: isPaginationValue,
    results: Array.isArray
  }, label);
  page.results.forEach((chapter, index) => assertChapterShape(chapter, `${label}.results[${index}]`));
  return page;
}

function assertCurrentUserShape(user, label) {
  return assertFields(user, {
    id: isPositiveInteger,
    username: isNonEmptyString,
    email: value => typeof value === 'string' && value.endsWith('@example.invalid'),
    is_premium: isBoolean
  }, label);
}

function assertCatalogShape(catalog, label) {
  assertFields(catalog, {
    count: isPositiveInteger,
    next: isPaginationValue,
    previous: isPaginationValue,
    results: Array.isArray
  }, label);
  catalog.results.forEach((title, index) => {
    assertFields(title, {
      id: isPositiveInteger,
      dir: isNonEmptyString,
      title: isNonEmptyString,
      is_forbidden: isBoolean
    }, `${label}.results[${index}]`);
  });
  return catalog;
}

function assertProfileShape(profile, label) {
  assertFields(profile, {
    id: isPositiveInteger,
    username: isNonEmptyString,
    avatar: value => value !== null && typeof value === 'object' && !Array.isArray(value),
    level: isInteger,
    chapters_read: value => isInteger(value) && value >= 0,
    main_club: value => value !== null && typeof value === 'object' && !Array.isArray(value),
    is_online: isBoolean
  }, label);
  assertFields(profile.avatar, {
    high: isNonEmptyString,
    low: isNonEmptyString
  }, `${label}.avatar`);
  assertFields(profile.main_club, {
    name: isNonEmptyString
  }, `${label}.main_club`);
  return profile;
}

function assertRequestShape(request, host, { method = 'GET', path, body } = {}) {
  assert.equal(request.method, method);
  assert.equal(request.url, `${host.baseURL}${path}`);
  assert.deepEqual(request.headers, SAFE_HEADERS);
  assert.equal(request.timeout, 15000);
  assert.equal(request.data, body === undefined ? undefined : JSON.stringify(body));
}

function collectStrings(value, strings = []) {
  if (typeof value === 'string') {
    strings.push(value);
  } else if (Array.isArray(value)) {
    value.forEach(item => collectStrings(item, strings));
  } else if (value !== null && typeof value === 'object') {
    Object.values(value).forEach(item => collectStrings(item, strings));
  }
  return strings;
}

function collectIds(value, ids = []) {
  if (Array.isArray(value)) {
    value.forEach(item => collectIds(item, ids));
  } else if (value !== null && typeof value === 'object') {
    Object.entries(value).forEach(([key, item]) => {
      if ((key === 'id' || key.endsWith('_id')) && Number.isInteger(item)) {
        ids.push(item);
      }
      collectIds(item, ids);
    });
  }
  return ids;
}

test('API fixtures соответствуют ожидаемой форме ответов', () => {
  const page1 = assertChaptersPageShape(loadApiFixture('chapters-page-1.json'), 'chapters-page-1');
  const page2 = assertChaptersPageShape(loadApiFixture('chapters-page-2.json'), 'chapters-page-2');
  assert.equal(page1.next, 2);
  assert.equal(page1.previous, null);
  assert.equal(page1.results.length, 2);
  assert.equal(page2.next, null);
  assert.equal(page2.previous, 1);
  assert.equal(page2.results.length, 1);

  assertCurrentUserShape(loadApiFixture('current-user.json'), 'current-user');

  const catalog = assertCatalogShape(loadApiFixture('catalog-page.json'), 'catalog-page');
  assert.equal(catalog.results[0].is_forbidden, false);
  assert.equal(catalog.results[1].is_forbidden, true);

  assertProfileShape(loadApiFixture('user-profile.json'), 'user-profile');
});

test('API fixtures не содержат секретов, PII и production-подобных данных', () => {
  const files = listApiFixtures();
  assert.ok(files.length >= 5);

  const forbiddenPatterns = [
    /Bearer\s+[A-Za-z0-9._-]{10,}/i,
    /eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/,
    /(auth:token|password|secret|cookie)\s*[:=]/i,
    /^[A-Za-z0-9_-]{40,}$/,
    /(2676440|1926137)/,
    /^(?:https?:\/\/)?(?:[a-z0-9-]+\.)*remanga\.org(?::\d+)?(?:\/.*)?$/i,
    /^(?:https?:\/\/)?(?:[a-z0-9-]+\.)*xn--80aaig9ahr\.xn--c1avg(?::\d+)?(?:\/.*)?$/i
  ];
  const emailPattern = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;

  files.forEach(fileName => {
    const fixture = loadApiFixture(fileName);
    const rawFixture = fs.readFileSync(path.join(API_FIXTURE_DIR, fileName), 'utf8');
    assert.doesNotMatch(rawFixture, /"(token|password|secret|cookie|authorization)"\s*:/i, `${fileName}: поле секрета`);
    const strings = collectStrings(fixture);
    strings.forEach(value => {
      forbiddenPatterns.forEach(pattern => {
        assert.doesNotMatch(value, pattern, `${fileName}: подозрительное значение ${value}`);
      });
      const emails = value.match(emailPattern) || [];
      emails.forEach(email => {
        assert.ok(email.endsWith('@example.invalid'), `${fileName}: несинтетический email ${email}`);
      });
    });

    const ids = collectIds(fixture);
    assert.ok(ids.length > 0, `${fileName}: ожидались synthetic ID`);
    ids.forEach(id => {
      assert.ok(id >= 1000 && id <= 9999, `${fileName}: ID ${id} вне синтетического диапазона 1000..9999`);
    });
  });
});

for (const host of API_HOSTS) {
  test(`[${host.name}] GET /api/v2/titles/chapters/ читает главы и пагинацию`, async t => {
    const page1 = loadApiFixture('chapters-page-1.json');
    const page2 = loadApiFixture('chapters-page-2.json');
    const responses = [jsonResponse(page1), jsonResponse(page2)];
    const { client, requests } = createApiHarness(t, host, index => responses[index]);

    assert.deepEqual(assertChaptersPageShape(await client.getChapters(1001, 1), 'page 1'), page1);
    assert.deepEqual(assertChaptersPageShape(await client.getChapters(1001, 2), 'page 2'), page2);
    assert.equal(requests.length, 2);
    assertRequestShape(requests[0], host, {
      path: '/api/v2/titles/chapters/?branch_id=1001&user_data=1&ordering=-index&page=1'
    });
    assertRequestShape(requests[1], host, {
      path: '/api/v2/titles/chapters/?branch_id=1001&user_data=1&ordering=-index&page=2'
    });
  });

  test(`[${host.name}] getChapters валидирует branchId и page до запроса`, async t => {
    const { client, requests } = createApiHarness(t, host, () => jsonResponse({}));

    for (const invalidId of [0, -1, 'abc', 1.5, null]) {
      await assert.rejects(client.getChapters(invalidId, 1), /Невалидный ID главы/);
    }
    for (const invalidPage of [0, -1, 10000, 'abc', 1.5]) {
      await assert.rejects(client.getChapters(1001, invalidPage), /Невалидная страница глав/);
    }
    assert.equal(requests.length, 0);
  });

  test(`[${host.name}] getChapters отклоняет неожиданный формат ответа`, async t => {
    const responses = [
      jsonResponse({ results: [] }),
      jsonResponse({ next: null, previous: null, results: 'bad' }),
      jsonResponse({ next: null, previous: null, results: [{ id: 0 }] }),
      emptyResponse(204)
    ];
    const { client, requests } = createApiHarness(t, host, index => responses[index]);

    for (let index = 0; index < responses.length; index++) {
      await assert.rejects(client.getChapters(1001, 1), /Неожиданный формат ответа API: список глав/);
    }
    assert.equal(requests.length, responses.length);
  });

  test(`[${host.name}] GET /api/v2/users/current/ возвращает текущего пользователя`, async t => {
    const user = loadApiFixture('current-user.json');
    const { client, requests } = createApiHarness(t, host, () => jsonResponse(user));

    const result = await client.getCurrentUser();
    assert.deepEqual(assertCurrentUserShape(result, 'current user'), user);
    assert.equal(requests.length, 1);
    assertRequestShape(requests[0], host, { path: '/api/v2/users/current/' });
  });

  test(`[${host.name}] getCurrentUser отклоняет неожиданный формат ответа`, async t => {
    const responses = [
      jsonResponse({}),
      jsonResponse({ id: 0 }),
      jsonResponse([]),
      jsonResponse(null)
    ];
    const { client } = createApiHarness(t, host, index => responses[index]);

    for (let index = 0; index < responses.length; index++) {
      await assert.rejects(client.getCurrentUser(), /Неожиданный формат ответа API: текущий пользователь/);
    }
  });

  test(`[${host.name}] GET /api/v2/search/catalog/ возвращает каталог`, async t => {
    const catalog = loadApiFixture('catalog-page.json');
    const { client, requests } = createApiHarness(t, host, () => jsonResponse(catalog));

    const result = await client.getCatalogPage(2, 5);
    assert.deepEqual(assertCatalogShape(result, 'catalog'), catalog);
    assert.equal(requests.length, 1);
    assertRequestShape(requests[0], host, {
      path: '/api/v2/search/catalog/?count=5&ordering=-score&page=2&unstrict_search_fields=genres&unstrict_search_fields=categories'
    });
  });

  test(`[${host.name}] getRandomTitle пропускает запрещенные тайтлы и использует fallback`, async t => {
    const catalog = loadApiFixture('catalog-page.json');
    const emptyPage = { next: null, previous: null, results: [] };
    const responses = [
      jsonResponse(emptyPage),
      jsonResponse(emptyPage),
      jsonResponse(emptyPage),
      jsonResponse(emptyPage),
      jsonResponse(emptyPage),
      jsonResponse(catalog)
    ];
    const originalRandom = Math.random;
    Math.random = () => 0;
    t.after(() => {
      Math.random = originalRandom;
    });

    const { client, requests } = createApiHarness(t, host, index => responses[index]);
    const title = await client.getRandomTitle();

    assert.deepEqual(title, catalog.results[0]);
    assert.equal(requests.length, 6);
    assertRequestShape(requests[0], host, {
      path: '/api/v2/search/catalog/?count=1&ordering=-score&page=1&unstrict_search_fields=genres&unstrict_search_fields=categories'
    });
    assertRequestShape(requests[5], host, {
      path: '/api/v2/search/catalog/?count=30&ordering=-score&page=1&unstrict_search_fields=genres&unstrict_search_fields=categories'
    });
  });

  test(`[${host.name}] getRandomTitle сообщает, когда каталог не вернул доступные тайтлы`, async t => {
    const emptyPage = { next: null, previous: null, results: [] };
    const originalRandom = Math.random;
    Math.random = () => 0;
    t.after(() => {
      Math.random = originalRandom;
    });

    const { client, requests } = createApiHarness(t, host, () => jsonResponse(emptyPage));
    await assert.rejects(client.getRandomTitle(), /Каталог не вернул доступные тайтлы/);
    assert.equal(requests.length, 6);
  });

  test(`[${host.name}] getCatalogPage отклоняет неожиданный формат ответа`, async t => {
    const responses = [
      jsonResponse({ results: 'bad' }),
      jsonResponse({ results: [{ id: 3001, dir: 'demo', is_forbidden: 'false' }] }),
      emptyResponse(204)
    ];
    const { client, requests } = createApiHarness(t, host, index => responses[index]);

    for (let index = 0; index < responses.length; index++) {
      await assert.rejects(client.getCatalogPage(1, 1), /Неожиданный формат ответа API: каталог/);
    }
    assert.equal(requests.length, responses.length);
  });

  test(`[${host.name}] GET /api/v2/users/:id/ возвращает профиль для тултипа`, async t => {
    const profile = loadApiFixture('user-profile.json');
    const { client, requests } = createApiHarness(t, host, () => jsonResponse(profile));

    const result = await client.request('/api/v2/users/2001/');
    assert.deepEqual(assertProfileShape(result, 'profile'), profile);
    assert.equal(requests.length, 1);
    assertRequestShape(requests[0], host, { path: '/api/v2/users/2001/' });
  });

  test(`[${host.name}] POST /api/activity/views/ отмечает главу прочитанной`, async t => {
    const { client, requests } = createApiHarness(t, host, () => emptyResponse(204));

    const result = await client.markChapterAsRead(4001);
    assert.equal(result, null);
    assert.equal(requests.length, 1);
    assertRequestShape(requests[0], host, {
      method: 'POST',
      path: '/api/activity/views/',
      body: { chapter: 4001 }
    });
  });

  test(`[${host.name}] markChapterAsRead валидирует ID и формат ответа`, async t => {
    let response = emptyResponse(204);
    const { client, requests } = createApiHarness(t, host, () => response);

    for (const invalidId of [0, -1, 'abc', 1.5]) {
      await assert.rejects(client.markChapterAsRead(invalidId), /Невалидный ID главы/);
    }
    assert.equal(requests.length, 0);

    response = jsonResponse([]);
    await assert.rejects(client.markChapterAsRead(4001), /Неожиданный формат ответа API: отметка главы/);
  });

  test(`[${host.name}] POST /api/activity/votes/ лайкает главы`, async t => {
    const { client, requests } = createApiHarness(t, host, () => emptyResponse(204));

    const result = await client.likeChapters([4001, 4002]);
    assert.equal(result, null);
    assert.equal(requests.length, 1);
    assertRequestShape(requests[0], host, {
      method: 'POST',
      path: '/api/activity/votes/',
      body: { chapter_ids: [4001, 4002] }
    });
  });

  test(`[${host.name}] likeChapters валидирует список ID и формат ответа`, async t => {
    let response = emptyResponse(204);
    const { client, requests } = createApiHarness(t, host, () => response);
    const invalidCases = [
      { input: '4001', pattern: /массивом/ },
      { input: [], pattern: /пустым/ },
      { input: [4001, 0], pattern: /Невалидный ID главы/ }
    ];
    for (const { input, pattern } of invalidCases) {
      await assert.rejects(client.likeChapters(input), pattern);
    }
    assert.equal(requests.length, 0);

    response = jsonResponse('ok');
    await assert.rejects(client.likeChapters([4001]), /Неожиданный формат ответа API: лайк глав/);
  });

  test(`[${host.name}] POST /api/v3/activity/comments/ отправляет комментарий`, async t => {
    const { client, requests } = createApiHarness(t, host, () => emptyResponse(204));

    const result = await client.commentChapter(4001, '  Synthetic comment text  ');
    assert.equal(result, null);
    assert.equal(requests.length, 1);
    assertRequestShape(requests[0], host, {
      method: 'POST',
      path: '/api/v3/activity/comments/',
      body: {
        text: 'Synthetic comment text',
        is_pinned: false,
        target_type: 'chapter',
        target_id: 4001,
        page: -1
      }
    });
  });

  test(`[${host.name}] commentChapter валидирует вход и формат ответа`, async t => {
    let response = emptyResponse(204);
    const { client, requests } = createApiHarness(t, host, () => response);
    const invalidCases = [
      { chapterId: 0, text: 'Synthetic comment', pattern: /Невалидный ID главы/ },
      { chapterId: 4001, text: '', pattern: /не может быть пустым/ },
      { chapterId: 4001, text: '   ', pattern: /не может быть пустым/ },
      { chapterId: 4001, text: 123, pattern: /должен быть строкой/ },
      { chapterId: 4001, text: 'a'.repeat(501), pattern: /не должен быть длиннее 500/ }
    ];
    for (const { chapterId, text, pattern } of invalidCases) {
      await assert.rejects(client.commentChapter(chapterId, text), pattern);
    }
    assert.equal(requests.length, 0);

    response = jsonResponse([]);
    await assert.rejects(client.commentChapter(4001, 'Synthetic comment'), /Неожиданный формат ответа API: комментарий/);
  });

  test(`[${host.name}] ApiClient возвращает null для 204 и пустого успешного ответа`, async t => {
    const responses = [emptyResponse(204), rawResponse(200, '')];
    const { client, requests } = createApiHarness(t, host, index => responses[index]);

    assert.equal(await client.request('/api/empty-204/'), null);
    assert.equal(await client.request('/api/empty-200/'), null);
    assert.equal(requests.length, 2);
    assertRequestShape(requests[0], host, { path: '/api/empty-204/' });
    assertRequestShape(requests[1], host, { path: '/api/empty-200/' });
  });

  test(`[${host.name}] ApiClient отклоняет HTTP ошибки с очищенным телом`, async t => {
    const longBody = 'Detail:\n\n  invalid\t request  ' + 'x'.repeat(600);
    const sanitizedLongBody = longBody
      .replace(/[\r\n\t]+/g, ' ')
      .replace(/\s{2,}/g, ' ')
      .trim()
      .slice(0, 500);
    const responses = [
      rawResponse(400, longBody),
      rawResponse(401, '{"detail":"denied"}'),
      rawResponse(500, '')
    ];
    const { client } = createApiHarness(t, host, index => responses[index]);

    await assert.rejects(client.request('/api/errors/'), error => {
      assert.equal(error.message, `API ошибка 400: ${sanitizedLongBody}`);
      assert.equal(error.message.includes('\n'), false);
      return true;
    });
    await assert.rejects(client.request('/api/errors/'), {
      message: 'API ошибка 401: {"detail":"denied"}'
    });
    await assert.rejects(client.request('/api/errors/'), {
      message: 'API ошибка 500'
    });
  });

  test(`[${host.name}] ApiClient отклоняет невалидный JSON с очищенным телом`, async t => {
    const { client } = createApiHarness(t, host, () => rawResponse(200, '<html>\n  not json\t'));

    await assert.rejects(client.request('/api/broken-json/'), error => {
      assert.equal(error.message, 'API вернул невалидный JSON: <html> not json');
      assert.ok(error.cause instanceof Error);
      return true;
    });
  });

  test(`[${host.name}] ApiClient обрабатывает сетевую ошибку и таймаут`, async t => {
    const responses = [{ type: 'error' }, { type: 'timeout' }];
    const { client, requests } = createApiHarness(t, host, index => responses[index]);

    await assert.rejects(client.request('/api/network/'), /Сетевая ошибка/);
    await assert.rejects(client.request('/api/timeout/'), /Таймаут запроса/);
    assert.equal(requests.length, 2);
  });

  test(`[${host.name}] request валидирует endpoint, options и responseType до сети`, async t => {
    const { client, requests } = createApiHarness(t, host, () => emptyResponse(204));

    for (const endpoint of ['api/no-slash', '', 123, null]) {
      await assert.rejects(client.request(endpoint), /Невалидный API endpoint/);
    }
    for (const options of [null, [], 'invalid']) {
      await assert.rejects(client.request('/api/valid/', options), /Невалидные параметры API запроса/);
    }
    await assert.rejects(client.request('/api/valid/', { responseType: 'blob' }), /Невалидный responseType/);
    assert.equal(requests.length, 0);
  });
}
