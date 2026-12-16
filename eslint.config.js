const js = require('@eslint/js');
const globals = require('globals');

const styleRules = {
  indent: ['error', 2],
  'linebreak-style': 'off',
  quotes: ['error', 'single', { avoidEscape: true }],
  semi: ['error', 'always'],
  'no-console': 'off',
  'prefer-const': 'error',
  'no-var': 'error',
  eqeqeq: ['error', 'always'],
  curly: ['error', 'all'],
  'brace-style': ['error', '1tbs'],
  'comma-dangle': ['error', 'never'],
  'arrow-spacing': 'error',
  'space-before-blocks': 'error',
  'keyword-spacing': 'error',
  'no-trailing-spaces': 'error',
  'no-multiple-empty-lines': ['error', { max: 1 }],
  'eol-last': ['error', 'always']
};

// Userscript sources are concatenated into one script, so top-level declarations are shared across files.
const userscriptGlobals = Object.fromEntries([
  'ApiClient',
  'AutoCommenter',
  'AutoLiker',
  'ChapterManager',
  'CommentRateLimiter',
  'CommentSectionDetector',
  'Config',
  'DESIGN_TOKENS',
  'FeedbackButton',
  'GuildHighlighter',
  'HeaderCustomizer',
  'NavigationCoordinator',
  'Notifications',
  'ProfileCustomizer',
  'RandomTitleNavigator',
  'RemangaExtension',
  'SettingsPage',
  'SettingsPageController',
  'SettingsPanel',
  'Statistics',
  'TitleCoverPreview',
  'TooltipRenderer',
  'UpdateChecker',
  'UserTooltip',
  'buttonStyles',
  'changelogParser',
  'domUtils',
  'logger',
  'modalStyles',
  'overlayStyles',
  'toastStyles',
  'validators'
].map(name => [name, 'readonly']));

module.exports = [
  {
    ignores: [
      'dist/**',
      'node_modules/**',
      'feedback-bot/node_modules/**',
      '.agents/**',
      '.claude/**'
    ]
  },
  js.configs.recommended,
  {
    files: ['src/**/*.js'],
    languageOptions: {
      ecmaVersion: 2022,
      sourceType: 'script',
      globals: {
        ...globals.browser,
        ...globals.greasemonkey,
        ...userscriptGlobals,
        GM: 'readonly',
        unsafeWindow: 'readonly'
      }
    },
    rules: {
      ...styleRules,
      'no-redeclare': ['error', { builtinGlobals: false }],
      'no-unused-vars': ['error', { vars: 'local' }]
    }
  },
  {
    files: ['debug-menu.js'],
    languageOptions: {
      ecmaVersion: 2022,
      sourceType: 'script',
      globals: {
        ...globals.browser
      }
    },
    rules: styleRules
  },
  {
    files: ['build.js', 'eslint.config.js', 'scripts/**/*.js', 'test/**/*.js'],
    languageOptions: {
      ecmaVersion: 2022,
      sourceType: 'commonjs',
      globals: {
        ...globals.node
      }
    },
    rules: styleRules
  },
  {
    files: ['feedback-bot/src/**/*.js', 'feedback-bot/test/**/*.js'],
    languageOptions: {
      ecmaVersion: 2022,
      sourceType: 'module',
      globals: {
        ...globals.node
      }
    }
  }
];
