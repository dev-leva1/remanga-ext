const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');

const ROOT = path.join(__dirname, '..', '..');
const PERF_FIXTURE_DIR = path.join(ROOT, 'test', 'fixtures', 'performance');
const API_FIXTURE_PATH = path.join(ROOT, 'test', 'fixtures', 'api', 'user-profile.json');
const DIST_PATH = path.join(ROOT, 'dist', 'remanga-extension.user.js');
const TOKEN = 'synthetic-token-0123456789abcdef';

const SCENARIO_START_PATHS = {
  navigation: '/manga/test-title/chapters',
  'chapters-list': '/manga/test-title/chapters',
  'tooltip-hover-burst': '/user/42/about',
  'settings-open-close': '/manga/test-title/chapters'
};

function routeFragmentKey(pathname) {
  if (pathname.includes('/chapters')) {
    return 'chapters';
  }
  if (pathname.includes('/user/') && pathname.includes('/about')) {
    return 'profile';
  }
  if (pathname.includes('/forum')) {
    return 'forum';
  }
  if (pathname.includes('/guild/top')) {
    return 'guild-top';
  }
  if (/^\/manga\/[^/]+\/\d+/.test(pathname)) {
    return 'reader';
  }
  if (/^\/manga\/[^/]+\/?(?:main)?\/?$/.test(pathname)) {
    return 'title';
  }
  if (pathname === '/' || pathname === '/catalog' || pathname === '/manga') {
    return 'catalog';
  }
  return 'chapters';
}

function readFixtureFiles() {
  return {
    dom: JSON.parse(fs.readFileSync(path.join(PERF_FIXTURE_DIR, 'dom.json'), 'utf8')),
    template: fs.readFileSync(path.join(PERF_FIXTURE_DIR, 'fixture.html'), 'utf8'),
    instrumentation: fs.readFileSync(path.join(PERF_FIXTURE_DIR, 'instrumentation.js'), 'utf8'),
    scenarios: fs.readFileSync(path.join(PERF_FIXTURE_DIR, 'scenarios.js'), 'utf8'),
    api: fs.readFileSync(API_FIXTURE_PATH, 'utf8'),
    userscript: fs.readFileSync(DIST_PATH, 'utf8')
  };
}

function svgPlaceholder(width, height) {
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}"><rect width="${width}" height="${height}" fill="#1f2937"/><text x="50%" y="50%" fill="#9ca3af" font-size="14" text-anchor="middle" dominant-baseline="middle">fixture</text></svg>`;
}

function startFixtureServer() {
  const fixtures = readFixtureFiles();

  const server = http.createServer((request, response) => {
    const requestUrl = new URL(request.url, 'http://127.0.0.1');
    const pathname = requestUrl.pathname;

    if (pathname === '/favicon.ico') {
      response.writeHead(204);
      response.end();
      return;
    }

    if (pathname === '/__perf/remanga-extension.user.js') {
      response.writeHead(200, { 'Content-Type': 'text/javascript; charset=utf-8' });
      response.end(fixtures.userscript);
      return;
    }

    if (pathname === '/__perf/instrumentation.js') {
      response.writeHead(200, { 'Content-Type': 'text/javascript; charset=utf-8' });
      response.end(fixtures.instrumentation);
      return;
    }

    if (pathname === '/__perf/scenarios.js') {
      response.writeHead(200, { 'Content-Type': 'text/javascript; charset=utf-8' });
      response.end(fixtures.scenarios);
      return;
    }

    if (pathname === '/__perf/dom.json') {
      response.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      response.end(JSON.stringify(fixtures.dom));
      return;
    }

    if (pathname.startsWith('/__perf/media/')) {
      const large = pathname.includes('/titles/');
      response.writeHead(200, { 'Content-Type': 'image/svg+xml; charset=utf-8' });
      response.end(large ? svgPlaceholder(200, 300) : svgPlaceholder(60, 60));
      return;
    }

    const routeKey = routeFragmentKey(pathname);
    const fragment = fixtures.dom[routeKey];
    if (typeof fragment !== 'string') {
      response.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' });
      response.end(`Missing fixture fragment: ${routeKey}`);
      return;
    }

    const html = fixtures.template
      .split('__API_FIXTURE__').join(fixtures.api)
      .split('__ROUTE_KEY__').join(routeKey)
      .split('__INITIAL_DOM__').join(fragment);

    response.writeHead(200, {
      'Content-Type': 'text/html; charset=utf-8',
      'Set-Cookie': `token=${TOKEN}; Path=/; SameSite=Lax`
    });
    response.end(html);
  });

  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      resolve({
        server,
        baseUrl: `http://127.0.0.1:${address.port}`,
        close() {
          return new Promise(done => {
            server.close(() => done());
            if (typeof server.closeAllConnections === 'function') {
              server.closeAllConnections();
            }
          });
        }
      });
    });
  });
}

function isExecutable(candidate) {
  try {
    fs.accessSync(candidate, fs.constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

function resolveExecutable(candidate) {
  if (candidate.includes(path.sep)) {
    return isExecutable(candidate) ? candidate : null;
  }
  const searchPath = process.env.PATH || '';
  for (const directory of searchPath.split(path.delimiter)) {
    if (!directory) {
      continue;
    }
    const fullPath = path.join(directory, candidate);
    if (isExecutable(fullPath)) {
      return fullPath;
    }
  }
  return null;
}

function findBrowser() {
  // Do not probe with `--version`: on CI CHROME_BIN may be a wrapper whose child keeps
  // inherited pipes open, and previously spawnSync blocked the whole job indefinitely.
  const envNames = ['CHROME_BIN', 'CHROMIUM_BIN', 'GOOGLE_CHROME_BIN'];
  for (const name of envNames) {
    const candidate = process.env[name];
    if (!candidate) {
      continue;
    }
    if (!isExecutable(candidate)) {
      throw new Error(`Браузер из ${name} недоступен или не исполняемый: ${candidate}`);
    }
    return { path: candidate, version: null };
  }

  const candidates = [
    'google-chrome',
    'google-chrome-stable',
    '/usr/bin/google-chrome',
    'chromium',
    'chromium-browser',
    '/usr/bin/chromium'
  ];
  for (const candidate of candidates) {
    const resolved = resolveExecutable(candidate);
    if (resolved) {
      return { path: resolved, version: null };
    }
  }

  throw new Error('Не найден Chromium/Chrome для performance harness; задайте CHROME_BIN');
}

class CdpClient {
  constructor(wsUrl) {
    this.wsUrl = wsUrl;
    this.ws = null;
    this.nextId = 0;
    this.pending = new Map();
    this.eventWaiters = [];
  }

  connect() {
    return new Promise((resolve, reject) => {
      const WebSocketImpl = globalThis.WebSocket;
      if (typeof WebSocketImpl !== 'function') {
        reject(new Error('Node.js WebSocket недоступен (нужен Node.js 24+)'));
        return;
      }
      const ws = new WebSocketImpl(this.wsUrl);
      this.ws = ws;

      ws.addEventListener('open', () => resolve());
      ws.addEventListener('error', () => reject(new Error('Ошибка WebSocket подключения к DevTools')));
      ws.addEventListener('close', () => {
        for (const pending of this.pending.values()) {
          pending.reject(new Error('Соединение с DevTools закрыто'));
        }
        this.pending.clear();
      });
      ws.addEventListener('message', event => {
        this.handleMessage(event.data).catch(() => {});
      });
    });
  }

  async handleMessage(data) {
    let text;
    if (typeof data === 'string') {
      text = data;
    } else if (data instanceof ArrayBuffer) {
      text = Buffer.from(data).toString('utf8');
    } else if (ArrayBuffer.isView(data)) {
      text = Buffer.from(data.buffer, data.byteOffset, data.byteLength).toString('utf8');
    } else if (data && typeof data.text === 'function') {
      text = await data.text();
    } else {
      text = String(data);
    }

    let message;
    try {
      message = JSON.parse(text);
    } catch {
      return;
    }

    if (message.id !== undefined) {
      const pending = this.pending.get(message.id);
      if (!pending) {
        return;
      }
      this.pending.delete(message.id);
      if (message.error) {
        pending.reject(new Error(`${pending.method}: ${message.error.message || 'CDP error'}`));
      } else {
        pending.resolve(message.result);
      }
      return;
    }

    if (!message.method) {
      return;
    }
    const waiters = this.eventWaiters.filter(waiter =>
      waiter.method === message.method &&
      (waiter.sessionId === undefined || waiter.sessionId === message.sessionId)
    );
    this.eventWaiters = this.eventWaiters.filter(waiter => !waiters.includes(waiter));
    for (const waiter of waiters) {
      waiter.resolve(message.params);
    }
  }

  send(method, params = {}, sessionId, timeoutMs = 15000) {
    const id = ++this.nextId;
    const payload = { id, method, params };
    if (sessionId) {
      payload.sessionId = sessionId;
    }
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        if (this.pending.delete(id)) {
          reject(new Error(`Таймаут CDP ${method} (${timeoutMs} ms)`));
        }
      }, timeoutMs);
      this.pending.set(id, {
        method,
        resolve(value) {
          clearTimeout(timer);
          resolve(value);
        },
        reject(error) {
          clearTimeout(timer);
          reject(error);
        }
      });
      this.ws.send(JSON.stringify(payload));
    });
  }

  waitForEvent(method, sessionId, timeoutMs = 15000) {
    return new Promise((resolve, reject) => {
      const waiter = { method, sessionId, resolve };
      this.eventWaiters.push(waiter);
      const timer = setTimeout(() => {
        this.eventWaiters = this.eventWaiters.filter(item => item !== waiter);
        reject(new Error(`Таймаут ожидания события ${method}`));
      }, timeoutMs);
      const originalResolve = waiter.resolve;
      waiter.resolve = params => {
        clearTimeout(timer);
        originalResolve(params);
      };
    });
  }

  close() {
    if (this.ws) {
      this.ws.close();
    }
  }
}

async function launchBrowser() {
  const browser = findBrowser();
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'remanga-perf-'));
  const args = [
    '--headless=new',
    '--no-sandbox',
    '--disable-setuid-sandbox',
    '--disable-gpu',
    '--disable-dev-shm-usage',
    '--disable-extensions',
    '--disable-background-networking',
    '--disable-background-timer-throttling',
    '--disable-backgrounding-occluded-windows',
    '--disable-renderer-backgrounding',
    '--disable-component-update',
    '--no-first-run',
    '--no-proxy-server',
    '--window-size=800,600',
    '--remote-debugging-port=0',
    `--user-data-dir=${userDataDir}`,
    'about:blank'
  ];

  const child = spawn(browser.path, args, { stdio: ['ignore', 'ignore', 'pipe'] });
  let cdp = null;
  let stderr = '';
  let settled = false;

  const close = async () => {
    if (cdp) {
      cdp.close();
      cdp = null;
    }
    let exited = child.exitCode !== null;
    if (!exited) {
      const exitPromise = new Promise(resolve => {
        child.once('exit', () => {
          exited = true;
          resolve();
        });
      });
      child.kill('SIGTERM');
      await Promise.race([
        exitPromise,
        new Promise(resolve => setTimeout(resolve, 1000))
      ]);
      if (!exited) {
        child.kill('SIGKILL');
        await Promise.race([
          exitPromise,
          new Promise(resolve => setTimeout(resolve, 1000))
        ]);
      }
    }
    fs.rmSync(userDataDir, { recursive: true, force: true });
  };

  try {
    const wsUrl = await new Promise((resolve, reject) => {
      const timeout = setTimeout(() => {
        if (!settled) {
          settled = true;
          reject(new Error(`Chromium не запустился за 15с: ${stderr.slice(-400)}`));
        }
      }, 15000);

      child.stderr.on('data', chunk => {
        stderr += chunk.toString();
        const match = stderr.match(/DevTools listening on (ws:\/\/[^\s]+)/);
        if (match && !settled) {
          settled = true;
          clearTimeout(timeout);
          resolve(match[1]);
        }
      });
      child.once('error', error => {
        if (!settled) {
          settled = true;
          clearTimeout(timeout);
          reject(error);
        }
      });
      child.once('exit', code => {
        if (!settled) {
          settled = true;
          clearTimeout(timeout);
          reject(new Error(`Chromium завершился до запуска (код ${code}): ${stderr.slice(-400)}`));
        }
      });
    });

    const client = new CdpClient(wsUrl);
    cdp = client;
    await client.connect();
    const versionInfo = await client.send('Browser.getVersion');
    return {
      browser,
      cdp: client,
      versionInfo,
      userDataDir,
      close
    };
  } catch (error) {
    await close();
    throw error;
  }
}

function withTimeout(promise, timeoutMs, label) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`Таймаут: ${label}`)), timeoutMs);
    promise.then(
      value => {
        clearTimeout(timer);
        resolve(value);
      },
      error => {
        clearTimeout(timer);
        reject(error);
      }
    );
  });
}

async function openPage(cdp) {
  const created = await cdp.send('Target.createTarget', { url: 'about:blank' });
  const attached = await cdp.send('Target.attachToTarget', { targetId: created.targetId, flatten: true });
  const sessionId = attached.sessionId;
  await cdp.send('Page.enable', {}, sessionId);
  await cdp.send('Runtime.enable', {}, sessionId);
  await cdp.send('Emulation.setDeviceMetricsOverride', {
    width: 800,
    height: 600,
    deviceScaleFactor: 1,
    mobile: false
  }, sessionId);
  await cdp.send('Network.enable', {}, sessionId);
  await cdp.send('Network.setCacheDisabled', { cacheDisabled: true }, sessionId);
  return { targetId: created.targetId, sessionId };
}

async function navigate(cdp, page, url) {
  const loaded = cdp.waitForEvent('Page.loadEventFired', page.sessionId);
  await cdp.send('Page.navigate', { url }, page.sessionId);
  await loaded;
}

async function evaluateScenario(cdp, page, name) {
  const expression = `(async () => {
    try {
      if (!window.__perfScenarios || typeof window.__perfScenarios.run !== 'function') {
        throw new Error('Performance fixture scenarios не загружены');
      }
      const result = await window.__perfScenarios.run(${JSON.stringify(name)});
      return { ok: true, result };
    } catch (error) {
      return { ok: false, error: String(error && error.stack ? error.stack : error) };
    }
  })()`;

  const response = await cdp.send('Runtime.evaluate', {
    expression,
    awaitPromise: true,
    returnByValue: true
  }, page.sessionId);

  if (response.exceptionDetails) {
    const details = response.exceptionDetails;
    throw new Error(details.exception?.description || details.text || 'Ошибка выполнения сценария');
  }

  const value = response.result ? response.result.value : null;
  if (!value || !value.ok) {
    throw new Error(value && value.error ? value.error : 'Сценарий не вернул результат');
  }
  return value.result;
}

async function runBrowserScenarios({ samples = 7, scenarios = Object.keys(SCENARIO_START_PATHS) } = {}) {
  const fixtureServer = await startFixtureServer();
  let browser = null;

  try {
    browser = await launchBrowser();
    const page = await openPage(browser.cdp);
    const scenarioSamples = {};

    for (const name of scenarios) {
      const startPath = SCENARIO_START_PATHS[name];
      if (!startPath) {
        throw new Error(`Неизвестный сценарий: ${name}`);
      }
      scenarioSamples[name] = [];
      for (let sample = 0; sample < samples; sample++) {
        try {
          await navigate(browser.cdp, page, `${fixtureServer.baseUrl}${startPath}`);
          const result = await withTimeout(
            evaluateScenario(browser.cdp, page, name),
            20000,
            `${name} sample ${sample + 1}`
          );
          scenarioSamples[name].push({ metrics: result.metrics || {} });
        } catch (error) {
          scenarioSamples[name].push({ error: error.message });
        }
      }
    }

    return {
      browser: {
        path: browser.browser.path,
        version: browser.versionInfo.product || browser.browser.version || null,
        product: browser.versionInfo.product,
        protocolVersion: browser.versionInfo.protocolVersion
      },
      samples: scenarioSamples
    };
  } finally {
    if (browser) {
      await browser.close();
    }
    await fixtureServer.close();
  }
}

module.exports = {
  SCENARIO_START_PATHS,
  routeFragmentKey,
  findBrowser,
  startFixtureServer,
  runBrowserScenarios
};
