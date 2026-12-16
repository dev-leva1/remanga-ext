import test from 'node:test';
import assert from 'node:assert/strict';
import AppConfig from '../src/config/AppConfig.js';

const VALID_TOKEN = `123456:${'A'.repeat(30)}`;
const validEnv = {
  BOT_TOKEN: VALID_TOKEN,
  ADMIN_IDS: '111, 222',
  DB_HOST: 'localhost',
  DB_PORT: '5432',
  DB_NAME: 'feedback',
  DB_USER: 'bot',
  DB_PASSWORD: 'secret',
  TELEGRAM_API_ROOT: 'https://api.telegram.org'
};

function makeEnv(overrides = {}) {
  return { ...validEnv, ...overrides };
}

test('AppConfig требует объект env', () => {
  assert.throws(() => new AppConfig(), /Environment config is required/);
  assert.throws(() => new AppConfig(null), /Environment config is required/);
  assert.throws(() => new AppConfig('env'), /Environment config is required/);
});

test('AppConfig создаётся из валидного env и замораживает поля', () => {
  const config = AppConfig.fromEnv(makeEnv({ DB_HOST: '  localhost  ' }));

  assert.equal(config.botToken, VALID_TOKEN);
  assert.equal(config.telegramApiRoot, 'https://api.telegram.org');
  assert.deepEqual(config.adminIds, [111, 222]);
  assert.deepEqual(config.database, {
    host: 'localhost',
    port: 5432,
    database: 'feedback',
    user: 'bot',
    password: 'secret'
  });
  assert.ok(config instanceof AppConfig);
  assert.ok(Object.isFrozen(config));
  assert.ok(Object.isFrozen(config.adminIds));
  assert.ok(Object.isFrozen(config.database));
});

test('AppConfig требует обязательные переменные окружения', () => {
  ['BOT_TOKEN', 'ADMIN_IDS', 'DB_HOST', 'DB_PORT', 'DB_NAME', 'DB_USER', 'DB_PASSWORD'].forEach(key => {
    const env = makeEnv();
    delete env[key];
    assert.throws(() => new AppConfig(env), new RegExp(`${key} not found in environment`));
  });

  assert.throws(() => new AppConfig(makeEnv({ DB_HOST: '   ' })), /DB_HOST not found in environment/);
  assert.throws(() => new AppConfig(makeEnv({ ADMIN_IDS: '' })), /ADMIN_IDS not found in environment/);
});

test('AppConfig валидирует BOT_TOKEN', () => {
  assert.equal(new AppConfig(makeEnv({ BOT_TOKEN: `42:${'aB_1-'.repeat(6)}` })).botToken, `42:${'aB_1-'.repeat(6)}`);

  [
    'not-a-token',
    '123:short',
    `abc:${'A'.repeat(30)}`,
    `123:${'A'.repeat(29)}`,
    `${123}:${'A'.repeat(30)}!`
  ].forEach(token => {
    assert.throws(() => new AppConfig(makeEnv({ BOT_TOKEN: token })), /BOT_TOKEN has invalid Telegram token format/);
  });
});

test('AppConfig парсит и дедуплицирует ADMIN_IDS', () => {
  assert.deepEqual(new AppConfig(makeEnv({ ADMIN_IDS: ' 111 , 222,111 ' })).adminIds, [111, 222]);

  ['111, abc', '0', '-5', '1.5', '111, 222, bad'].forEach(adminIds => {
    assert.throws(() => new AppConfig(makeEnv({ ADMIN_IDS: adminIds })), /ADMIN_IDS contains invalid Telegram user IDs/);
  });

  assert.throws(() => new AppConfig(makeEnv({ ADMIN_IDS: ' , ' })), /ADMIN_IDS must contain at least one valid Telegram user ID/);
});

test('AppConfig проверяет границы DB_PORT', () => {
  assert.equal(new AppConfig(makeEnv({ DB_PORT: '1' })).database.port, 1);
  assert.equal(new AppConfig(makeEnv({ DB_PORT: '65535' })).database.port, 65535);
  assert.equal(new AppConfig(makeEnv({ DB_PORT: ' 5432 ' })).database.port, 5432);

  ['0', '65536'].forEach(port => {
    assert.throws(() => new AppConfig(makeEnv({ DB_PORT: port })), /DB_PORT must be between 1 and 65535/);
  });

  ['abc', '5432.5', '-1'].forEach(port => {
    assert.throws(() => new AppConfig(makeEnv({ DB_PORT: port })), /DB_PORT must be a number/);
  });
});

test('AppConfig нормализует и валидирует TELEGRAM_API_ROOT', () => {
  const withoutRoot = makeEnv();
  delete withoutRoot.TELEGRAM_API_ROOT;
  assert.equal(new AppConfig(withoutRoot).telegramApiRoot, 'https://api.telegram.org');
  assert.equal(new AppConfig(makeEnv({ TELEGRAM_API_ROOT: '   ' })).telegramApiRoot, 'https://api.telegram.org');
  assert.equal(new AppConfig(makeEnv({ TELEGRAM_API_ROOT: 'https://example.com/api///' })).telegramApiRoot, 'https://example.com/api');
  assert.equal(new AppConfig(makeEnv({ TELEGRAM_API_ROOT: 'https://api.telegram.org/' })).telegramApiRoot, 'https://api.telegram.org');

  assert.throws(() => new AppConfig(makeEnv({ TELEGRAM_API_ROOT: 'http://api.telegram.org' })), /must use HTTPS/);
  assert.throws(() => new AppConfig(makeEnv({ TELEGRAM_API_ROOT: 'not a url' })), /must be a valid URL/);
});
