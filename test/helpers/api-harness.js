const fs = require('node:fs');
const path = require('node:path');
const { loadSource } = require('./load-source');

const API_FIXTURE_DIR = path.join(__dirname, '..', 'fixtures', 'api');
const TEST_TOKEN = 'synthetic-token-0123456789abcdef';

const API_HOSTS = [
  {
    name: 'remanga.org',
    hostname: 'remanga.org',
    baseURL: 'https://api.remanga.org'
  },
  {
    name: 'mirror',
    hostname: 'xn--80aaig9ahr.xn--c1avg',
    baseURL: 'https://api.xn--80aaig9ahr.xn--c1avg'
  }
];

let ApiClient = null;

function loadApiClient() {
  if (!ApiClient) {
    global.validators = loadSource('src/utils/validators.js', 'validators');
    global.logger = { warn() {}, info() {}, error() {}, debug() {} };
    ApiClient = loadSource('src/core/ApiClient.js', 'ApiClient');
  }
  return ApiClient;
}

function loadApiFixture(name) {
  return JSON.parse(fs.readFileSync(path.join(API_FIXTURE_DIR, name), 'utf8'));
}

function listApiFixtures() {
  return fs.readdirSync(API_FIXTURE_DIR)
    .filter(name => name.endsWith('.json'))
    .sort();
}

function jsonResponse(body, status = 200) {
  return { status, responseText: JSON.stringify(body) };
}

function emptyResponse(status = 204) {
  return { status, responseText: '' };
}

function rawResponse(status, responseText) {
  return { status, responseText };
}

function restoreGlobal(name, previousValue, hadProperty) {
  if (hadProperty) {
    global[name] = previousValue;
  } else {
    delete global[name];
  }
}

function createApiHarness(t, host, responder) {
  const requests = [];
  const previous = {
    window: { had: 'window' in global, value: global.window },
    document: { had: 'document' in global, value: global.document },
    GM: { had: 'GM' in global, value: global.GM }
  };

  global.window = { location: { hostname: host.hostname } };
  global.document = { cookie: `auth:token=${encodeURIComponent(TEST_TOKEN)}` };
  global.GM = {
    xmlHttpRequest(options) {
      requests.push({
        method: options.method,
        url: options.url,
        headers: { ...options.headers },
        data: options.data,
        timeout: options.timeout
      });

      const reply = typeof responder === 'function'
        ? responder(requests.length - 1, options)
        : responder;

      if (!reply) {
        throw new Error('Mock GM.xmlHttpRequest не получил ответ');
      }
      if (reply.type === 'error') {
        options.onerror(new Error('mock network error'));
        return;
      }
      if (reply.type === 'timeout') {
        options.ontimeout();
        return;
      }
      options.onload(reply);
    }
  };

  t.after(() => {
    restoreGlobal('window', previous.window.value, previous.window.had);
    restoreGlobal('document', previous.document.value, previous.document.had);
    restoreGlobal('GM', previous.GM.value, previous.GM.had);
  });

  const client = new (loadApiClient())();
  client.init();
  client.rateLimit = async () => {
    client.requestCount++;
    client.lastRequestTime = Date.now();
  };

  return { client, requests };
}

module.exports = {
  API_FIXTURE_DIR,
  API_HOSTS,
  TEST_TOKEN,
  createApiHarness,
  emptyResponse,
  jsonResponse,
  listApiFixtures,
  loadApiFixture,
  rawResponse
};
