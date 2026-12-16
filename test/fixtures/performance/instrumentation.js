(function() {
  'use strict';

  const originalSetTimeout = window.setTimeout.bind(window);
  const originalClearTimeout = window.clearTimeout.bind(window);
  const originalMutationObserver = window.MutationObserver;
  const originalIntersectionObserver = window.IntersectionObserver;
  const originalAddEventListener = EventTarget.prototype.addEventListener;
  const originalRemoveEventListener = EventTarget.prototype.removeEventListener;

  const counters = {
    observerCallbacks: 0,
    observerCallbackDurationMs: 0,
    mutationRecords: 0,
    intersectionCallbacks: 0,
    intersectionEntries: 0,
    liveObservers: 0,
    observedTargets: 0,
    listenersAdded: 0,
    listenersRemoved: 0,
    timersScheduled: 0,
    timersExecuted: 0,
    timerCallbackDurationMs: 0,
    timersCleared: 0,
    apiRequests: 0
  };

  const observerState = new WeakMap();
  const activeTimerIds = new Set();
  const listenerRecords = new Map();

  function normalizeCapture(options) {
    if (typeof options === 'boolean') {
      return options;
    }
    return Boolean(options && options.capture);
  }

  function isLiveTarget(target) {
    if (target === window || target === document) {
      return true;
    }
    return typeof Node !== 'undefined' && target instanceof Node ? target.isConnected : true;
  }

  function trackListenerAdd(target, type, listener, capture) {
    if (!listener) {
      return;
    }
    let byListener = listenerRecords.get(target);
    if (!byListener) {
      byListener = new Map();
      listenerRecords.set(target, byListener);
    }
    let signatures = byListener.get(listener);
    if (!signatures) {
      signatures = new Map();
      byListener.set(listener, signatures);
    }
    const signature = `${type}:${capture ? '1' : '0'}`;
    if (!signatures.has(signature)) {
      signatures.set(signature, true);
      counters.listenersAdded++;
    }
  }

  function trackListenerRemove(target, type, listener, capture) {
    if (!listener) {
      return;
    }
    const byListener = listenerRecords.get(target);
    if (!byListener) {
      return;
    }
    const signatures = byListener.get(listener);
    if (!signatures) {
      return;
    }
    const signature = `${type}:${capture ? '1' : '0'}`;
    if (signatures.delete(signature)) {
      counters.listenersRemoved++;
    }
  }

  function countLiveListeners() {
    let total = 0;
    listenerRecords.forEach((byListener, target) => {
      if (!isLiveTarget(target)) {
        return;
      }
      byListener.forEach(signatures => {
        total += signatures.size;
      });
    });
    return total;
  }

  class TrackedMutationObserver extends originalMutationObserver {
    constructor(callback) {
      const state = { active: false };
      super((records, observer) => {
        counters.observerCallbacks++;
        counters.mutationRecords += records.length;
        const started = performance.now();
        try {
          return callback(records, observer);
        } finally {
          counters.observerCallbackDurationMs += performance.now() - started;
        }
      });
      observerState.set(this, state);
    }

    observe(target, options) {
      const state = observerState.get(this);
      if (state && !state.active) {
        state.active = true;
        counters.liveObservers++;
      }
      return super.observe(target, options);
    }

    disconnect() {
      const state = observerState.get(this);
      if (state && state.active) {
        state.active = false;
        counters.liveObservers--;
      }
      return super.disconnect();
    }
  }

  class TrackedIntersectionObserver extends originalIntersectionObserver {
    constructor(callback, options) {
      const state = { active: false, targets: new Set() };
      super((entries, observer) => {
        counters.intersectionCallbacks++;
        counters.intersectionEntries += entries.length;
        return callback(entries, observer);
      }, options);
      observerState.set(this, state);
    }

    observe(target, options) {
      const state = observerState.get(this);
      if (state) {
        if (!state.active) {
          state.active = true;
          counters.liveObservers++;
        }
        if (!state.targets.has(target)) {
          state.targets.add(target);
          counters.observedTargets++;
        }
      }
      return super.observe(target, options);
    }

    unobserve(target) {
      const state = observerState.get(this);
      if (state && state.targets.delete(target)) {
        counters.observedTargets--;
      }
      return super.unobserve(target);
    }

    disconnect() {
      const state = observerState.get(this);
      if (state) {
        if (state.active) {
          state.active = false;
          counters.liveObservers--;
        }
        counters.observedTargets -= state.targets.size;
        state.targets.clear();
      }
      return super.disconnect();
    }
  }

  window.MutationObserver = TrackedMutationObserver;
  window.IntersectionObserver = TrackedIntersectionObserver;

  EventTarget.prototype.addEventListener = function(type, listener, options) {
    trackListenerAdd(this, type, listener, normalizeCapture(options));
    return originalAddEventListener.call(this, type, listener, options);
  };

  EventTarget.prototype.removeEventListener = function(type, listener, options) {
    trackListenerRemove(this, type, listener, normalizeCapture(options));
    return originalRemoveEventListener.call(this, type, listener, options);
  };

  window.setTimeout = function(callback, delay, ...args) {
    counters.timersScheduled++;
    let wrapped = callback;
    let id = null;
    if (typeof callback === 'function') {
      wrapped = function() {
        if (id !== null) {
          activeTimerIds.delete(id);
        }
        counters.timersExecuted++;
        const started = performance.now();
        try {
          return callback.apply(this, args);
        } finally {
          counters.timerCallbackDurationMs += performance.now() - started;
        }
      };
    }
    id = originalSetTimeout(wrapped, delay);
    activeTimerIds.add(id);
    return id;
  };

  window.clearTimeout = function(id) {
    if (activeTimerIds.delete(id)) {
      counters.timersCleared++;
    }
    return originalClearTimeout(id);
  };

  const storage = new Map([
    ['settings', JSON.stringify({
      autoUpdateEnabled: false,
      hideProfileBlocks: { statistics: true }
    })],
    ['lastUpdateCheck', Date.now()]
  ]);

  window.GM = {
    getValue(key, defaultValue) {
      return Promise.resolve(storage.has(key) ? storage.get(key) : defaultValue);
    },
    setValue(key, value) {
      storage.set(key, value);
      return Promise.resolve();
    },
    xmlHttpRequest(options) {
      counters.apiRequests++;
      Promise.resolve().then(() => {
        const url = String(options.url || '');
        if (url.includes('/api/v2/users/')) {
          options.onload({
            status: 200,
            responseText: JSON.stringify(window.__perfApiFixture || {})
          });
          return;
        }
        options.onload({
          status: 404,
          responseText: JSON.stringify({ detail: 'not found in performance fixture' })
        });
      });
    }
  };

  const startedAt = performance.now();
  const fixtureDomNodes = document.body.querySelectorAll('*').length;

  window.__perf = {
    counters,
    startedAt,
    fixtureDomNodes,
    originalSetTimeout,
    originalMutationObserver,
    sleep(ms) {
      return new Promise(resolve => originalSetTimeout(resolve, ms));
    },
    snapshot() {
      return {
        domNodes: document.body.querySelectorAll('*').length,
        liveObservers: counters.liveObservers,
        observedTargets: counters.observedTargets,
        liveListeners: countLiveListeners(),
        activeTimers: activeTimerIds.size,
        observerCallbacks: counters.observerCallbacks,
        observerCallbackDurationMs: counters.observerCallbackDurationMs,
        mutationRecords: counters.mutationRecords,
        intersectionCallbacks: counters.intersectionCallbacks,
        intersectionEntries: counters.intersectionEntries,
        listenersAdded: counters.listenersAdded,
        listenersRemoved: counters.listenersRemoved,
        timersScheduled: counters.timersScheduled,
        timersExecuted: counters.timersExecuted,
        timerCallbackDurationMs: counters.timerCallbackDurationMs,
        timersCleared: counters.timersCleared,
        apiRequests: counters.apiRequests
      };
    }
  };
})();
