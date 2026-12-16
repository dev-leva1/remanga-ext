const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = path.join(__dirname, '..', '..');

/**
 * Загружает browser-global скрипт (без export) через vm без правок исходника
 * и возвращает указанную глобальную константу.
 */
function loadSource(relativePath, globalName) {
  const filePath = path.join(ROOT, relativePath);
  const source = fs.readFileSync(filePath, 'utf8');
  const wrapped = `(function() {\n${source}\nreturn ${globalName};\n})()`;

  return vm.runInThisContext(wrapped, { filename: filePath });
}

module.exports = { loadSource };
