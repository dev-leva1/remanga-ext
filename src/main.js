/**
 * Главный файл расширения
 * Точка входа и координация всех компонентов
 */

class RemangaExtension {
  constructor() {
    this.config = null;
    this.api = null;
    this.statistics = null;
    this.chapterManager = null;
    this.autoLiker = null;
    this.autoCommenter = null;
    this.notifications = null;
    this.settingsPanel = null;
    this.updateChecker = null;
    this.progressModal = null;
    this.headerCustomizer = null;
    this.profileCustomizer = null;
    this.settingsPage = null;
    this.guildHighlighter = null;
    this.feedbackButton = null;
    this.userTooltip = null;
    this.randomTitleNavigator = null;
    this.titleCoverPreview = null;
    this.navigationCoordinator = null;
    this.routeChangeTimer = null;
    this.observers = [];
    this.boundCleanup = this.cleanup.bind(this);
  }

  /**
   * Инициализация расширения
   */
  async init() {
    try {
      logger.info('Инициализация расширения...');

      if (!this.isUserLoggedIn()) {
        logger.info('Пользователь не авторизован');
        return;
      }

      this.config = new Config();
      await this.config.load();

      this.statistics = new Statistics();
      await this.statistics.load();

      this.api = new ApiClient();
      this.api.init();

      this.notifications = new Notifications(this.config);
      this.notifications.injectStyles();

      this.chapterManager = new ChapterManager(this.api, this.config, this.notifications, this.statistics);
      this.autoLiker = new AutoLiker(this.chapterManager, this.config, this.notifications);
      this.autoCommenter = new AutoCommenter(this.chapterManager, this.api, this.config, this.notifications, this.statistics);
      this.settingsPanel = new SettingsPanel(this.config, this.notifications, this.statistics, {
        onOpenSettings: () => {
          if (this.settingsPage) {
            this.settingsPage.init();
          }
        }
      });
      this.updateChecker = new UpdateChecker(this.config, this.notifications);
      this.headerCustomizer = new HeaderCustomizer(this.config);
      this.profileCustomizer = new ProfileCustomizer(this.config);
      this.guildHighlighter = new GuildHighlighter(this.config);
      this.feedbackButton = new FeedbackButton(this.config, this.notifications);
      this.settingsPage = new SettingsPage(this.config, this.notifications, this.statistics, {
        updateChecker: this.updateChecker,
        feedbackButton: this.feedbackButton,
        onSettingsChanged: this.applySettingsChanges.bind(this)
      });
      this.randomTitleNavigator = new RandomTitleNavigator(this.api, this.config, this.notifications);
      this.titleCoverPreview = new TitleCoverPreview(this.config);

      const tooltipRenderer = new TooltipRenderer();
      this.userTooltip = new UserTooltip(this.api, this.config, tooltipRenderer);
      this.userTooltip.init();

      window.remangaExtension = this;

      const pageType = this.detectPageType();
      logger.info(`Тип страницы: ${pageType}`);

      this.initPageType(pageType);

      this.settingsPanel.inject();
      this.headerCustomizer.init();
      this.randomTitleNavigator.init();

      await this.updateChecker.init();

      // Отслеживание изменений URL для SPA навигации
      this.setupNavigationListener();

      logger.info('Расширение успешно инициализировано');

      window.addEventListener('beforeunload', this.boundCleanup);
    } catch (error) {
      logger.error('Ошибка инициализации:', error);
      try {
        this.cleanup();
      } catch (cleanupError) {
        logger.error('Ошибка очистки после неудачной инициализации:', cleanupError);
      }
    }
  }

  /**
   * Отслеживание навигации в SPA
   */
  setupNavigationListener() {
    this.navigationCoordinator = new NavigationCoordinator(this);
    this.navigationCoordinator.start();
  }

  /**
   * Обработка изменения URL
   */
  handleUrlChange() {
    this.cleanupRouteState();

    const pageType = this.detectPageType();
    logger.info(`URL изменен, новый тип страницы: ${pageType}`);

    this.scheduleRouteInit(pageType);
  }

  scheduleRouteInit(pageType) {
    if (this.routeChangeTimer) {
      clearTimeout(this.routeChangeTimer);
    }

    this.routeChangeTimer = setTimeout(() => {
      this.routeChangeTimer = null;
      this.initPageType(pageType);
      if (this.randomTitleNavigator) {
        this.randomTitleNavigator.init();
      }
    }, 300);
  }

  initPageType(pageType) {
    if (pageType === 'chapters') {
      this.initChaptersPage();
    } else if (pageType === 'reader') {
      this.initReaderPage();
    } else if (pageType === 'title') {
      this.initTitlePage();
    } else if (pageType === 'profile') {
      this.initProfilePage();
    } else if (pageType === 'forum' || pageType === 'guild-top') {
      this.initGuildPages(pageType);
    }
  }

  cleanupRouteState() {
    this.disconnectPageObservers();
    this.hideProgressModal(true);
    this.removeChapterButtons();
    this.cleanupTitlePage();
    this.cleanupProfilePage();
    this.cleanupGuildPages();

    if (this.userTooltip) {
      this.userTooltip.close();
    }

    if (this.feedbackButton) {
      this.feedbackButton.cleanup();
    }

    if (this.updateChecker) {
      this.updateChecker.cleanup();
    }

    if (this.settingsPage) {
      this.settingsPage.cleanup();
    }

    if (this.autoCommenter) {
      this.autoCommenter.cleanup();
    }
  }

  disconnectPageObservers() {
    this.observers.forEach(observer => observer.disconnect());
    this.observers = [];
  }

  /**
   * Очистка ресурсов
   */
  cleanup() {
    if (this.routeChangeTimer) {
      clearTimeout(this.routeChangeTimer);
      this.routeChangeTimer = null;
    }

    this.cleanupRouteState();

    if (this.navigationCoordinator) {
      this.navigationCoordinator.stop();
      this.navigationCoordinator = null;
    }

    if (this.userTooltip) {
      this.userTooltip.cleanup();
    }
    if (this.notifications) {
      this.notifications.cleanup();
    }
    if (this.settingsPanel) {
      this.settingsPanel.cleanup();
    }
    if (this.headerCustomizer) {
      this.headerCustomizer.cleanup();
    }
    if (this.feedbackButton) {
      this.feedbackButton.cleanup();
    }
    if (this.randomTitleNavigator) {
      this.randomTitleNavigator.cleanup();
    }
    if (this.titleCoverPreview) {
      this.titleCoverPreview.cleanup();
    }
    if (this.autoCommenter) {
      this.autoCommenter.cleanup();
    }
    window.removeEventListener('beforeunload', this.boundCleanup);
    logger.info('Ресурсы расширения очищены');
  }

  async applySettingsChanges() {
    if (this.userTooltip) {
      const tooltipEnabled = this.config.get('userTooltipEnabled');
      this.userTooltip.setEnabled(tooltipEnabled);
      if (tooltipEnabled) {
        this.userTooltip.init();
      }
    }

    if (this.headerCustomizer) {
      this.headerCustomizer.cleanup();
      this.headerCustomizer.init();
    }

    const pageType = this.detectPageType();

    if (pageType === 'profile') {
      this.cleanupProfilePage();
      this.initProfilePage();
    }

    if (pageType === 'forum' || pageType === 'guild-top') {
      this.cleanupGuildPages();
      this.initGuildPages(pageType);
    }

    if (pageType === 'title') {
      this.cleanupTitlePage();
      this.initTitlePage();
    }

    if (pageType === 'reader') {
      await this.initReaderPage();
    }

    if (this.randomTitleNavigator) {
      this.randomTitleNavigator.cleanup();
      this.randomTitleNavigator.init();
    }
  }

  /**
   * Проверка авторизации пользователя
   */
  isUserLoggedIn() {
    return ApiClient.readAuthToken(document.cookie) !== null;
  }

  /**
   * Определение типа страницы
   */
  detectPageType() {
    const path = window.location.pathname;

    if (path.includes('/user/') && path.includes('/about')) {
      return 'profile';
    }

    if (path.includes('/chapters')) {
      return 'chapters';
    }

    if (path.match(/\/manga\/[^/]+\/\d+/)) {
      return 'reader';
    }

    if (path.match(/^\/manga\/[^/]+(?:\/main)?\/?$/)) {
      return 'title';
    }

    if (path.includes('/forum')) {
      return 'forum';
    }

    if (path.includes('/guild/top')) {
      return 'guild-top';
    }

    return 'other';
  }

  /**
   * Инициализация страницы списка глав
   */
  initChaptersPage() {
    logger.info('Инициализация страницы глав');

    let debounceTimer = null;
    const containerSelector = '.relative.flex.flex-col.gap-2';

    const reinjectButtons = () => {
      clearTimeout(debounceTimer);
      debounceTimer = setTimeout(() => {
        // Проверяем, что мы все еще на странице /chapters
        if (!window.location.pathname.includes('/chapters')) {
          this.removeChapterButtons();
          return;
        }

        const container = document.querySelector(containerSelector);
        if (container) {
          this.ensureButtonsExist(container);
        }
      }, 100);
    };

    const observer = new MutationObserver(reinjectButtons);

    domUtils.waitForElement(containerSelector, 5000)
      .then(container => {
        this.ensureButtonsExist(container);

        observer.observe(document.body, {
          childList: true,
          subtree: true
        });

        this.observers.push(observer);
        logger.info('MutationObserver для кнопок активирован');
      })
      .catch(error => {
        logger.warn('Контейнер глав не найден:', error);
      });
  }

  /**
   * Удаление кнопок со страницы
   */
  removeChapterButtons() {
    const markAllBtn = document.getElementById('remanga-ext-mark-all-btn');
    const likeAllBtn = document.getElementById('remanga-ext-like-all-btn');

    if (markAllBtn) {
      markAllBtn.remove();
      logger.debug('Кнопка "Прочитать все" удалена');
    }

    if (likeAllBtn) {
      likeAllBtn.remove();
      logger.debug('Кнопка "Лайкнуть все" удалена');
    }
  }

  /**
   * Проверка и добавление кнопок при необходимости
   */
  ensureButtonsExist(container) {
    if (!document.getElementById('remanga-ext-mark-all-btn')) {
      this.addMarkAllReadButton(container);
    }
    if (!document.getElementById('remanga-ext-like-all-btn')) {
      this.addLikeAllButton(container);
    }
  }

  /**
   * Инициализация страницы чтения
   */
  async initReaderPage() {
    logger.info('Инициализация страницы чтения');

    if (this.config.get('autoLike')) {
      await this.autoLiker.init();
    }

    if (this.config.get('autoCommentEnabled')) {
      await this.autoCommenter.init();
    }
  }

  initTitlePage() {
    logger.info('Инициализация страницы тайтла');
    if (this.titleCoverPreview) {
      this.titleCoverPreview.init();
    }
  }

  cleanupTitlePage() {
    if (this.titleCoverPreview) {
      this.titleCoverPreview.cleanup();
    }
  }

  /**
   * Инициализация страницы профиля
   */
  initProfilePage() {
    logger.info('Инициализация страницы профиля');
    this.cleanupProfilePage();
    this.profileCustomizer.init();
  }

  /**
   * Очистка страницы профиля
   */
  cleanupProfilePage() {
    if (this.profileCustomizer) {
      this.profileCustomizer.cleanup();
    }
  }

  /**
   * Инициализация страниц форума и топа гильдий
   */
  initGuildPages(pageType) {
    logger.info(`Инициализация страницы гильдий: ${pageType}`);
    this.cleanupGuildPages();
    if (this.guildHighlighter) {
      this.guildHighlighter.init(pageType);
    }
  }

  /**
   * Очистка страниц гильдий
   */
  cleanupGuildPages() {
    if (this.guildHighlighter) {
      this.guildHighlighter.cleanup();
    }
  }

  /**
   * Добавление кнопки "Прочитать все главы"
   */
  addMarkAllReadButton(container) {
    if (document.getElementById('remanga-ext-mark-all-btn')) {
      return;
    }

    const button = document.createElement('button');
    button.id = 'remanga-ext-mark-all-btn';
    button.className = 'cs-button';
    button.style.cssText = buttonStyles('fullWidth') + `
      margin-bottom: ${DESIGN_TOKENS.spacing.md};
    `;
    button.textContent = '✓ Прочитать все главы';

    button.addEventListener('mouseenter', () => {
      button.style.opacity = '0.9';
    });

    button.addEventListener('mouseleave', () => {
      button.style.opacity = '1';
    });

    button.addEventListener('mousedown', () => {
      button.style.transform = 'scale(0.97)';
    });

    button.addEventListener('mouseup', () => {
      button.style.transform = 'scale(1)';
    });

    button.addEventListener('click', async () => {
      try {
        await this.handleMarkAllRead(button);
      } catch (error) {
        logger.error('Ошибка обработки массовой отметки:', error);
        this.notifications.error('Произошла ошибка при обработке');
        button.disabled = false;
        button.textContent = '✓ Прочитать все главы';
        this.hideProgressModal();
      }
    });

    container.insertBefore(button, container.firstChild);
    logger.info('Кнопка "Прочитать все" добавлена');
  }

  /**
   * Добавление кнопки "Лайкнуть все главы"
   */
  addLikeAllButton(container) {
    if (document.getElementById('remanga-ext-like-all-btn')) {
      return;
    }

    const button = document.createElement('button');
    button.id = 'remanga-ext-like-all-btn';
    button.className = 'cs-button';
    button.style.cssText = buttonStyles('fullWidth') + `
      margin-bottom: ${DESIGN_TOKENS.spacing.md};
    `;
    button.textContent = '❤️ Лайкнуть все главы';

    button.addEventListener('mouseenter', () => {
      button.style.opacity = '0.9';
    });

    button.addEventListener('mouseleave', () => {
      button.style.opacity = '1';
    });

    button.addEventListener('mousedown', () => {
      button.style.transform = 'scale(0.97)';
    });

    button.addEventListener('mouseup', () => {
      button.style.transform = 'scale(1)';
    });

    button.addEventListener('click', async () => {
      try {
        await this.handleLikeAll(button);
      } catch (error) {
        logger.error('Ошибка обработки массового лайка:', error);
        this.notifications.error('Произошла ошибка при обработке');
        button.disabled = false;
        button.textContent = '❤️ Лайкнуть все главы';
        this.hideProgressModal();
      }
    });

    container.insertBefore(button, container.children[1]);
    logger.info('Кнопка "Лайкнуть все" добавлена');
  }

  /**
   * Обработка массовой отметки глав
   */
  async handleMarkAllRead(button) {
    button.disabled = true;
    button.textContent = 'Подготовка...';

    // Этап 1: Загрузка всех глав через скролл
    this.showProgressModal('Этап 1/2: Загрузка глав', 0, 0, true);

    const chapterIds = await this.chapterManager.loadAllChaptersByScroll((count) => {
      this.updateProgressModalLoading(`Этап 1/2: Загрузка глав (${count})`);
    });

    if (chapterIds.length === 0) {
      this.hideProgressModal();
      this.notifications.warning('Главы не найдены');
      button.disabled = false;
      button.textContent = '✓ Прочитать все главы';
      return;
    }

    // Этап 2: Отметка глав
    button.textContent = 'Обработка...';
    this.showProgressModal('Этап 2/2: Отметка глав как прочитанных', 0, chapterIds.length, false);

    const result = await this.chapterManager.markMultipleAsRead(
      chapterIds,
      (current, total, eta) => {
        this.updateProgressModal(current, total, eta);
      }
    );

    this.hideProgressModal();

    button.disabled = false;
    button.textContent = '✓ Прочитать все главы';

    if (result.skipped > 0) {
      this.notifications.info(`Пропущено ${result.skipped} уже прочитанных глав`);
    }

    if (result.failed > 0) {
      this.notifications.warning(
        `Отмечено ${result.completed} из ${result.total} глав (${result.failed} ошибок)`
      );
    } else {
      this.notifications.success(`Отмечено ${result.completed} глав. Обновите страницу для отображения изменений.`);
    }
  }

  /**
   * Обработка массового лайка глав
   */
  async handleLikeAll(button) {
    button.disabled = true;
    button.textContent = 'Подготовка...';

    // Этап 1: Загрузка всех глав через скролл
    this.showProgressModal('Этап 1/2: Загрузка глав', 0, 0, true);

    const chapterIds = await this.chapterManager.loadAllChaptersByScroll((count) => {
      this.updateProgressModalLoading(`Этап 1/2: Загрузка глав (${count})`);
    });

    if (chapterIds.length === 0) {
      this.hideProgressModal();
      this.notifications.warning('Главы не найдены');
      button.disabled = false;
      button.textContent = '❤️ Лайкнуть все главы';
      return;
    }

    // Этап 2: Лайк глав
    button.textContent = 'Обработка...';
    this.showProgressModal('Этап 2/2: Лайк глав', 0, chapterIds.length, false);

    const result = await this.chapterManager.likeMultiple(
      chapterIds,
      (current, total, eta) => {
        this.updateProgressModal(current, total, eta);
      }
    );

    this.hideProgressModal();

    button.disabled = false;
    button.textContent = '❤️ Лайкнуть все главы';

    if (result.skipped > 0) {
      this.notifications.info(`Пропущено ${result.skipped} уже лайкнутых глав`);
    }

    if (result.failed > 0) {
      this.notifications.warning(
        `Лайкнуто ${result.completed} из ${result.total} глав (${result.failed} ошибок)`
      );
    } else {
      this.notifications.success(`Лайкнуто ${result.completed} глав`);
    }
  }

  /**
   * Показать модальное окно прогресса
   */
  showProgressModal(title, current, total, isLoading = false) {
    if (this.progressModal) {
      this.progressModal.remove();
      this.progressModal = null;
    }

    const overlay = document.createElement('div');
    overlay.style.cssText = overlayStyles();

    const modal = document.createElement('div');
    modal.id = 'remanga-ext-progress-modal';
    modal.style.cssText = modalStyles() + `
      min-width: 400px;
    `;

    if (isLoading) {
      // Режим загрузки - индикатор без прогресс-бара
      modal.innerHTML = `
        <div style="margin-bottom: ${DESIGN_TOKENS.spacing.lg}; font-weight: ${DESIGN_TOKENS.typography.fontWeight.bold}; font-size: ${DESIGN_TOKENS.typography.fontSize.xl}; color: ${DESIGN_TOKENS.colors.text.primary};">
          ${title}
        </div>
        <div style="display: flex; align-items: center; justify-content: center; padding: 20px 0;">
          <div style="
            width: 40px;
            height: 40px;
            border: 4px solid #374151;
            border-top-color: ${DESIGN_TOKENS.colors.bg.secondary};
            border-radius: 50%;
            animation: spin 1s linear infinite;
          "></div>
        </div>
        <div style="text-align: center; color: ${DESIGN_TOKENS.colors.text.muted}; font-size: ${DESIGN_TOKENS.typography.fontSize.md};">
          <span id="progress-text">Загрузка...</span>
        </div>
        <style>
          @keyframes spin {
            to { transform: rotate(360deg); }
          }
        </style>
      `;
    } else {
      // Режим прогресса - с прогресс-баром
      const percent = total > 0 ? Math.round((current / total) * 100) : 0;
      modal.innerHTML = `
        <div style="margin-bottom: ${DESIGN_TOKENS.spacing.lg}; font-weight: ${DESIGN_TOKENS.typography.fontWeight.bold}; font-size: ${DESIGN_TOKENS.typography.fontSize.xl}; color: ${DESIGN_TOKENS.colors.text.primary};">
          ${title}
        </div>
        <div style="background: #374151; height: 12px; border-radius: ${DESIGN_TOKENS.radius.sm}; overflow: hidden; margin-bottom: ${DESIGN_TOKENS.spacing.md};">
          <div id="progress-bar" style="background: ${DESIGN_TOKENS.colors.bg.secondary}; height: 100%; width: ${percent}%; transition: width ${DESIGN_TOKENS.transitions.normal};"></div>
        </div>
        <div style="text-align: center; color: ${DESIGN_TOKENS.colors.text.muted}; font-size: ${DESIGN_TOKENS.typography.fontSize.md};">
          <span id="progress-text">${current} из ${total}</span>
        </div>
      `;
    }

    overlay.appendChild(modal);
    document.body.appendChild(overlay);
    this.progressModal = overlay;
  }

  /**
   * Обновить текст в режиме загрузки
   */
  updateProgressModalLoading(text) {
    if (!this.progressModal) {
      return;
    }

    const progressText = this.progressModal.querySelector('#progress-text');
    if (progressText) {
      progressText.textContent = text;
    }
  }

  /**
   * Обновить прогресс
   */
  updateProgressModal(current, total, eta = null) {
    if (!this.progressModal) {
      return;
    }

    const percent = Math.round((current / total) * 100);
    const progressBar = this.progressModal.querySelector('#progress-bar');
    const progressText = this.progressModal.querySelector('#progress-text');

    if (progressBar) {
      progressBar.style.width = `${percent}%`;
    }

    if (progressText) {
      let text = `${current} из ${total}`;
      if (eta && eta.totalSeconds > 0) {
        const mins = eta.minutes;
        const secs = eta.seconds;
        text += ` • Осталось ~${mins > 0 ? `${mins} мин ` : ''}${secs} сек`;
      }
      progressText.textContent = text;
    }
  }

  /**
   * Скрыть модальное окно прогресса
   */
  hideProgressModal(immediate = false) {
    if (!this.progressModal) {
      return;
    }

    if (immediate) {
      this.progressModal.remove();
      this.progressModal = null;
      return;
    }

    const progressModal = this.progressModal;
    setTimeout(() => {
      if (this.progressModal === progressModal) {
        progressModal.remove();
        this.progressModal = null;
      }
    }, 500);
  }
}

(function() {
  'use strict';

  const extension = new RemangaExtension();

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', () => extension.init());
  } else {
    extension.init();
  }
})();
