/**
 * API клиент для взаимодействия с remanga.org и зеркалом реманга.орг
 */

class ApiClient {
  constructor() {
    this.baseURL = ApiClient.resolveBaseURL(window.location.hostname);
    this.token = null;
    this.requestCount = 0;
    this.lastRequestTime = 0;
  }

  static resolveBaseURL(hostname) {
    if (validators.isMirrorHost(hostname)) {
      return 'https://api.xn--80aaig9ahr.xn--c1avg';
    }
    return 'https://api.remanga.org';
  }

  static readAuthToken(cookieString) {
    const cookies = String(cookieString || '').split(';');
    const values = {};
    cookies.forEach(cookie => {
      const separator = cookie.indexOf('=');
      if (separator === -1) {
        return;
      }
      const name = cookie.slice(0, separator).trim();
      if (name === 'auth:token' || name === 'token') {
        values[name] = cookie.slice(separator + 1).trim();
      }
    });

    for (const raw of [values['auth:token'], values.token]) {
      if (!raw) {
        continue;
      }
      try {
        return decodeURIComponent(raw);
      } catch {
        // Некорректный percent-encoding: пробуем fallback token.
      }
    }

    return null;
  }

  /**
   * Извлечение токена из cookie
   */
  extractToken() {
    const token = ApiClient.readAuthToken(document.cookie);
    if (!token) {
      throw new Error('Пользователь не авторизован');
    }

    if (!validators.isValidToken(token)) {
      throw new Error('Невалидный токен авторизации');
    }

    return token;
  }

  /**
   * Инициализация клиента
   */
  init() {
    try {
      this.token = this.extractToken();
      logger.info('API клиент инициализирован');
    } catch (error) {
      logger.error('Ошибка инициализации API клиента:', error);
      throw error;
    }
  }

  /**
   * Rate limiting - задержка между запросами
   */
  async rateLimit() {
    const now = Date.now();
    const timeSinceLastRequest = now - this.lastRequestTime;
    const minDelay = 300;

    if (timeSinceLastRequest < minDelay) {
      const delay = minDelay - timeSinceLastRequest;
      await new Promise(resolve => setTimeout(resolve, delay));
    }

    this.lastRequestTime = Date.now();
    this.requestCount++;
  }

  /**
   * Базовый метод для выполнения запросов
   */
  async request(endpoint, options = {}) {
    if (typeof endpoint !== 'string' || !endpoint.startsWith('/')) {
      throw new Error('Невалидный API endpoint');
    }

    if (typeof options !== 'object' || options === null || Array.isArray(options)) {
      throw new Error('Невалидные параметры API запроса');
    }

    const responseType = options.responseType || 'json';
    if (!['json', 'text'].includes(responseType)) {
      throw new Error('Невалидный responseType');
    }

    await this.rateLimit();

    const url = `${this.baseURL}${endpoint}`;
    const method = options.method || 'GET';

    return new Promise((resolve, reject) => {
      GM.xmlHttpRequest({
        method: method,
        url: url,
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${this.token}`,
          ...options.headers
        },
        data: options.body ? JSON.stringify(options.body) : undefined,
        timeout: 15000,
        onload: (response) => {
          if (response.status >= 200 && response.status < 300) {
            try {
              resolve(this.parseResponse(response, responseType));
            } catch (error) {
              reject(error);
            }
          } else {
            const error = this.createApiError(response);
            logger.error('API ошибка:', error.message);
            reject(error);
          }
        },
        onerror: (error) => {
          logger.error('Сетевая ошибка:', error);
          reject(new Error('Сетевая ошибка'));
        },
        ontimeout: () => {
          logger.error('Таймаут запроса');
          reject(new Error('Таймаут запроса'));
        }
      });
    });
  }

  parseResponse(response, responseType) {
    if (response.status === 204 || response.responseText === '') {
      return null;
    }

    if (responseType === 'text') {
      return response.responseText;
    }

    try {
      return JSON.parse(response.responseText);
    } catch (error) {
      throw new Error(`API вернул невалидный JSON: ${this.sanitizeResponseBody(response.responseText)}`, { cause: error });
    }
  }

  createApiError(response) {
    const body = this.sanitizeResponseBody(response.responseText);
    const suffix = body ? `: ${body}` : '';
    return new Error(`API ошибка ${response.status}${suffix}`);
  }

  sanitizeResponseBody(body) {
    if (typeof body !== 'string') {
      return '';
    }

    return body
      .replace(/[\r\n\t]+/g, ' ')
      .replace(/\s{2,}/g, ' ')
      .trim()
      .slice(0, 500);
  }

  static isPlainObject(value) {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
  }

  static isPaginationValue(value) {
    return value === null ||
      (typeof value === 'number' && Number.isInteger(value) && value >= 0) ||
      (typeof value === 'string' && value.trim().length > 0);
  }

  assertSuccessResponse(data, label) {
    if (data === null || ApiClient.isPlainObject(data)) {
      return data;
    }

    throw new Error(`Неожиданный формат ответа API: ${label}`);
  }

  assertChaptersResponse(data) {
    if (!ApiClient.isPlainObject(data) ||
      !ApiClient.isPaginationValue(data.next) ||
      !ApiClient.isPaginationValue(data.previous) ||
      !Array.isArray(data.results) ||
      !data.results.every(chapter => ApiClient.isPlainObject(chapter) && validators.isChapterId(chapter.id))) {
      throw new Error('Неожиданный формат ответа API: список глав');
    }

    return data;
  }

  assertCurrentUserResponse(data) {
    const id = ApiClient.isPlainObject(data) ? (data.id ?? data.user?.id ?? data.data?.id) : null;
    if (!ApiClient.isPlainObject(data) || !validators.isChapterId(id)) {
      throw new Error('Неожиданный формат ответа API: текущий пользователь');
    }

    return data;
  }

  assertCatalogResponse(data) {
    if (!ApiClient.isPlainObject(data) ||
      !Array.isArray(data.results) ||
      !data.results.every(title => ApiClient.isPlainObject(title) &&
        typeof title.dir === 'string' &&
        typeof title.is_forbidden === 'boolean')) {
      throw new Error('Неожиданный формат ответа API: каталог');
    }

    return data;
  }

  /**
   * Отметка главы как прочитанной
   */
  async markChapterAsRead(chapterId) {
    const validId = validators.sanitizeChapterId(chapterId);
    logger.debug(`Отметка главы ${validId} как прочитанной`);

    const data = await this.request('/api/activity/views/', {
      method: 'POST',
      body: { chapter: validId }
    });
    return this.assertSuccessResponse(data, 'отметка главы');
  }

  /**
   * Лайк глав (поддерживает массовую операцию)
   */
  async likeChapters(chapterIds) {
    const validIds = validators.sanitizeChapterIds(chapterIds);
    logger.debug('Лайк глав:', validIds);

    const data = await this.request('/api/activity/votes/', {
      method: 'POST',
      body: { chapter_ids: validIds }
    });
    return this.assertSuccessResponse(data, 'лайк глав');
  }

  async commentChapter(chapterId, text) {
    const validId = validators.sanitizeChapterId(chapterId);
    const validText = validators.sanitizeCommentText(text);
    logger.debug(`Комментарий к главе ${validId}`);

    const data = await this.request('/api/v3/activity/comments/', {
      method: 'POST',
      body: {
        text: validText,
        is_pinned: false,
        target_type: 'chapter',
        target_id: validId,
        page: -1
      }
    });
    return this.assertSuccessResponse(data, 'комментарий');
  }

  /**
   * Получение информации о главах
   */
  async getChapters(branchId, page = 1) {
    const validBranchId = validators.sanitizeChapterId(branchId);
    const validPage = Number(String(page).trim());

    if (!Number.isInteger(validPage) || validPage < 1 || validPage > 9999) {
      throw new Error(`Невалидная страница глав: ${page}`);
    }

    const params = new URLSearchParams({
      branch_id: validBranchId.toString(),
      user_data: '1',
      ordering: '-index',
      page: validPage.toString()
    });

    const data = await this.request(`/api/v2/titles/chapters/?${params.toString()}`);
    return this.assertChaptersResponse(data);
  }

  /**
   * Получение текущего пользователя
   */
  async getCurrentUser() {
    const data = await this.request('/api/v2/users/current/');
    return this.assertCurrentUserResponse(data);
  }

  async getCatalogPage(page = 1, count = 1) {
    const validPage = Number(String(page).trim());
    const validCount = Number(String(count).trim());

    if (!Number.isInteger(validPage) || validPage < 1 || validPage > 999) {
      throw new Error(`Невалидная страница каталога: ${page}`);
    }

    if (!Number.isInteger(validCount) || validCount < 1 || validCount > 30) {
      throw new Error(`Невалидный размер страницы каталога: ${count}`);
    }

    const params = new URLSearchParams({
      count: validCount.toString(),
      ordering: '-score',
      page: validPage.toString(),
      unstrict_search_fields: 'genres'
    });

    params.append('unstrict_search_fields', 'categories');

    const data = await this.request(`/api/v2/search/catalog/?${params.toString()}`);
    return this.assertCatalogResponse(data);
  }

  async getRandomTitle() {
    const maxPage = 999;
    const minPage = 1;

    for (let attempt = 0; attempt < 5; attempt++) {
      const randomPage = Math.floor(Math.random() * (maxPage - minPage + 1)) + minPage;
      try {
        const data = await this.getCatalogPage(randomPage, 1);
        const title = Array.isArray(data?.results) ? data.results[0] : null;

        if (title && !title.is_forbidden && typeof title.dir === 'string' && title.dir.trim()) {
          return title;
        }
      } catch (error) {
        logger.warn(`Не удалось получить случайный тайтл со страницы ${randomPage}:`, error);
      }
    }

    const fallbackData = await this.getCatalogPage(1, 30);
    const titles = Array.isArray(fallbackData?.results)
      ? fallbackData.results.filter(title => !title.is_forbidden && typeof title.dir === 'string' && title.dir.trim())
      : [];

    if (titles.length === 0) {
      throw new Error('Каталог не вернул доступные тайтлы');
    }

    const randomIndex = Math.floor(Math.random() * titles.length);
    return titles[randomIndex];
  }

  /**
   * Статистика запросов
   */
  getStats() {
    return {
      requestCount: this.requestCount,
      lastRequestTime: this.lastRequestTime
    };
  }
}
