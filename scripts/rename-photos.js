/**
 * Переименование фото результатов в канонический формат со значениями.
 *
 * Каталог: ФотоРезультаты/
 *   YYYY_MM_DD_10m24s.jpg         — кадр TIME эллипсоида (длительность)
 *   YYYY_MM_DD_165.4.jpg          — кадр CALORIES эллипсоида
 *   YYYY_MM_DD_2h02m21s_919.jpg   — итог с часов (длительность + ккал)
 *
 * Значения: data/photo-values.json (ручной/OCR ввод).
 *
 * Сырые IMGYYYYMMDDHHMMSS.jpg группируются по дате (по времени в имени):
 *   3 кадра — TIME, CALORIES, часы
 *   2 кадра ≤3 мин друг от друга — пара эллипсоида
 *   2 кадра с большим интервалом — эллипсоид + часы
 *   1 кадр — по photo-values.json (watch vs calories)
 *
 * Если файлы ещё лежат в устаревших Разминка/ или Часы/ — переносятся сюда.
 *
 * Usage:
 *   node scripts/rename-photos.js           # dry-run
 *   node scripts/rename-photos.js --apply   # переименовать + обновить ссылки в data/
 */
const fs = require('fs');
const path = require('path');
const { ROOT, PHOTOS, PHOTOS_LEGACY } = require('./lib');

const VALUES_PATH = path.join(ROOT, 'data', 'photo-values.json');
const APPLY = process.argv.includes('--apply');
const WARMUP_PAIR_GAP_SEC = 180;

const IMG_RE = /^IMG(\d{4})(\d{2})(\d{2})(\d{6})?/i;
const LEGACY_ROLE = /^(?<date>\d{4}_\d{2}_\d{2})_(?<role>Длит|Калории)\.jpe?g$/i;
const VALUE_DUR = /^(?<date>\d{4}_\d{2}_\d{2})_(?<dur>\d+h)?(?<m>\d+m)(?<s>\d+s)\.jpe?g$/i;
const VALUE_KCAL = /^(?<date>\d{4}_\d{2}_\d{2})_(?<kcal>\d+(?:\.\d+)?)\.jpe?g$/i;
const VALUE_WATCH =
  /^(?<date>\d{4}_\d{2}_\d{2})_(?<dur>(?:\d+h)?\d+m\d+s)_(?<kcal>\d+(?:\.\d+)?)\.jpe?g$/i;

function loadValues() {
  if (!fs.existsSync(VALUES_PATH)) {
    return { razminka: {}, watch: {} };
  }
  return JSON.parse(fs.readFileSync(VALUES_PATH, 'utf8'));
}

/** "10:24" → "10m24s"; "2:02:21" / "02:02:21" → "2h02m21s" */
function formatDurationToken(text) {
  if (text == null || text === '') return null;
  const s = String(text).trim().replace(',', '.');
  let m = s.match(/^(\d+):(\d{2}):(\d{2})$/);
  if (m) {
    const h = Number(m[1]);
    return `${h}h${String(m[2]).padStart(2, '0')}m${m[3]}s`;
  }
  m = s.match(/^(\d+):(\d{2})$/);
  if (m) return `${Number(m[1])}m${m[2]}s`;
  m = s.match(/^(\d+)h(\d{1,2})m(\d{1,2})s$/i);
  if (m) return `${Number(m[1])}h${String(m[2]).padStart(2, '0')}m${String(m[3]).padStart(2, '0')}s`;
  m = s.match(/^(\d+)m(\d{1,2})s$/i);
  if (m) return `${Number(m[1])}m${String(m[2]).padStart(2, '0')}s`;
  return null;
}

function formatCalToken(n) {
  if (n == null || n === '') return null;
  const x = Number(String(n).replace(',', '.'));
  if (!Number.isFinite(x)) return null;
  const raw = String(n).replace(',', '.');
  if (raw.includes('.')) return String(x);
  return String(Math.round(x) === x ? Math.round(x) : x);
}

function listImages(dir) {
  if (!fs.existsSync(dir)) return [];
  return fs
    .readdirSync(dir)
    .filter((f) => /\.jpe?g$/i.test(f) && !f.startsWith('.') && !f.startsWith('.__'))
    .sort();
}

function parseImgDate(name) {
  const m = name.match(IMG_RE);
  if (!m) return null;
  return {
    dateKey: `${m[1]}_${m[2]}_${m[3]}`,
    time: m[4] || '000000',
    file: name,
  };
}

function hhmmssToSec(t) {
  const s = String(t || '000000').padStart(6, '0');
  return Number(s.slice(0, 2)) * 3600 + Number(s.slice(2, 4)) * 60 + Number(s.slice(4, 6));
}

function item(fromDir, from, to, kind, extra = {}) {
  return { fromDir, toDir: PHOTOS, from, to, kind, ...extra };
}

function skipIfSame(fromDir, from, to, kind) {
  const sameDir = path.resolve(fromDir) === path.resolve(PHOTOS);
  return item(fromDir, from, to, kind, { skip: sameDir && from === to });
}

function pushWatch(plan, warnings, fromDir, from, dateKey, values) {
  const v = values.watch?.[dateKey] || {};
  const dTok = formatDurationToken(v.duration);
  const cTok = formatCalToken(v.calories);
  if (!dTok || !cTok) {
    warnings.push(`Часы ${dateKey} (${from}): нет duration/calories в photo-values.json`);
    return;
  }
  plan.push(skipIfSame(fromDir, from, `${dateKey}_${dTok}_${cTok}.jpg`, 'watch'));
}

function pushWarmupDuration(plan, warnings, fromDir, from, dateKey, values) {
  const v = values.razminka?.[dateKey] || {};
  const tok = formatDurationToken(v.duration);
  if (!tok) {
    warnings.push(`Нет duration для ${from}`);
    return;
  }
  plan.push(skipIfSame(fromDir, from, `${dateKey}_${tok}.jpg`, 'duration'));
}

function pushWarmupCalories(plan, warnings, fromDir, from, dateKey, values, extra = {}) {
  const v = values.razminka?.[dateKey] || {};
  const tok = formatCalToken(v.calories);
  if (!tok) {
    warnings.push(`Нет calories для ${from}`);
    return;
  }
  plan.push(skipIfSame(fromDir, from, `${dateKey}_${tok}.jpg`, 'calories', extra));
}

function classifyImgGroup(dateKey, items, values) {
  const sorted = [...items].sort((a, b) => a.time.localeCompare(b.time) || a.file.localeCompare(b.file));
  const r = values.razminka?.[dateKey] || {};
  const w = values.watch?.[dateKey] || {};
  const hasR = r.duration != null || r.calories != null;
  const hasW = w.duration != null && w.calories != null;
  const n = sorted.length;

  if (n >= 3) {
    const out = { duration: sorted[0], calories: sorted[1], watch: sorted[n - 1] };
    if (n > 3) out.extra = sorted.slice(2, n - 1);
    return out;
  }
  if (n === 2) {
    const gap = hhmmssToSec(sorted[1].time) - hhmmssToSec(sorted[0].time);
    if (gap <= WARMUP_PAIR_GAP_SEC) {
      return { duration: sorted[0], calories: sorted[1] };
    }
    return { calories: sorted[0], watch: sorted[1] };
  }
  if (n === 1) {
    if (hasW && !hasR) return { watch: sorted[0] };
    if (hasR && !hasW) return { calories: sorted[0] };
    if (hasW) return { watch: sorted[0] };
    if (hasR) return { calories: sorted[0] };
    return { calories: sorted[0] };
  }
  return {};
}

function planNamedAndRaw(fromDir, files, values, forceKind) {
  const plan = [];
  const warnings = [];
  const byDate = new Map();

  for (const f of files) {
    const img = parseImgDate(f);
    if (img) {
      if (forceKind === 'watch') {
        pushWatch(plan, warnings, fromDir, f, img.dateKey, values);
        continue;
      }
      if (!byDate.has(img.dateKey)) byDate.set(img.dateKey, []);
      byDate.get(img.dateKey).push({ ...img, fromDir });
      continue;
    }

    const watch = f.match(VALUE_WATCH);
    if (watch) {
      pushWatch(plan, warnings, fromDir, f, watch.groups.date, values);
      continue;
    }

    const leg = f.match(LEGACY_ROLE);
    if (leg) {
      const dateKey = leg.groups.date;
      const role = /длит/i.test(leg.groups.role) ? 'duration' : 'calories';
      if (role === 'duration') pushWarmupDuration(plan, warnings, fromDir, f, dateKey, values);
      else pushWarmupCalories(plan, warnings, fromDir, f, dateKey, values);
      continue;
    }

    const dur = f.match(VALUE_DUR);
    if (dur) {
      const dateKey = dur.groups.date;
      const v = values.razminka?.[dateKey];
      const want = v?.duration ? `${dateKey}_${formatDurationToken(v.duration)}.jpg` : f;
      plan.push(skipIfSame(fromDir, f, want, 'duration'));
      continue;
    }

    const kcal = f.match(VALUE_KCAL);
    if (kcal) {
      const dateKey = kcal.groups.date;
      const v = values.razminka?.[dateKey];
      if (v?.calories != null) {
        const want = `${dateKey}_${formatCalToken(v.calories)}.jpg`;
        plan.push(skipIfSame(fromDir, f, want, 'calories'));
        continue;
      }
    }

    if (VALUE_DUR.test(f) || VALUE_KCAL.test(f) || VALUE_WATCH.test(f)) {
      plan.push(skipIfSame(fromDir, f, f, 'keep'));
    } else {
      warnings.push(`Не разобрано имя: ${path.relative(ROOT, path.join(fromDir, f))}`);
    }
  }

  for (const [dateKey, items] of [...byDate.entries()].sort()) {
    const roles =
      forceKind === 'warmup'
        ? items.length >= 2
          ? { duration: items.sort((a, b) => a.time.localeCompare(b.time))[0], calories: items.sort((a, b) => a.time.localeCompare(b.time))[1] }
          : { calories: items[0] }
        : classifyImgGroup(dateKey, items, values);

    if (roles.extra && roles.extra.length) {
      warnings.push(`${dateKey}: лишние IMG (${roles.extra.map((x) => x.file).join(', ')}) — не переименованы`);
    }
    if (roles.duration) {
      pushWarmupDuration(plan, warnings, roles.duration.fromDir || fromDir, roles.duration.file, dateKey, values);
    }
    if (roles.calories) {
      pushWarmupCalories(plan, warnings, roles.calories.fromDir || fromDir, roles.calories.file, dateKey, values);
    }
    if (roles.watch) {
      pushWatch(plan, warnings, roles.watch.fromDir || fromDir, roles.watch.file, dateKey, values);
    }
    if (!roles.duration && !roles.calories && !roles.watch) {
      warnings.push(`${dateKey}: ${items.length} IMG-файлов, роль не определена`);
    }
  }

  return { plan, warnings };
}

function planAll(values) {
  const plan = [];
  const warnings = [];

  const main = planNamedAndRaw(PHOTOS, listImages(PHOTOS), values, null);
  plan.push(...main.plan);
  warnings.push(...main.warnings);

  const leftoverR = listImages(PHOTOS_LEGACY.razminka);
  if (leftoverR.length) {
    const r = planNamedAndRaw(PHOTOS_LEGACY.razminka, leftoverR, values, 'warmup');
    plan.push(...r.plan);
    warnings.push(...r.warnings);
  }

  const leftoverW = listImages(PHOTOS_LEGACY.watch);
  if (leftoverW.length) {
    const w = planNamedAndRaw(PHOTOS_LEGACY.watch, leftoverW, values, 'watch');
    plan.push(...w.plan);
    warnings.push(...w.warnings);
  }

  return { plan, warnings };
}

function collectTextFiles() {
  const out = [];
  const walk = (dir) => {
    if (!fs.existsSync(dir)) return;
    for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
      if (ent.name === 'node_modules' || ent.name === 'Old' || ent.name === '.git') continue;
      const full = path.join(dir, ent.name);
      if (ent.isDirectory()) walk(full);
      else if (/\.(json|jsonl|md|js|html)$/i.test(ent.name)) out.push(full);
    }
  };
  walk(path.join(ROOT, 'data'));
  walk(path.join(ROOT, 'docs'));
  walk(path.join(ROOT, 'scripts'));
  for (const f of ['AGENTS.md', 'README.md', 'Agents.md']) {
    const p = path.join(ROOT, f);
    if (fs.existsSync(p)) out.push(p);
  }
  return [...new Set(out)];
}

function relPhoto(dir, name) {
  return `${path.relative(ROOT, dir).replace(/\\/g, '/')}/${name}`;
}

function applyRenames(plan) {
  const map = new Map();
  const phase1 = [];
  fs.mkdirSync(PHOTOS, { recursive: true });

  for (const it of plan) {
    if (it.skip) continue;
    const fromAbs = path.join(it.fromDir, it.from);
    const toAbs = path.join(it.toDir, it.to);
    if (!fs.existsSync(fromAbs)) {
      console.warn('MISSING', fromAbs);
      continue;
    }
    if (path.resolve(fromAbs) === path.resolve(toAbs)) continue;
    if (fs.existsSync(toAbs)) {
      throw new Error(`Target exists: ${toAbs}`);
    }
    map.set(relPhoto(it.fromDir, it.from), relPhoto(it.toDir, it.to));
    const tmp = path.join(it.fromDir, `.__tmp_rename__${it.from}`);
    fs.renameSync(fromAbs, tmp);
    phase1.push({ tmp, toAbs });
  }
  for (const { tmp, toAbs } of phase1) {
    fs.mkdirSync(path.dirname(toAbs), { recursive: true });
    fs.renameSync(tmp, toAbs);
  }
  return map;
}

function updateReferences(map) {
  const pairs = [...map.entries()].sort((a, b) => b[0].length - a[0].length);
  let filesChanged = 0;
  let replacements = 0;
  for (const file of collectTextFiles()) {
    let text = fs.readFileSync(file, 'utf8');
    const orig = text;
    for (const [from, to] of pairs) {
      if (!text.includes(from)) continue;
      const parts = text.split(from);
      replacements += parts.length - 1;
      text = parts.join(to);
    }
    if (text !== orig) {
      fs.writeFileSync(file, text, 'utf8');
      filesChanged += 1;
      console.log('updated refs:', path.relative(ROOT, file));
    }
  }
  return { filesChanged, replacements };
}

function main() {
  const values = loadValues();
  const { plan, warnings } = planAll(values);

  console.log(APPLY ? 'APPLY mode' : 'DRY-RUN (pass --apply to rename)');
  console.log('--- plan ---');
  for (const it of plan) {
    if (it.skip) continue;
    const from = relPhoto(it.fromDir, it.from);
    const to = relPhoto(it.toDir, it.to);
    if (from === to) continue;
    console.log(`${from} → ${to}`);
  }
  if (warnings.length) {
    console.log('--- warnings ---');
    warnings.forEach((x) => console.warn(x));
  }
  const moves = plan.filter((p) => {
    if (p.skip) return false;
    const from = relPhoto(p.fromDir, p.from);
    const to = relPhoto(p.toDir, p.to);
    return from !== to;
  });
  console.log(`Moves: ${moves.length}`);

  if (!APPLY) return;

  const map = applyRenames(plan);
  console.log(`Renamed files: ${moves.length}`);
  const { filesChanged, replacements } = updateReferences(map);
  console.log(`Reference files updated: ${filesChanged}, replacements: ${replacements}`);

  const mapPath = path.join(ROOT, 'data', 'photo-rename-map.json');
  const prev = fs.existsSync(mapPath) ? JSON.parse(fs.readFileSync(mapPath, 'utf8')) : {};
  const serial = { ...prev };
  for (const [k, v] of map) {
    if (k.includes('/')) serial[k] = v;
  }
  for (const [oldP, mid] of Object.entries(prev)) {
    if (serial[mid]) serial[oldP] = serial[mid];
  }
  fs.writeFileSync(mapPath, JSON.stringify(serial, null, 2) + '\n', 'utf8');
  console.log('Map:', path.relative(ROOT, mapPath));
}

main();
