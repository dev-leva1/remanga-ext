(function() {
  'use strict';

  const perf = window.__perf;
  let fragmentsPromise = null;

  function loadFragments() {
    if (!fragmentsPromise) {
      fragmentsPromise = fetch('/__perf/dom.json').then(response => {
        if (!response.ok) {
          throw new Error(`Не удалось загрузить DOM fixtures (HTTP ${response.status})`);
        }
        return response.json();
      });
    }
    return fragmentsPromise;
  }

  function nextFrame() {
    return new Promise(resolve => requestAnimationFrame(() => resolve()));
  }

  async function waitUntil(predicate, timeoutMs, label) {
    const start = performance.now();
    while (!predicate()) {
      if (performance.now() - start > timeoutMs) {
        throw new Error(`Таймаут ожидания: ${label}`);
      }
      await new Promise(resolve => perf.originalSetTimeout(resolve, 2));
    }
    return performance.now() - start;
  }

  function routeReady(route, expectedPath) {
    if (expectedPath !== undefined && window.location.pathname !== expectedPath) {
      return false;
    }

    switch (route) {
    case 'chapters':
      return Boolean(document.getElementById('remanga-ext-mark-all-btn') &&
        document.getElementById('remanga-ext-like-all-btn'));
    case 'title': {
      const cover = document.getElementById('title-cover');
      return Boolean(cover && cover.style.cursor === 'zoom-in');
    }
    case 'profile':
      return document.querySelector('[data-hidden-by-remanga="statistics"]') !== null;
    case 'forum':
    case 'guild-top':
      return document.querySelector('[data-guild-highlighted="true"]') !== null;
    case 'reader':
      return Boolean(window.remangaExtension) && window.remangaExtension.routeChangeTimer === null;
    case 'catalog':
      return Boolean(document.getElementById('remanga-ext-random-title-btn'));
    default:
      return Boolean(window.remangaExtension) && window.remangaExtension.routeChangeTimer === null;
    }
  }

  function countDuplicateExtensionIds() {
    const counts = new Map();
    document.querySelectorAll('[id^="remanga-ext"]').forEach(element => {
      counts.set(element.id, (counts.get(element.id) || 0) + 1);
    });
    let duplicates = 0;
    counts.forEach(count => {
      if (count > 1) {
        duplicates += count - 1;
      }
    });
    return duplicates;
  }

  async function cleanupAndSnapshot() {
    if (!window.remangaExtension) {
      throw new Error('Экземпляр расширения недоступен');
    }
    window.remangaExtension.cleanup();
    const waitStart = performance.now();
    while (perf.snapshot().activeTimers > 0 && performance.now() - waitStart < 300) {
      await perf.sleep(10);
    }
    await nextFrame();
    const snapshot = perf.snapshot();
    return {
      cleanupDomNodesDelta: snapshot.domNodes - perf.fixtureDomNodes,
      cleanupLiveObservers: snapshot.liveObservers,
      cleanupLiveListeners: snapshot.liveListeners,
      cleanupActiveTimers: snapshot.activeTimers,
      cleanupDuplicateUiElements: countDuplicateExtensionIds()
    };
  }

  function diffCounters(before, after) {
    return {
      observerCallbacks: after.observerCallbacks - before.observerCallbacks,
      observerCallbackDurationMs: after.observerCallbackDurationMs - before.observerCallbackDurationMs,
      mutationRecords: after.mutationRecords - before.mutationRecords,
      timersScheduled: after.timersScheduled - before.timersScheduled,
      timersExecuted: after.timersExecuted - before.timersExecuted,
      timerCallbackDurationMs: after.timerCallbackDurationMs - before.timerCallbackDurationMs,
      timersCleared: after.timersCleared - before.timersCleared,
      apiRequests: after.apiRequests - before.apiRequests,
      listenersAdded: after.listenersAdded - before.listenersAdded,
      listenersRemoved: after.listenersRemoved - before.listenersRemoved
    };
  }

  const bootPromise = (async () => {
    const route = document.body.dataset.route;
    if (!route) {
      throw new Error('Fixture не задал data-route на body');
    }
    await waitUntil(() => routeReady(route, window.location.pathname), 5000, `boot ${route}`);
    return { bootReadyMs: performance.now() - perf.startedAt };
  })();

  async function runNavigation() {
    const boot = await bootPromise;
    await perf.sleep(200);
    const fragments = await loadFragments();

    const routeSequence = [
      { route: 'reader', path: '/manga/test-title/1' },
      { route: 'title', path: '/manga/test-title' },
      { route: 'profile', path: '/user/42/about' },
      { route: 'forum', path: '/forum' },
      { route: 'guild-top', path: '/guild/top' },
      { route: 'chapters', path: '/manga/test-title/chapters' },
      { route: 'reader', path: '/manga/test-title/1' },
      { route: 'chapters', path: '/manga/test-title/chapters' }
    ];

    const routeReinitMs = [];
    let duplicateUiElements = countDuplicateExtensionIds();

    for (const step of routeSequence) {
      const start = performance.now();
      document.body.innerHTML = fragments[step.route];
      history.pushState({}, '', step.path);
      await waitUntil(
        () => routeReady(step.route, step.path),
        5000,
        `route ${step.route} (${step.path})`
      );
      routeReinitMs.push(performance.now() - start);
      duplicateUiElements = Math.max(duplicateUiElements, countDuplicateExtensionIds());
    }

    const readySnapshot = perf.snapshot();
    const cleanup = await cleanupAndSnapshot();

    return {
      metrics: {
        initMs: boot.bootReadyMs,
        routeReinitMs,
        domNodesDelta: readySnapshot.domNodes - perf.fixtureDomNodes,
        liveObserversAtReady: readySnapshot.liveObservers,
        liveListenersAtReady: readySnapshot.liveListeners,
        duplicateUiElements,
        ...cleanup
      }
    };
  }

  async function runChaptersList() {
    const boot = await bootPromise;
    await perf.sleep(200);
    const before = perf.snapshot();
    const container = document.querySelector('.relative.flex.flex-col.gap-2');
    if (!container) {
      throw new Error('Контейнер глав отсутствует в fixture');
    }

    for (let burst = 0; burst < 5; burst++) {
      const fragment = document.createDocumentFragment();
      for (let index = 0; index < 40; index++) {
        const chapter = document.createElement('div');
        chapter.dataset.testid = `chapter_${1000 + burst * 40 + index}`;
        chapter.setAttribute('data-perf-burst', 'true');
        chapter.textContent = `Глава ${burst * 40 + index}`;
        fragment.appendChild(chapter);
      }
      container.appendChild(fragment);
      await nextFrame();
    }

    await perf.sleep(250);
    const after = perf.snapshot();
    const duplicateUiElements = countDuplicateExtensionIds();
    document.querySelectorAll('[data-perf-burst="true"]').forEach(element => element.remove());
    await nextFrame();
    const cleanup = await cleanupAndSnapshot();
    const delta = diffCounters(before, after);

    return {
      metrics: {
        initMs: boot.bootReadyMs,
        domNodesDelta: before.domNodes - perf.fixtureDomNodes,
        liveObserversAtReady: before.liveObservers,
        liveListenersAtReady: before.liveListeners,
        mutationBurstObserverCallbacks: delta.observerCallbacks,
        mutationBurstObserverCallbackMs: delta.observerCallbackDurationMs,
        mutationBurstTimerCallbacks: delta.timersExecuted,
        mutationBurstTimerCallbackMs: delta.timerCallbackDurationMs,
        mutationBurstTimerSchedules: delta.timersScheduled,
        mutationBurstApiRequests: delta.apiRequests,
        duplicateUiElements,
        ...cleanup
      }
    };
  }

  async function runTooltipHoverBurst() {
    const boot = await bootPromise;
    await perf.sleep(200);
    const before = perf.snapshot();
    const anchors = Array.from(document.querySelectorAll('#profile-avatars a'));
    if (anchors.length === 0) {
      throw new Error('В fixture профиля нет ссылок на аватары');
    }

    const burstStart = performance.now();
    const burstEvents = 30;
    for (let index = 0; index < burstEvents; index++) {
      const anchor = anchors[index % anchors.length];
      const image = anchor.querySelector('img');
      image.dispatchEvent(new MouseEvent('mouseover', { bubbles: true, cancelable: true }));
    }

    let maxTooltipElements = 0;
    let tooltipVisibleMs = null;
    const waitStart = performance.now();
    while (performance.now() - waitStart < 2000) {
      const count = document.querySelectorAll('.remanga-ext-user-tooltip').length;
      maxTooltipElements = Math.max(maxTooltipElements, count);
      if (count > 0) {
        tooltipVisibleMs = performance.now() - burstStart;
        break;
      }
      await nextFrame();
    }

    if (tooltipVisibleMs === null) {
      throw new Error('Тултип не появился после серии hover-событий');
    }

    const visibleSnapshot = perf.snapshot();
    const tooltip = document.querySelector('.remanga-ext-user-tooltip');
    const tooltipDomNodesAdded = tooltip ? tooltip.querySelectorAll('*').length + 1 : 0;
    const delta = diffCounters(before, visibleSnapshot);

    const lastAnchor = anchors[(burstEvents - 1) % anchors.length];
    lastAnchor.querySelector('img').dispatchEvent(new MouseEvent('mouseout', { bubbles: true, cancelable: true }));
    await waitUntil(
      () => document.querySelectorAll('.remanga-ext-user-tooltip').length === 0,
      500,
      'tooltip fade-out removal'
    );

    const tooltipNodesAfterMouseOut = document.querySelectorAll('.remanga-ext-user-tooltip').length;
    const cleanup = await cleanupAndSnapshot();

    return {
      metrics: {
        initMs: boot.bootReadyMs,
        tooltipVisibleMs,
        maxTooltipElements,
        tooltipDomNodesAdded,
        liveObserversAtReady: before.liveObservers,
        liveListenersAtReady: before.liveListeners,
        hoverBurstTimersScheduled: delta.timersScheduled,
        hoverBurstTimersExecuted: delta.timersExecuted,
        hoverBurstApiRequests: delta.apiRequests,
        tooltipNodesAfterMouseOut,
        duplicateUiElements: countDuplicateExtensionIds(),
        ...cleanup
      }
    };
  }

  async function runSettingsOpenClose() {
    const boot = await bootPromise;
    await perf.sleep(200);
    const before = perf.snapshot();
    const button = document.getElementById('remanga-ext-settings-btn');
    if (!button) {
      throw new Error('Кнопка настроек отсутствует в header');
    }

    const openMs = [];
    let settingsOpenDomNodes = 0;
    let maxSettingsPages = 0;

    for (let index = 0; index < 10; index++) {
      const start = performance.now();
      button.click();
      const container = document.getElementById('remanga-ext-settings-page');
      if (!container) {
        throw new Error('Страница настроек не отрендерена');
      }
      openMs.push(performance.now() - start);

      const openSnapshot = perf.snapshot();
      settingsOpenDomNodes = Math.max(settingsOpenDomNodes, openSnapshot.domNodes - before.domNodes);
      maxSettingsPages = Math.max(
        maxSettingsPages,
        document.querySelectorAll('#remanga-ext-settings-page').length
      );

      const closeLink = document.querySelector('#close-page');
      if (!closeLink) {
        throw new Error('Ссылка закрытия настроек отсутствует');
      }
      closeLink.click();
      if (document.getElementById('remanga-ext-settings-page')) {
        throw new Error('Страница настроек не удалена после закрытия');
      }
    }

    await nextFrame();
    const after = perf.snapshot();
    const duplicateUiElements = countDuplicateExtensionIds();
    const cleanup = await cleanupAndSnapshot();

    return {
      metrics: {
        initMs: boot.bootReadyMs,
        openMs,
        settingsOpenDomNodes,
        maxSettingsPages,
        liveObserversAtReady: before.liveObservers,
        liveListenersAtReady: before.liveListeners,
        openCloseDomNodesDelta: after.domNodes - before.domNodes,
        openCloseObserverDelta: after.liveObservers - before.liveObservers,
        duplicateUiElements,
        ...cleanup
      }
    };
  }

  window.__perfScenarios = {
    async run(name) {
      switch (name) {
      case 'navigation':
        return runNavigation();
      case 'chapters-list':
        return runChaptersList();
      case 'tooltip-hover-burst':
        return runTooltipHoverBurst();
      case 'settings-open-close':
        return runSettingsOpenClose();
      default:
        throw new Error(`Неизвестный сценарий: ${name}`);
      }
    }
  };
})();
