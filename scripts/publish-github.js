/**
 * Публикация журнала в GitHub после записи тренировки.
 * Коммитит изменения и пушит в origin, если репозиторий уже настроен.
 *
 *   node scripts/publish-github.js
 *   node scripts/publish-github.js --message "текст коммита"
 */
const { execFileSync } = require('child_process');
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');

function git(args, opts = {}) {
  return execFileSync('git', args, {
    cwd: ROOT,
    encoding: 'utf8',
    stdio: opts.stdio || ['ignore', 'pipe', 'pipe'],
  });
}

function hasOrigin() {
  try {
    const remotes = git(['remote']);
    return remotes.split(/\r?\n/).includes('origin');
  } catch (_) {
    return false;
  }
}

function publish(message) {
  if (!fs.existsSync(path.join(ROOT, '.git'))) {
    console.warn('GitHub: локальный репозиторий ещё не создан, пуш пропущен.');
    return { skipped: true, reason: 'no-git' };
  }
  if (!hasOrigin()) {
    console.warn('GitHub: remote origin не задан, пуш пропущен.');
    return { skipped: true, reason: 'no-origin' };
  }

  git(['add', '-A']);
  const status = git(['status', '--porcelain']).trim();
  if (!status) {
    console.log('GitHub: изменений нет.');
    return { skipped: true, reason: 'clean' };
  }

  const msg = message || 'Обновить журнал тренировок и дашборд';
  git(['commit', '-m', msg]);
  git(['push', 'origin', 'HEAD'], { stdio: 'inherit' });
  console.log('GitHub: изменения отправлены.');
  return { skipped: false };
}

function main() {
  const args = process.argv.slice(2);
  const idx = args.indexOf('--message');
  const message = idx >= 0 ? args[idx + 1] : null;
  try {
    publish(message);
  } catch (err) {
    const detail = (err.stderr || err.stdout || err.message || '').toString().trim();
    console.warn('GitHub: публикация не удалась:', detail || err.message);
    process.exitCode = 1;
  }
}

if (require.main === module) {
  main();
}

module.exports = { publish };
