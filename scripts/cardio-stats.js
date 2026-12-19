/**
 * Статистика кардио-разминок (в т.ч. эллипсоид) с нормализацией к 10 минутам.
 * Источники: data/cardio/log.jsonl + кардио-блоки из data/workouts/*.json
 * Выход: exports/Разминка_кардио.xlsx
 */
const ExcelJS = require('exceljs');
const path = require('path');
const {
  EXPORTS,
  CARDIO_LOG,
  ensureDir,
  loadWorkouts,
  readJsonl,
  enrichCardio,
  monthKey,
  formatDuration,
} = require('./lib');

function collectEntries() {
  const map = new Map(); // key: date|phase|type|duration|calories

  function add(entry) {
    const e = { ...entry };
    if (e.duration_sec && e.calories != null && e.calories_per_10min == null) {
      e.calories_per_10min =
        Math.round((e.calories / (e.duration_sec / 60)) * 10 * 100) / 100;
    }
    const key = [e.date, e.phase, e.type, e.duration_sec, e.calories].join('|');
    if (!map.has(key)) map.set(key, e);
  }

  for (const line of readJsonl(CARDIO_LOG)) add(line);

  for (const w of loadWorkouts()) {
    for (const phase of ['razminka', 'zaminka_cardio']) {
      const block = enrichCardio(w.sections?.[phase]);
      if (!block?.type) continue;
      add({
        date: w.date,
        phase,
        type: block.type,
        duration_sec: block.duration_sec ?? null,
        calories: block.calories ?? null,
        level: block.level ?? null,
        rpm: block.rpm ?? null,
        calories_per_10min: block.calories_per_10min ?? null,
        photos: w.photos?.warmup_cardio || [],
        workout_id: w.id,
        source: 'workout',
      });
    }
  }

  return [...map.values()].sort((a, b) => {
    if (a.date !== b.date) return a.date < b.date ? -1 : 1;
    return String(a.phase).localeCompare(String(b.phase));
  });
}

async function main() {
  ensureDir(EXPORTS);
  const entries = collectEntries();

  const byMonth = {};
  const byType = {};
  const elli = [];

  for (const e of entries) {
    const mk = monthKey(e.date || 'unknown');
    if (!byMonth[mk]) {
      byMonth[mk] = { month: mk, n: 0, kcal: 0, norms: [], min: 0 };
    }
    byMonth[mk].n += 1;
    byMonth[mk].kcal += e.calories || 0;
    byMonth[mk].min += (e.duration_sec || 0) / 60;
    if (e.calories_per_10min != null) byMonth[mk].norms.push(e.calories_per_10min);

    byType[e.type || '?'] = (byType[e.type || '?'] || 0) + 1;
    if (String(e.type).toLowerCase().includes('эллипс')) elli.push(e);
  }

  for (const mk of Object.keys(byMonth)) {
    const m = byMonth[mk];
    m.avg_norm =
      m.norms.length > 0
        ? Math.round((m.norms.reduce((a, b) => a + b, 0) / m.norms.length) * 100) / 100
        : null;
    m.kcal = Math.round(m.kcal * 10) / 10;
    m.min = Math.round(m.min * 10) / 10;
    delete m.norms;
  }

  const wb = new ExcelJS.Workbook();
  const log = wb.addWorksheet('Журнал');
  log.columns = [
    { header: 'Дата', key: 'date', width: 12 },
    { header: 'Фаза', key: 'phase', width: 14 },
    { header: 'Тип', key: 'type', width: 14 },
    { header: 'Сек', key: 'duration_sec', width: 8 },
    { header: 'Время', key: 'duration_text', width: 14 },
    { header: 'Ккал', key: 'calories', width: 10 },
    { header: 'Ккал/10 мин', key: 'calories_per_10min', width: 12 },
    { header: 'Уровень', key: 'level', width: 10 },
    { header: 'RPM', key: 'rpm', width: 8 },
    { header: 'Workout', key: 'workout_id', width: 16 },
    { header: 'Источник', key: 'source', width: 12 },
    { header: 'Фото', key: 'photos', width: 40 },
  ];
  log.getRow(1).font = { bold: true };
  for (const e of entries) {
    log.addRow({
      ...e,
      duration_text: formatDuration(e.duration_sec),
      photos: Array.isArray(e.photos) ? e.photos.join('; ') : '',
    });
  }

  const months = wb.addWorksheet('По месяцам');
  months.columns = [
    { header: 'Месяц', key: 'month', width: 10 },
    { header: 'Записей', key: 'n', width: 10 },
    { header: 'Минут Σ', key: 'min', width: 10 },
    { header: 'Ккал Σ', key: 'kcal', width: 10 },
    { header: 'Ккал/10мин ср.', key: 'avg_norm', width: 14 },
  ];
  months.getRow(1).font = { bold: true };
  Object.values(byMonth)
    .sort((a, b) => (a.month < b.month ? -1 : 1))
    .forEach((m) => months.addRow(m));

  const elSheet = wb.addWorksheet('Эллипсоид');
  elSheet.columns = [
    { header: 'Дата', key: 'date', width: 12 },
    { header: 'Фаза', key: 'phase', width: 14 },
    { header: 'Время', key: 'duration_text', width: 14 },
    { header: 'Ккал', key: 'calories', width: 10 },
    { header: 'Ккал/10 мин', key: 'calories_per_10min', width: 12 },
    { header: 'L', key: 'level', width: 8 },
    { header: 'RPM', key: 'rpm', width: 8 },
  ];
  elSheet.getRow(1).font = { bold: true };
  for (const e of elli) {
    elSheet.addRow({
      ...e,
      duration_text: formatDuration(e.duration_sec),
    });
  }

  // Trend helper: last N elli norms
  const help = wb.addWorksheet('Пояснение');
  help.getColumn(1).width = 100;
  const lines = [
    'Нормализация: ккал_на_10_мин = калории / (секунды/60) * 10',
    'Позволяет сравнивать короткие и длинные разминки (например 8 мин и 12 мин).',
    'Фото: ФотоРезультаты/YYYY_MM_DD_10m24s.jpg и …_165.4.jpg (эллипсоид), …_2h02m21s_919.jpg (часы)',
    'Фазы: razminka = до основной части, zaminka_cardio = после.',
    `Всего записей: ${entries.length}, из них эллипсоид: ${elli.length}`,
  ];
  if (elli.length) {
    const norms = elli.map((e) => e.calories_per_10min).filter((x) => x != null);
    if (norms.length) {
      const avg = norms.reduce((a, b) => a + b, 0) / norms.length;
      const best = Math.max(...norms);
      const worst = Math.min(...norms);
      lines.push(`Эллипсоид: среднее ${avg.toFixed(1)} ккал/10мин, макс ${best}, мин ${worst}`);
    }
  }
  lines.forEach((t, i) => {
    help.getCell(i + 1, 1).value = t;
  });

  const out = path.join(EXPORTS, 'Разминка_кардио.xlsx');
  await wb.xlsx.writeFile(out);

  console.log('=== Кардио / разминка ===');
  console.log(`Записей: ${entries.length}`);
  for (const m of Object.values(byMonth).sort((a, b) => (a.month < b.month ? -1 : 1))) {
    console.log(
      `  ${m.month}: n=${m.n}, мин=${m.min}, ккал=${m.kcal}, ср.ккал/10мин=${m.avg_norm ?? '—'}`
    );
  }
  console.log(`→ ${out}`);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
