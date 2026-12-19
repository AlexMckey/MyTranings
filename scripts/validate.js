/**
 * Базовая проверка JSON-тренировок.
 */
const { loadWorkouts, enrichCardio, workoutTonnage } = require('./lib');

function validate(w) {
  const errors = [];
  const warnings = [];
  if (!w.id) errors.push('нет id');
  if (!w.number) errors.push('нет number');
  if (!w.date || !/^\d{4}-\d{2}-\d{2}$/.test(w.date)) errors.push('date должна быть YYYY-MM-DD');
  if (!w.sections) errors.push('нет sections');
  else {
    if (w.sections.razminka) {
      const r = enrichCardio(w.sections.razminka);
      if (!r.type) warnings.push('разминка без type');
      if (r.calories != null && r.duration_sec == null) warnings.push('есть ккал разминки, но нет duration_sec');
    }
    for (const block of w.sections.osnovnaya || []) {
      if (!block.set_type) warnings.push('блок без set_type (по умолчанию лучше superset/single)');
      if (!block.exercises?.length) errors.push('пустой блок osnovnaya');
      for (const ex of block.exercises || []) {
        if (!ex.name) errors.push('упражнение без name');
        if (!ex.muscle_group) warnings.push(`нет muscle_group: ${ex.name}`);
      }
    }
  }
  const ton = workoutTonnage(w);
  if (w.summary?.total_tonnage_kg != null && Math.abs(w.summary.total_tonnage_kg - ton) > 1) {
    warnings.push(`тоннаж в summary (${w.summary.total_tonnage_kg}) != пересчёт (${ton})`);
  }
  return { errors, warnings };
}

function main() {
  const workouts = loadWorkouts();
  let bad = 0;
  console.log(`Проверка ${workouts.length} тренировок…`);
  for (const w of workouts) {
    const { errors, warnings } = validate(w);
    if (errors.length || warnings.length) {
      console.log(`\n${w.id || w._file}:`);
      errors.forEach((e) => console.log(`  ERROR: ${e}`));
      warnings.forEach((e) => console.log(`  WARN:  ${e}`));
      if (errors.length) bad++;
    }
  }
  if (!workouts.length) console.log('Нет файлов data/workouts/*.json (кроме _example и schema).');
  else if (!bad) console.log('\nOK: критичных ошибок нет.');
  process.exit(bad ? 1 : 0);
}

main();
