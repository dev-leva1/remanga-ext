const test = require('node:test');
const assert = require('node:assert/strict');
const { loadSource } = require('./helpers/load-source');

const validators = loadSource('src/utils/validators.js', 'validators');

test('isChapterId принимает положительные целые ID', () => {
  assert.equal(validators.isChapterId(1), true);
  assert.equal(validators.isChapterId('42'), true);
  assert.equal(validators.isChapterId(' 42 '), true);
  assert.equal(validators.isChapterId(Number.MAX_SAFE_INTEGER - 1), true);
});

test('isChapterId отклоняет невалидные ID', () => {
  assert.equal(validators.isChapterId(0), false);
  assert.equal(validators.isChapterId('0'), false);
  assert.equal(validators.isChapterId(-1), false);
  assert.equal(validators.isChapterId(1.5), false);
  assert.equal(validators.isChapterId(Number.MAX_SAFE_INTEGER), false);
  assert.equal(validators.isChapterId(Number.POSITIVE_INFINITY), false);
  assert.equal(validators.isChapterId('abc'), false);
  assert.equal(validators.isChapterId(''), false);
  assert.equal(validators.isChapterId(null), false);
});

test('isChapterIds проверяет массив ID', () => {
  assert.equal(validators.isChapterIds([1, '2', 3]), true);
  assert.equal(validators.isChapterIds([]), false);
  assert.equal(validators.isChapterIds('1'), false);
  assert.equal(validators.isChapterIds([1, 0]), false);
  assert.equal(validators.isChapterIds([1, 'abc']), false);
});

test('sanitizeChapterId возвращает число или бросает ошибку', () => {
  assert.equal(validators.sanitizeChapterId(' 42 '), 42);
  assert.equal(validators.sanitizeChapterId(7), 7);
  assert.throws(() => validators.sanitizeChapterId(0), /Невалидный ID главы/);
  assert.throws(() => validators.sanitizeChapterId('abc'), /Невалидный ID главы/);
});

test('sanitizeChapterIds нормализует массив и проверяет границы', () => {
  assert.deepEqual(validators.sanitizeChapterIds(['1', ' 2 ', 3]), [1, 2, 3]);
  assert.throws(() => validators.sanitizeChapterIds('1'), /массивом/);
  assert.throws(() => validators.sanitizeChapterIds([]), /пустым/);
  assert.throws(() => validators.sanitizeChapterIds([1, 0]), /Невалидный ID главы/);

  const maxIds = Array.from({ length: 1000 }, (_, index) => index + 1);
  assert.equal(validators.sanitizeChapterIds(maxIds).length, 1000);

  const tooManyIds = Array.from({ length: 1001 }, (_, index) => index + 1);
  assert.throws(() => validators.sanitizeChapterIds(tooManyIds), /максимум 1000/);
});

test('isDelay принимает целые значения 1000..60000', () => {
  assert.equal(validators.isDelay(1000), true);
  assert.equal(validators.isDelay(60000), true);
  assert.equal(validators.isDelay(' 5000 '), true);
  assert.equal(validators.isDelay(999), false);
  assert.equal(validators.isDelay(60001), false);
  assert.equal(validators.isDelay(1500.5), false);
  assert.equal(validators.isDelay('abc'), false);
  assert.equal(validators.isDelay(null), false);
});

test('isValidToken проверяет длину и символы токена', () => {
  assert.equal(validators.isValidToken('a'.repeat(20)), true);
  assert.equal(validators.isValidToken('a'.repeat(100)), true);
  assert.equal(validators.isValidToken('Ab_9-'.repeat(4)), true);
  assert.equal(validators.isValidToken('a'.repeat(19)), false);
  assert.equal(validators.isValidToken('a'.repeat(101)), false);
  assert.equal(validators.isValidToken('!'.repeat(20)), false);
  assert.equal(validators.isValidToken('a'.repeat(19) + ' '), false);
  assert.equal(validators.isValidToken(123), false);
});

test('isMirrorHost и isSupportedHost проверяют хосты ReManga', () => {
  assert.equal(validators.isMirrorHost('xn--80aaig9ahr.xn--c1avg'), true);
  assert.equal(validators.isMirrorHost('XN--80AAIG9AHR.XN--C1AVG'), true);
  assert.equal(validators.isMirrorHost('m.xn--80aaig9ahr.xn--c1avg'), false);
  assert.equal(validators.isMirrorHost('remanga.org'), false);
  assert.equal(validators.isMirrorHost('evil-xn--80aaig9ahr.xn--c1avg'), false);

  assert.equal(validators.isSupportedHost('remanga.org'), true);
  assert.equal(validators.isSupportedHost('m.remanga.org'), true);
  assert.equal(validators.isSupportedHost('xn--80aaig9ahr.xn--c1avg'), true);
  assert.equal(validators.isSupportedHost('m.xn--80aaig9ahr.xn--c1avg'), true);
  assert.equal(validators.isSupportedHost('remanga.org.evil.com'), false);
  assert.equal(validators.isSupportedHost('evilremanga.org'), false);
  assert.equal(validators.isSupportedHost(''), false);
});

test('sanitizeGuildName обрезает и проверяет длину', () => {
  assert.equal(validators.sanitizeGuildName('  Гильдия  '), 'Гильдия');
  assert.equal(validators.sanitizeGuildName('a'.repeat(100)), 'a'.repeat(100));
  assert.throws(() => validators.sanitizeGuildName('   '), /Невалидная длина/);
  assert.throws(() => validators.sanitizeGuildName('a'.repeat(101)), /Невалидная длина/);
  assert.throws(() => validators.sanitizeGuildName(123), /строкой/);
});

test('sanitizeOptionalCommentText нормализует текст и удаляет control chars', () => {
  assert.equal(validators.sanitizeOptionalCommentText(null), '');
  assert.equal(validators.sanitizeOptionalCommentText(undefined), '');
  assert.equal(validators.sanitizeOptionalCommentText('  hi  '), 'hi');
  assert.equal(validators.sanitizeOptionalCommentText('a\u0000\u0007b\u000bc\u000cd\u001fe\u007ff'), 'abcdef');
  assert.equal(
    validators.sanitizeOptionalCommentText('  line1  \r\nline2\rline3 \t \nline4  '),
    'line1\nline2\nline3\nline4'
  );
  assert.equal(validators.sanitizeOptionalCommentText('a\tb'), 'a\tb');
  assert.equal(validators.sanitizeOptionalCommentText('x'.repeat(500)), 'x'.repeat(500));
  assert.throws(() => validators.sanitizeOptionalCommentText('x'.repeat(501)), /500/);
  assert.throws(() => validators.sanitizeOptionalCommentText(123), /строкой/);
});

test('sanitizeCommentText запрещает пустой текст', () => {
  assert.equal(validators.sanitizeCommentText(' hello '), 'hello');
  assert.throws(() => validators.sanitizeCommentText(null), /не может быть пустым/);
  assert.throws(() => validators.sanitizeCommentText('   '), /не может быть пустым/);
  assert.throws(() => validators.sanitizeCommentText('\u0000\u0007'), /не может быть пустым/);
});

test('sanitizeSettings требует plain object', () => {
  assert.throws(() => validators.sanitizeSettings(null), /объектом/);
  assert.throws(() => validators.sanitizeSettings([]), /объектом/);
  assert.throws(() => validators.sanitizeSettings('settings'), /объектом/);
  assert.deepEqual(validators.sanitizeSettings({}), {});
});

test('sanitizeSettings приводит булевы поля и отбрасывает неизвестные ключи', () => {
  const result = validators.sanitizeSettings({
    autoLike: 1,
    autoCommentEnabled: 0,
    notificationsEnabled: 'yes',
    skipProcessed: '',
    autoUpdateEnabled: true,
    blockCustomThemes: 1,
    hideChatIndicator: 0,
    highlightGuilds: 1,
    userTooltipEnabled: true,
    randomTitleButtonEnabled: 1,
    titleCoverPreviewEnabled: 0,
    unknownKey: 'drop'
  });

  assert.deepEqual(result, {
    autoLike: true,
    autoCommentEnabled: false,
    notificationsEnabled: true,
    skipProcessed: false,
    autoUpdateEnabled: true,
    blockCustomThemes: true,
    hideChatIndicator: false,
    highlightGuilds: true,
    userTooltipEnabled: true,
    randomTitleButtonEnabled: true,
    titleCoverPreviewEnabled: false
  });
});

test('sanitizeSettings валидирует числовые поля', () => {
  assert.deepEqual(validators.sanitizeSettings({ notificationDuration: 1 }), { notificationDuration: 1 });
  assert.deepEqual(validators.sanitizeSettings({ notificationDuration: ' 10 ' }), { notificationDuration: 10 });
  assert.deepEqual(validators.sanitizeSettings({ notificationDuration: 0 }), {});
  assert.deepEqual(validators.sanitizeSettings({ notificationDuration: 11 }), {});
  assert.deepEqual(validators.sanitizeSettings({ notificationDuration: 2.5 }), {});

  assert.deepEqual(validators.sanitizeSettings({ batchSize: 1 }), { batchSize: 1 });
  assert.deepEqual(validators.sanitizeSettings({ batchSize: ' 50 ' }), { batchSize: 50 });
  assert.deepEqual(validators.sanitizeSettings({ batchSize: 0 }), {});
  assert.deepEqual(validators.sanitizeSettings({ batchSize: 51 }), {});
  assert.deepEqual(validators.sanitizeSettings({ batchSize: 'abc' }), {});
});

test('sanitizeSettings санитизирует autoCommentText', () => {
  assert.deepEqual(
    validators.sanitizeSettings({ autoCommentText: '  Привет\u0000 мир  ' }),
    { autoCommentText: 'Привет мир' }
  );
  assert.deepEqual(validators.sanitizeSettings({ autoCommentText: null }), { autoCommentText: '' });
  assert.throws(
    () => validators.sanitizeSettings({ autoCommentText: 123 }),
    /Текст комментария должен быть строкой/
  );
});

test('sanitizeSettings фильтрует hideProfileBlocks по allowlist', () => {
  const result = validators.sanitizeSettings({
    hideProfileBlocks: {
      statistics: 1,
      badges: 0,
      achievements: true,
      favoriteCards: 'yes',
      publishers: false,
      guilds: 1,
      friends: 0,
      followers: 1,
      comments: 0,
      evil: true
    }
  });

  assert.deepEqual(result.hideProfileBlocks, {
    statistics: true,
    badges: false,
    achievements: true,
    favoriteCards: true,
    publishers: false,
    guilds: true,
    friends: false,
    followers: true,
    comments: false
  });
  assert.deepEqual(Object.keys(result.hideProfileBlocks), [
    'statistics',
    'badges',
    'achievements',
    'favoriteCards',
    'publishers',
    'guilds',
    'friends',
    'followers',
    'comments'
  ]);

  assert.deepEqual(validators.sanitizeSettings({ hideProfileBlocks: null }), {});
  assert.deepEqual(validators.sanitizeSettings({ hideProfileBlocks: [] }), {});
  assert.deepEqual(validators.sanitizeSettings({ hideProfileBlocks: 'all' }), {});
});

test('sanitizeSettings валидирует feedbackBotUsername', () => {
  assert.deepEqual(
    validators.sanitizeSettings({ feedbackBotUsername: ' @Remanga_Bot ' }),
    { feedbackBotUsername: 'Remanga_Bot' }
  );
  assert.deepEqual(validators.sanitizeSettings({ feedbackBotUsername: 'abcde' }), { feedbackBotUsername: 'abcde' });
  assert.deepEqual(validators.sanitizeSettings({ feedbackBotUsername: 'a'.repeat(32) }), { feedbackBotUsername: 'a'.repeat(32) });

  assert.deepEqual(validators.sanitizeSettings({ feedbackBotUsername: 'abcd' }), {});
  assert.deepEqual(validators.sanitizeSettings({ feedbackBotUsername: 'a'.repeat(33) }), {});
  assert.deepEqual(validators.sanitizeSettings({ feedbackBotUsername: 'bad-bot' }), {});
  assert.deepEqual(validators.sanitizeSettings({ feedbackBotUsername: '@' }), {});
});
