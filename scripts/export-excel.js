/**
 * Экспорт всех тренировок в Excel (вид, близкий к legacy Тренировки.xlsx).
 * Выход: exports/Тренировки.xlsx, exports/Журнал.xlsx
 */
const ExcelJS = require('exceljs');
const path = require('path');
const {
  EXPORTS,
  ensureDir,
  loadWorkouts,
  formatDuration,
  enrichCardio,
  workoutTonnage,
  loadMeta,
} = require('./lib');

function headerStyle(cell) {
  cell.font = { bold: true };
  cell.fill = {
    type: 'pattern',
    pattern: 'solid',
    fgColor: { argb: 'FFE2EFDA' },
  };
}

function sectionStyle(cell) {
  cell.font = { bold: true, color: { argb: 'FF1F4E79' } };
}

async function writeJournal(workouts) {
  const wb = new ExcelJS.Workbook();
  wb.creator = 'trenirowski-tracker';
  const ws = wb.addWorksheet('Журнал', {
    views: [{ state: 'frozen', ySplit: 1 }],
  });

  ws.columns = [
    { header: '№', key: 'number', width: 6 },
    { header: 'Дата', key: 'date', width: 12 },
    { header: 'Тип', key: 'type', width: 12 },
    { header: 'Вес тела, кг', key: 'bw', width: 12 },
    { header: 'Разминка', key: 'raz', width: 14 },
    { header: 'Время разминки', key: 'raz_t', width: 14 },
    { header: 'Ккал разминки', key: 'raz_c', width: 12 },
    { header: 'Ккал/10 мин', key: 'raz_n', width: 12 },
    { header: 'Блоков осн.', key: 'blocks', width: 10 },
    { header: 'Упражнений', key: 'exs', width: 11 },
    { header: 'Тоннаж, кг', key: 'ton', width: 12 },
    { header: 'Длит., мин', key: 'dur', width: 10 },
    { header: 'Ккал (оценка)', key: 'kcal', width: 12 },
    { header: 'Программа', key: 'prog', width: 18 },
    { header: 'Файл', key: 'file', width: 28 },
  ];
  ws.getRow(1).eachCell(headerStyle);

  for (const w of workouts) {
    const raz = enrichCardio(w.sections?.razminka || {});
    const blocks = w.sections?.osnovnaya || [];
    let exCount = 0;
    for (const b of blocks) exCount += (b.exercises || []).length;
    ws.addRow({
      number: w.number,
      date: w.date,
      type: w.type,
      bw: w.body_weight_kg,
      raz: raz.type || '',
      raz_t: raz.duration_text || formatDuration(raz.duration_sec) || '',
      raz_c: raz.calories ?? '',
      raz_n: raz.calories_per_10min ?? '',
      blocks: blocks.length,
      exs: exCount,
      ton: w.summary?.total_tonnage_kg ?? workoutTonnage(w),
      dur: w.summary?.duration_min ?? '',
      kcal: w.summary?.calories_est ?? '',
      prog: w.program_ref || '',
      file: path.basename(w._file || ''),
    });
  }

  const out = path.join(EXPORTS, 'Журнал.xlsx');
  await wb.xlsx.writeFile(out);
  return out;
}

function addWorkoutSheet(wb, w) {
  const name = `Тр_${w.number}_${w.date}`.slice(0, 31);
  const ws = wb.addWorksheet(name);
  let row = 1;

  const set = (r, c, v, styleFn) => {
    const cell = ws.getCell(r, c);
    cell.value = v;
    if (styleFn) styleFn(cell);
    return cell;
  };

  set(row, 2, w.title || 'Тренировка - Общая', headerStyle);
  set(row, 6, 'Дата');
  set(row, 7, w.date);
  set(row, 8, 'Вес');
  set(row, 9, w.body_weight_kg ?? '');
  set(row, 11, `№ ${w.number}`);
  row++;

  // Разминка (кардио)
  const raz = enrichCardio(w.sections?.razminka || null);
  set(row, 2, 'Разминка (кардио)', sectionStyle);
  if (raz) {
    set(row, 6, raz.type || '');
    set(row, 7, raz.duration_text || formatDuration(raz.duration_sec) || '');
    if (raz.calories != null) set(row, 8, `${raz.calories} ккал`);
    if (raz.calories_per_10min != null) set(row, 9, `${raz.calories_per_10min} ккал/10мин`);
    if (raz.level != null) set(row, 10, `L${raz.level}`);
    if (raz.rpm != null) set(row, 11, `RPM ${raz.rpm}`);
  }
  row += 2;

  // Активация
  set(row, 2, 'Активация', sectionStyle);
  row++;
  const akt = w.sections?.aktivaciya || [];
  akt.forEach((ex, i) => {
    set(row, 3, i + 1);
    set(row, 4, ex.name + (ex.variant ? ` — ${ex.variant}` : ''));
    if (ex.accessory) set(row, 5, ex.accessory);
    if (ex.reps != null) set(row, 7, ex.reps);
    if (ex.weight_kg != null) set(row, 8, ex.weight_kg);
    row++;
  });
  row++;

  // Основная часть
  set(row, 2, 'Основная часть', sectionStyle);
  row++;
  set(row, 2, 'Сеты');
  set(row, 3, '#');
  set(row, 4, 'Упражнение');
  set(row, 5, 'Вариант / снаряд');
  // dynamic set columns
  const maxSets = Math.max(
    1,
    ...((w.sections?.osnovnaya || []).flatMap((b) =>
      (b.exercises || []).map((e) => (e.sets || []).length)
    ) || [1])
  );
  for (let s = 0; s < maxSets; s++) {
    set(row, 7 + s, `П${s + 1}`);
  }
  row++;

  let blockIdx = 0;
  for (const block of w.sections?.osnovnaya || []) {
    blockIdx++;
    const typeLabel =
      {
        single: 'одиночное',
        superset: 'двусет',
        triset: 'трисет',
        tetraset: 'тетрасет',
        circuit: 'круг',
      }[block.set_type] || block.set_type;

    set(row, 2, typeLabel, sectionStyle);
    if (block.notes) set(row, 4, block.notes);
    row++;

    (block.exercises || []).forEach((ex, ei) => {
      set(row, 3, `${blockIdx}.${ei + 1}`);
      set(row, 4, ex.name + (ex.replaced_with ? ` → ${ex.replaced_with}` : ''));
      const variantBits = [ex.variant, ex.accessory, ex.muscle_group].filter(Boolean);
      set(row, 5, variantBits.join(' | '));
      (ex.sets || []).forEach((st, si) => {
        const label = st.weight_kg != null ? st.weight_kg : '—';
        set(row, 7 + si, label);
      });
      row++;
      // reps row
      set(row, 5, 'повторы');
      (ex.sets || []).forEach((st, si) => {
        const role = st.role && st.role !== 'рабочие' ? `${st.role}:` : '';
        set(row, 7 + si, `${role}${st.reps ?? ''}`);
      });
      row++;
    });
  }
  row++;

  // Заминка
  set(row, 2, 'Заминка', sectionStyle);
  row++;
  (w.sections?.zaminka || []).forEach((ex, i) => {
    set(row, 3, i + 1);
    set(row, 4, ex.name);
    if (ex.reps != null) set(row, 7, ex.reps);
    row++;
  });

  const zc = enrichCardio(w.sections?.zaminka_cardio || null);
  if (zc && zc.type) {
    row++;
    set(row, 2, 'Заминка — кардио', sectionStyle);
    set(row, 6, zc.type);
    set(row, 7, zc.duration_text || formatDuration(zc.duration_sec) || '');
    if (zc.calories != null) set(row, 8, `${zc.calories} ккал`);
    if (zc.calories_per_10min != null) set(row, 9, `${zc.calories_per_10min} ккал/10мин`);
    row++;
  }

  row += 2;
  set(row, 2, 'Итого', headerStyle);
  row++;
  set(row, 2, 'Время (мин)');
  set(row, 6, w.summary?.duration_min ?? '');
  row++;
  set(row, 2, 'Калории (оценка)');
  set(row, 6, w.summary?.calories_est ?? '');
  row++;
  set(row, 2, 'Суммарный вес (тоннаж)');
  set(row, 6, w.summary?.total_tonnage_kg ?? workoutTonnage(w));
  row++;
  if (w.summary?.notes) {
    set(row, 2, 'Заметки');
    set(row, 4, w.summary.notes);
    row++;
  }
  if (w.source_prompt) {
    row++;
    set(row, 2, 'Исходный текст');
    set(row, 4, w.source_prompt);
  }

  ws.getColumn(2).width = 28;
  ws.getColumn(4).width = 36;
  ws.getColumn(5).width = 28;
  for (let c = 6; c <= 6 + maxSets; c++) ws.getColumn(c).width = 10;
}

async function writeWorkoutsBook(workouts) {
  const wb = new ExcelJS.Workbook();
  wb.creator = 'trenirowski-tracker';

  // Оглавление
  const toc = wb.addWorksheet('Оглавление', { views: [{ state: 'frozen', ySplit: 1 }] });
  toc.columns = [
    { header: '№', key: 'n', width: 6 },
    { header: 'Дата', key: 'd', width: 12 },
    { header: 'Тип', key: 't', width: 12 },
    { header: 'Лист', key: 's', width: 24 },
    { header: 'Тоннаж', key: 'ton', width: 12 },
  ];
  toc.getRow(1).eachCell(headerStyle);

  const meta = loadMeta();
  toc.addRow({});
  toc.addRow({ n: '', d: 'Легаси', t: meta.legacy?.source_file, s: meta.legacy?.note });

  for (const w of workouts) {
    const sheetName = `Тр_${w.number}_${w.date}`.slice(0, 31);
    toc.addRow({
      n: w.number,
      d: w.date,
      t: w.type,
      s: sheetName,
      ton: w.summary?.total_tonnage_kg ?? workoutTonnage(w),
    });
    addWorkoutSheet(wb, w);
  }

  // Справка по терминам
  const ref = wb.addWorksheet('Справка');
  const lines = [
    ['Разминка', 'Кардио до тренировки: Эллипсоид / Беговая / Велик / Скакалка'],
    ['Активация', 'Резинки, TRX, гиперэкстензия и т.п. (на старых листах — блок «Разминка»)'],
    ['Основная часть', 'Силовые блоки: single / двусет / трисет / тетрасет / круг'],
    ['Заминка', 'Лёгкие упражнения + опционально кардио'],
    ['Ккал/10 мин', 'calories / (duration_min) * 10 — сравнение интенсивности кардио'],
    ['Тоннаж', 'Σ (вес × повторы) по подходам основной части'],
    ['История', 'Old/Тренировки.xlsx — программы 1…165 (многие листы скрыты)'],
  ];
  ref.getColumn(1).width = 16;
  ref.getColumn(2).width = 80;
  lines.forEach((pair, i) => {
    ref.getCell(i + 1, 1).value = pair[0];
    ref.getCell(i + 1, 1).font = { bold: true };
    ref.getCell(i + 1, 2).value = pair[1];
  });

  const out = path.join(EXPORTS, 'Тренировки.xlsx');
  await wb.xlsx.writeFile(out);
  return out;
}

async function main() {
  ensureDir(EXPORTS);
  const workouts = loadWorkouts().sort((a, b) => {
    if (a.date !== b.date) return a.date < b.date ? -1 : 1;
    return a.number - b.number;
  });

  const journal = await writeJournal(workouts);
  const book = await writeWorkoutsBook(workouts);
  console.log(`Тренировок: ${workouts.length}`);
  console.log(`→ ${journal}`);
  console.log(`→ ${book}`);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
