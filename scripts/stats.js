/**
 * Сводная статистика по тренировкам.
 * Выход: exports/Статистика.xlsx + console summary
 */
const ExcelJS = require('exceljs');
const path = require('path');
const {
  EXPORTS,
  ensureDir,
  loadWorkouts,
  workoutTonnage,
  setTonnageOne,
  bodyweightFraction,
  resolveBodyWeightKg,
  monthKey,
  enrichCardio,
  readJson,
  DATA,
} = require('./lib');

function collect(workouts) {
  const byMonth = {};
  const byMuscle = {};
  const byExercise = {};
  const tonnageTrend = [];
  const typeCount = {};

  for (const w of workouts) {
    const mk = monthKey(w.date);
    if (!byMonth[mk]) {
      byMonth[mk] = {
        month: mk,
        sessions: 0,
        tonnage: 0,
        duration_min: 0,
        calories_est: 0,
        cardio_kcal: 0,
        cardio_norm: [],
      };
    }
    const m = byMonth[mk];
    m.sessions += 1;
    const ton = w.summary?.total_tonnage_kg ?? workoutTonnage(w);
    m.tonnage += ton || 0;
    m.duration_min += w.summary?.duration_min || 0;
    m.calories_est += w.summary?.calories_est || 0;

    const raz = enrichCardio(w.sections?.razminka || null);
    if (raz?.calories) m.cardio_kcal += raz.calories;
    if (raz?.calories_per_10min != null) m.cardio_norm.push(raz.calories_per_10min);

    typeCount[w.type || 'unknown'] = (typeCount[w.type || 'unknown'] || 0) + 1;
    tonnageTrend.push({ date: w.date, number: w.number, tonnage: ton });

    for (const block of w.sections?.osnovnaya || []) {
      for (const ex of block.exercises || []) {
        const mg = ex.muscle_group || 'Не указано';
        if (!byMuscle[mg]) byMuscle[mg] = { group: mg, sets: 0, tonnage: 0, sessions: new Set() };
        byMuscle[mg].sessions.add(w.id);
        const key = `${ex.name}${ex.variant ? ' — ' + ex.variant : ''}`;
        if (!byExercise[key]) {
          byExercise[key] = {
            name: ex.name,
            variant: ex.variant || '',
            muscle_group: mg,
            sessions: 0,
            sets: 0,
            best_weight: null,
            best_reps_at_best: null,
            last_date: null,
            tonnage: 0,
            history: [],
          };
        }
        const e = byExercise[key];
        e.sessions += 1;
        e.last_date = w.date;
        let sessionBest = null;
        const frac = bodyweightFraction(ex.name, ex.variant);
        const bw = resolveBodyWeightKg(w);
        for (const st of ex.sets || []) {
          e.sets += 1;
          byMuscle[mg].sets += 1;
          const ww = Number(st.weight_kg);
          const rr = Number(st.reps);
          const t = setTonnageOne(st, { bodyWeight: bw, bodyweightFraction: frac });
          if (t > 0) {
            e.tonnage += t;
            byMuscle[mg].tonnage += t;
          }
          if (Number.isFinite(ww) && Number.isFinite(rr)) {
            if (sessionBest == null || ww > sessionBest.w || (ww === sessionBest.w && rr > sessionBest.r)) {
              sessionBest = { w: ww, r: rr };
            }
            if (e.best_weight == null || ww > e.best_weight || (ww === e.best_weight && rr > (e.best_reps_at_best || 0))) {
              e.best_weight = ww;
              e.best_reps_at_best = rr;
            }
          }
        }
        if (sessionBest) {
          e.history.push({ date: w.date, weight: sessionBest.w, reps: sessionBest.r });
        }
      }
    }
  }

  // averages
  for (const mk of Object.keys(byMonth)) {
    const m = byMonth[mk];
    m.avg_tonnage = m.sessions ? Math.round((m.tonnage / m.sessions) * 10) / 10 : 0;
    m.avg_cardio_per_10 =
      m.cardio_norm.length > 0
        ? Math.round((m.cardio_norm.reduce((a, b) => a + b, 0) / m.cardio_norm.length) * 100) / 100
        : null;
    delete m.cardio_norm;
  }

  for (const mg of Object.keys(byMuscle)) {
    byMuscle[mg].sessions = byMuscle[mg].sessions.size;
    byMuscle[mg].tonnage = Math.round(byMuscle[mg].tonnage * 10) / 10;
  }

  return { byMonth, byMuscle, byExercise, tonnageTrend, typeCount };
}

async function writeStats(workouts, stats) {
  const wb = new ExcelJS.Workbook();

  const overview = wb.addWorksheet('Обзор');
  overview.getColumn(1).width = 28;
  overview.getColumn(2).width = 18;
  const totalTon = workouts.reduce((s, w) => {
    const ton = w.summary?.total_tonnage_kg ?? workoutTonnage(w);
    return s + (ton || 0);
  }, 0);
  const rows = [
    ['Тренировок (новых)', workouts.length],
    ['Период с', workouts[0]?.date || '—'],
    ['Период по', workouts[workouts.length - 1]?.date || '—'],
    ['Суммарный тоннаж, кг', Math.round(totalTon * 10) / 10],
    ['Средний тоннаж / тренировку', workouts.length ? Math.round((totalTon / workouts.length) * 10) / 10 : 0],
  ];
  rows.forEach((r, i) => {
    overview.getCell(i + 1, 1).value = r[0];
    overview.getCell(i + 1, 2).value = r[1];
  });
  let r = rows.length + 2;
  overview.getCell(r, 1).value = 'По типам';
  overview.getCell(r, 1).font = { bold: true };
  r++;
  for (const [t, c] of Object.entries(stats.typeCount)) {
    overview.getCell(r, 1).value = t;
    overview.getCell(r, 2).value = c;
    r++;
  }

  const monthSheet = wb.addWorksheet('По месяцам');
  monthSheet.columns = [
    { header: 'Месяц', key: 'month', width: 10 },
    { header: 'Тренировок', key: 'sessions', width: 12 },
    { header: 'Тоннаж Σ', key: 'tonnage', width: 12 },
    { header: 'Тоннаж ср.', key: 'avg_tonnage', width: 12 },
    { header: 'Время Σ мин', key: 'duration_min', width: 12 },
    { header: 'Ккал разминок Σ', key: 'cardio_kcal', width: 14 },
    { header: 'Ккал/10мин ср.', key: 'avg_cardio_per_10', width: 14 },
    { header: 'Ккал оценки Σ', key: 'calories_est', width: 14 },
  ];
  monthSheet.getRow(1).font = { bold: true };
  Object.values(stats.byMonth)
    .sort((a, b) => (a.month < b.month ? -1 : 1))
    .forEach((m) => monthSheet.addRow(m));

  const muscleSheet = wb.addWorksheet('По группам мышц');
  muscleSheet.columns = [
    { header: 'Группа', key: 'group', width: 18 },
    { header: 'Сессий', key: 'sessions', width: 10 },
    { header: 'Подходов', key: 'sets', width: 10 },
    { header: 'Тоннаж', key: 'tonnage', width: 12 },
  ];
  muscleSheet.getRow(1).font = { bold: true };
  Object.values(stats.byMuscle)
    .sort((a, b) => b.tonnage - a.tonnage)
    .forEach((m) => muscleSheet.addRow(m));

  const exSheet = wb.addWorksheet('По упражнениям');
  exSheet.columns = [
    { header: 'Упражнение', key: 'name', width: 32 },
    { header: 'Вариант', key: 'variant', width: 24 },
    { header: 'Группа', key: 'muscle_group', width: 16 },
    { header: 'Сессий', key: 'sessions', width: 10 },
    { header: 'Подходов', key: 'sets', width: 10 },
    { header: 'Лучший вес', key: 'best_weight', width: 12 },
    { header: 'Повторы при лучшем', key: 'best_reps_at_best', width: 16 },
    { header: 'Тоннаж Σ', key: 'tonnage', width: 12 },
    { header: 'Последняя дата', key: 'last_date', width: 12 },
  ];
  exSheet.getRow(1).font = { bold: true };
  Object.values(stats.byExercise)
    .sort((a, b) => b.tonnage - a.tonnage)
    .forEach((e) => {
      const { history, ...rest } = e;
      rest.tonnage = Math.round(rest.tonnage * 10) / 10;
      exSheet.addRow(rest);
    });

  const trend = wb.addWorksheet('Тренд тоннажа');
  trend.columns = [
    { header: 'Дата', key: 'date', width: 12 },
    { header: '№', key: 'number', width: 6 },
    { header: 'Тоннаж', key: 'tonnage', width: 12 },
  ];
  trend.getRow(1).font = { bold: true };
  stats.tonnageTrend.forEach((t) => trend.addRow(t));

  // Каталог мышц (справка)
  try {
    const catalog = readJson(path.join(DATA, 'catalog', 'exercises.json'));
    const cat = wb.addWorksheet('Каталог упражнений');
    cat.getColumn(1).width = 18;
    cat.getColumn(2).width = 40;
    cat.getColumn(3).width = 50;
    let rr = 1;
    cat.getCell(rr, 1).value = 'Группа';
    cat.getCell(rr, 2).value = 'Упражнение';
    cat.getCell(rr, 3).value = 'Варианты';
    cat.getRow(rr).font = { bold: true };
    rr++;
    for (const [group, list] of Object.entries(catalog.muscle_groups || {})) {
      for (const item of list) {
        cat.getCell(rr, 1).value = group;
        cat.getCell(rr, 2).value = item.name;
        cat.getCell(rr, 3).value = (item.variants || []).join('; ');
        rr++;
      }
    }
  } catch (_) {
    /* optional */
  }

  const out = path.join(EXPORTS, 'Статистика.xlsx');
  await wb.xlsx.writeFile(out);
  return out;
}

async function main() {
  ensureDir(EXPORTS);
  const workouts = loadWorkouts().sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : a.number - b.number));
  const stats = collect(workouts);
  const out = await writeStats(workouts, stats);

  console.log('=== Сводка ===');
  console.log(`Тренировок: ${workouts.length}`);
  if (workouts.length === 0) {
    console.log('Пока нет записей в data/workouts/ (файлы _example_* и schema не считаются).');
  } else {
    console.log('По месяцам:');
    for (const m of Object.values(stats.byMonth).sort((a, b) => (a.month < b.month ? -1 : 1))) {
      console.log(
        `  ${m.month}: ${m.sessions} тр., тоннаж ${m.tonnage} (ср. ${m.avg_tonnage}), ккал/10мин разминки ср. ${m.avg_cardio_per_10 ?? '—'}`
      );
    }
  }
  console.log(`→ ${out}`);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
