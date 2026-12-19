const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const DATA = path.join(ROOT, 'data');
const WORKOUTS = path.join(DATA, 'workouts');
const CARDIO_LOG = path.join(DATA, 'cardio', 'log.jsonl');
const META_PATH = path.join(DATA, 'meta.json');
const EXPORTS = path.join(ROOT, 'exports');
const PHOTOS = path.join(ROOT, 'ФотоРезультаты');
const PHOTOS_LEGACY = {
  razminka: path.join(ROOT, 'Разминка'),
  watch: path.join(ROOT, 'Часы'),
};

function readJson(filePath) {
  return JSON.parse(fs.readFileSync(filePath, 'utf8'));
}

function writeJson(filePath, data) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, JSON.stringify(data, null, 2) + '\n', 'utf8');
}

function ensureDir(dir) {
  fs.mkdirSync(dir, { recursive: true });
}

function listWorkoutFiles() {
  if (!fs.existsSync(WORKOUTS)) return [];
  return fs
    .readdirSync(WORKOUTS)
    .filter((f) => f.endsWith('.json') && !f.startsWith('_') && f !== 'schema.json')
    .map((f) => path.join(WORKOUTS, f))
    .sort();
}

function loadWorkouts() {
  return listWorkoutFiles().map((f) => {
    const w = readJson(f);
    w._file = f;
    return w;
  });
}

function parseDurationToSec(textOrSec) {
  if (textOrSec == null || textOrSec === '') return null;
  if (typeof textOrSec === 'number' && Number.isFinite(textOrSec)) return textOrSec;
  const s = String(textOrSec).trim().toLowerCase().replace(',', '.');
  // 10:19 or 10.19 display
  let m = s.match(/^(\d{1,2}):(\d{2})(?::(\d{2}))?$/);
  if (m) {
    const hOrMin = Number(m[1]);
    const secOrMin = Number(m[2]);
    if (m[3] != null) return hOrMin * 3600 + secOrMin * 60 + Number(m[3]);
    // mm:ss if first part looks like minutes
    return hOrMin * 60 + secOrMin;
  }
  // 10 мин 30 сек / 10 мин / 6 мин - 106 ccal
  m = s.match(/(?:(\d+)\s*ч(?:ас(?:а|ов)?)?)?\s*(?:(\d+)\s*мин)?\s*(?:(\d+)\s*сек)?/);
  if (m && (m[1] || m[2] || m[3])) {
    return (Number(m[1] || 0) * 3600) + (Number(m[2] || 0) * 60) + Number(m[3] || 0);
  }
  const n = Number(s);
  return Number.isFinite(n) ? n : null;
}

function formatDuration(sec) {
  if (sec == null || !Number.isFinite(sec)) return '';
  const s = Math.round(sec);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const r = s % 60;
  if (h > 0) return `${h}ч ${m} мин`;
  if (r === 0) return `${m} мин`;
  return `${m} мин ${r} сек`;
}

function caloriesPer10Min(calories, durationSec) {
  if (calories == null || durationSec == null || durationSec <= 0) return null;
  const per = (calories / (durationSec / 60)) * 10;
  return Math.round(per * 100) / 100;
}

function enrichCardio(block) {
  if (!block || typeof block !== 'object') return block;
  const out = { ...block };
  if (out.duration_sec == null && out.duration_text) {
    out.duration_sec = parseDurationToSec(out.duration_text);
  }
  if (out.calories_per_10min == null && out.calories != null && out.duration_sec) {
    out.calories_per_10min = caloriesPer10Min(out.calories, out.duration_sec);
  }
  if (!out.duration_text && out.duration_sec != null) {
    out.duration_text = formatDuration(out.duration_sec);
  }
  return out;
}

/** Каталог долей веса тела: data/catalog/bodyweight_load.json */
let _bwLoadCache = null;
function loadBodyweightCatalog() {
  if (_bwLoadCache) return _bwLoadCache;
  const p = path.join(DATA, 'catalog', 'bodyweight_load.json');
  if (!fs.existsSync(p)) {
    _bwLoadCache = { exercises: [] };
    return _bwLoadCache;
  }
  _bwLoadCache = readJson(p);
  return _bwLoadCache;
}

/**
 * Доля BW для упражнения (или null, если не bodyweight-движение).
 * Сопоставление по name/variant (без учёта регистра), первое подходящее правило.
 */
function bodyweightFraction(exerciseName, variant) {
  if (!exerciseName) return null;
  const name = String(exerciseName).toLowerCase().replace(/ё/g, 'е');
  const varStr = variant != null ? String(variant).toLowerCase().replace(/ё/g, 'е') : '';
  const catalog = loadBodyweightCatalog();
  for (const rule of catalog.exercises || []) {
    const excludes = (rule.exclude || []).map((s) => String(s).toLowerCase().replace(/ё/g, 'е'));
    if (excludes.some((ex) => name.includes(ex) || varStr.includes(ex))) continue;
    const matches = (rule.match || []).map((s) => String(s).toLowerCase().replace(/ё/g, 'е'));
    if (!matches.some((m) => name.includes(m))) continue;
    if (rule.variant_match && rule.variant_match.length) {
      const vm = rule.variant_match.map((s) => String(s).toLowerCase().replace(/ё/g, 'е'));
      if (!vm.some((m) => varStr.includes(m) || name.includes(m))) continue;
    }
    const f = Number(rule.fraction);
    return Number.isFinite(f) ? f : null;
  }
  return null;
}

/** Вес тела: из тренировки → meta.body_weight_default_kg */
function resolveBodyWeightKg(workout) {
  if (workout && workout.body_weight_kg != null && Number.isFinite(Number(workout.body_weight_kg))) {
    return Number(workout.body_weight_kg);
  }
  try {
    const meta = loadMeta();
    if (meta.body_weight_default_kg != null && Number.isFinite(Number(meta.body_weight_default_kg))) {
      return Number(meta.body_weight_default_kg);
    }
  } catch (_) {
    /* meta may be missing in tests */
  }
  return null;
}

/**
 * Эффективная нагрузка подхода (кг):
 * - обычный вес: weight_kg
 * - bodyweight: fraction × BW + external weight_kg (если есть)
 */
function effectiveLoadKg(st, opts = {}) {
  if (!st || typeof st !== 'object') return null;
  const external = Number(st.weight_kg);
  const hasExternal = Number.isFinite(external);
  const frac =
    opts.bodyweightFraction != null
      ? Number(opts.bodyweightFraction)
      : st.bodyweight_fraction != null
        ? Number(st.bodyweight_fraction)
        : null;
  const bw = opts.bodyWeight != null ? Number(opts.bodyWeight) : null;

  if (frac != null && Number.isFinite(frac) && bw != null && Number.isFinite(bw)) {
    return frac * bw + (hasExternal ? external : 0);
  }
  if (hasExternal) return external;
  return null;
}

/**
 * Тоннаж одного подхода.
 *
 * Правила (вес — на одну гантель / одну сторону, если не оговорено иначе):
 * - single / bar / machine (по умолчанию): weight × reps
 * - alternating (по очереди): weight × reps_per_arm × 2
 *   если reps_per_arm нет, а reps = сумма на обе руки: weight × reps
 *   пример: 35×10 (по 5 каждой) = 35×5 + 35×5 = 350
 * - simultaneous (одновременно двумя): weight × 2 × reps
 *   пример: 22.5×10 обеими = 22.5×2×10 = 450
 * - bodyweight: (fraction × BW [+ external]) × reps
 *   пример: отжимания 30 при BW 100 → 0.64×100×30 = 1920
 *
 * Поля подхода: load_mode, reps_per_arm, hands (1|2), weight_kg, reps
 * opts: { bodyWeight, bodyweightFraction }
 */
function setTonnageOne(st, opts = {}) {
  if (!st || typeof st !== 'object') return 0;
  const w = effectiveLoadKg(st, opts);
  if (w == null || !Number.isFinite(w)) return 0;

  const mode = String(st.load_mode || st.execution || 'single').toLowerCase();
  const hands = st.hands != null ? Number(st.hands) : null;

  // bodyweight и тренажёры/штанга — без удвоения «две гантели»
  if (mode === 'simultaneous' || mode === 'both' || mode === 'bilateral' || hands === 2) {
    const r = Number(st.reps);
    if (!Number.isFinite(r)) return 0;
    return w * 2 * r;
  }

  if (mode === 'alternating' || mode === 'alternate' || mode === 'по очереди') {
    const perArm = Number(st.reps_per_arm);
    if (Number.isFinite(perArm)) return w * perArm * 2;
    const r = Number(st.reps);
    if (!Number.isFinite(r)) return 0;
    // reps = сумма на обе руки (5+5=10)
    return w * r;
  }

  const r = Number(st.reps);
  if (!Number.isFinite(r)) return 0;
  return w * r;
}

function setTonnage(sets, opts = {}) {
  if (!Array.isArray(sets)) return 0;
  let total = 0;
  for (const st of sets) total += setTonnageOne(st, opts);
  return total;
}

/** Простое упражнение (активация/заминка): name + reps [+ weight_kg] */
function simpleExerciseTonnage(ex, bodyWeight) {
  if (!ex || typeof ex !== 'object') return 0;
  const reps = Number(ex.reps);
  if (!Number.isFinite(reps) || reps <= 0) return 0;
  const frac = bodyweightFraction(ex.name, ex.variant);
  const st = { weight_kg: ex.weight_kg, reps };
  return setTonnageOne(st, { bodyWeight, bodyweightFraction: frac });
}

function workoutTonnage(workout) {
  const bw = resolveBodyWeightKg(workout);
  let total = 0;
  const blocks = workout.sections?.osnovnaya || [];
  for (const block of blocks) {
    for (const ex of block.exercises || []) {
      const frac = bodyweightFraction(ex.name, ex.variant);
      total += setTonnage(ex.sets, { bodyWeight: bw, bodyweightFraction: frac });
    }
  }
  // Заминка: отжимания и др. BW-движения с повторами
  for (const ex of workout.sections?.zaminka || []) {
    total += simpleExerciseTonnage(ex, bw);
  }
  return Math.round(total * 10) / 10;
}

function monthKey(dateStr) {
  return String(dateStr).slice(0, 7);
}

function appendJsonl(filePath, obj) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.appendFileSync(filePath, JSON.stringify(obj) + '\n', 'utf8');
}

function readJsonl(filePath) {
  if (!fs.existsSync(filePath)) return [];
  return fs
    .readFileSync(filePath, 'utf8')
    .split(/\r?\n/)
    .filter(Boolean)
    .map((line) => JSON.parse(line));
}

function loadMeta() {
  return readJson(META_PATH);
}

function saveMeta(meta) {
  writeJson(META_PATH, meta);
}

function todayIso() {
  const d = new Date();
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function workoutFileName(workout) {
  return `${workout.date}_${String(workout.number).padStart(3, '0')}.json`;
}

module.exports = {
  ROOT,
  DATA,
  WORKOUTS,
  CARDIO_LOG,
  META_PATH,
  EXPORTS,
  PHOTOS,
  PHOTOS_LEGACY,
  readJson,
  writeJson,
  ensureDir,
  listWorkoutFiles,
  loadWorkouts,
  parseDurationToSec,
  formatDuration,
  caloriesPer10Min,
  enrichCardio,
  loadBodyweightCatalog,
  bodyweightFraction,
  resolveBodyWeightKg,
  effectiveLoadKg,
  setTonnageOne,
  setTonnage,
  simpleExerciseTonnage,
  workoutTonnage,
  monthKey,
  appendJsonl,
  readJsonl,
  loadMeta,
  saveMeta,
  todayIso,
  workoutFileName,
};
