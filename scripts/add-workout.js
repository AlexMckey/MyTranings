/**
 * Добавление тренировки из JSON-файла или stdin.
 * Usage:
 *   node scripts/add-workout.js path/to/workout.json
 *   node scripts/add-workout.js --stdin < workout.json
 *
 * Нормализует кардио (ккал/10 мин), считает тоннаж, пишет cardio log, обновляет meta.
 */
const fs = require('fs');
const path = require('path');
const {
  WORKOUTS,
  CARDIO_LOG,
  writeJson,
  enrichCardio,
  workoutTonnage,
  loadMeta,
  saveMeta,
  workoutFileName,
  appendJsonl,
  ensureDir,
} = require('./lib');

function readInput() {
  const args = process.argv.slice(2);
  if (args.includes('--stdin') || args[0] === '-') {
    return JSON.parse(fs.readFileSync(0, 'utf8'));
  }
  if (!args[0]) {
    console.error('Usage: node scripts/add-workout.js <workout.json>');
    process.exit(1);
  }
  return JSON.parse(fs.readFileSync(path.resolve(args[0]), 'utf8'));
}

function logCardio(workout, phase, block) {
  if (!block || !block.type) return;
  const e = enrichCardio(block);
  appendJsonl(CARDIO_LOG, {
    date: workout.date,
    phase,
    type: e.type,
    duration_sec: e.duration_sec ?? null,
    calories: e.calories ?? null,
    level: e.level ?? null,
    rpm: e.rpm ?? null,
    calories_per_10min: e.calories_per_10min ?? null,
    photos: workout.photos?.warmup_cardio || [],
    workout_id: workout.id,
    source: 'workout',
  });
}

function main() {
  const meta = loadMeta();
  let w = readInput();
  const now = new Date().toISOString();

  if (!w.number) w.number = meta.next_workout_number;
  if (!w.date) {
    console.error('Поле date обязательно (YYYY-MM-DD)');
    process.exit(1);
  }
  if (!w.id) w.id = `${w.date}-${String(w.number).padStart(3, '0')}`;
  if (!w.title) w.title = 'Тренировка - Общая';
  if (!w.type) w.type = 'strength';
  if (!w.sections) w.sections = {};

  if (w.sections.razminka) w.sections.razminka = enrichCardio(w.sections.razminka);
  if (w.sections.zaminka_cardio) w.sections.zaminka_cardio = enrichCardio(w.sections.zaminka_cardio);

  if (!w.summary) w.summary = {};
  if (w.summary.total_tonnage_kg == null) {
    w.summary.total_tonnage_kg = workoutTonnage(w);
  }
  if (!w.created_at) w.created_at = now;
  w.updated_at = now;

  ensureDir(WORKOUTS);
  const outPath = path.join(WORKOUTS, workoutFileName(w));
  if (fs.existsSync(outPath) && !process.argv.includes('--force')) {
    console.error(`Файл уже есть: ${outPath} (добавьте --force для перезаписи)`);
    process.exit(1);
  }
  writeJson(outPath, w);

  logCardio(w, 'razminka', w.sections.razminka);
  logCardio(w, 'zaminka_cardio', w.sections.zaminka_cardio);

  if (w.number >= meta.next_workout_number) {
    meta.next_workout_number = w.number + 1;
    saveMeta(meta);
  }

  console.log(`OK: ${outPath}`);
  console.log(`Номер: ${w.number}, тоннаж: ${w.summary.total_tonnage_kg}`);
  if (w.sections.razminka?.calories_per_10min != null) {
    console.log(`Разминка ккал/10мин: ${w.sections.razminka.calories_per_10min}`);
  }

  try {
    const { main: buildDashboard } = require('./dashboard');
    buildDashboard();
  } catch (err) {
    console.warn('Дашборд не обновлён:', err.message);
  }

  try {
    const { publish } = require('./publish-github');
    publish(`Тренировка ${w.date} № ${w.number}`);
  } catch (err) {
    console.warn('GitHub: публикация не удалась:', err.message);
  }
}

main();
