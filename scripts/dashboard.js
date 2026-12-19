/**
 * Одностраничный HTML-дашборд по JSON-тренировкам.
 * Выход: exports/dashboard.html
 *
 * Usage: node scripts/dashboard.js
 * Вызывается также из add-workout.js после записи тренировки.
 */
const fs = require('fs');
const path = require('path');
const {
  EXPORTS,
  ensureDir,
  loadWorkouts,
  workoutTonnage,
  setTonnageOne,
  bodyweightFraction,
  resolveBodyWeightKg,
  enrichCardio,
  monthKey,
  readJsonl,
  CARDIO_LOG,
  loadMeta,
} = require('./lib');

function round1(n) {
  return Math.round(n * 10) / 10;
}

function round2(n) {
  return Math.round(n * 100) / 100;
}

function buildPayload(workouts) {
  const sorted = [...workouts].sort((a, b) => {
    if (a.date !== b.date) return a.date < b.date ? -1 : 1;
    return (a.number || 0) - (b.number || 0);
  });

  const sessions = [];
  const byMonth = {};
  const byMuscle = {};
  const byExercise = {};

  let totalTonnage = 0;
  let totalDuration = 0;
  let totalCaloriesEst = 0;
  let totalCardioKcal = 0;
  let sessionsWithCal = 0;
  let sessionsWithDur = 0;

  for (const w of sorted) {
    const ton = w.summary?.total_tonnage_kg ?? workoutTonnage(w) ?? 0;
    const dur = w.summary?.duration_min ?? w.time?.duration_min ?? null;
    const cal = w.summary?.calories_est ?? null;
    const raz = enrichCardio(w.sections?.razminka || null);
    const cardioNorm = raz?.calories_per_10min ?? null;
    const cardioKcal = raz?.calories ?? null;

    totalTonnage += ton || 0;
    if (dur != null) {
      totalDuration += dur;
      sessionsWithDur += 1;
    }
    if (cal != null) {
      totalCaloriesEst += cal;
      sessionsWithCal += 1;
    }
    if (cardioKcal != null) totalCardioKcal += cardioKcal;

    const mk = monthKey(w.date);
    if (!byMonth[mk]) {
      byMonth[mk] = {
        month: mk,
        sessions: 0,
        tonnage: 0,
        duration_min: 0,
        calories_est: 0,
        cardio_kcal: 0,
        cardio_norm_sum: 0,
        cardio_norm_n: 0,
      };
    }
    const m = byMonth[mk];
    m.sessions += 1;
    m.tonnage += ton || 0;
    m.duration_min += dur || 0;
    m.calories_est += cal || 0;
    if (cardioKcal != null) m.cardio_kcal += cardioKcal;
    if (cardioNorm != null) {
      m.cardio_norm_sum += cardioNorm;
      m.cardio_norm_n += 1;
    }

    // blocks / sets count
    let sets = 0;
    let exercises = 0;
    const musclesInSession = new Set();
    const blockTypes = {};

    for (const block of w.sections?.osnovnaya || []) {
      const st = block.set_type || 'single';
      blockTypes[st] = (blockTypes[st] || 0) + 1;
      for (const ex of block.exercises || []) {
        exercises += 1;
        const mg = ex.muscle_group || 'Не указано';
        musclesInSession.add(mg);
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
            tonnage: 0,
            history: [],
          };
        }
        const e = byExercise[key];
        e.sessions += 1;
        let sessionBest = null;
        const frac = bodyweightFraction(ex.name, ex.variant);
        const bw = resolveBodyWeightKg(w);
        for (const stSet of ex.sets || []) {
          sets += 1;
          e.sets += 1;
          byMuscle[mg].sets += 1;
          const t = setTonnageOne(stSet, { bodyWeight: bw, bodyweightFraction: frac });
          if (t > 0) {
            e.tonnage += t;
            byMuscle[mg].tonnage += t;
          }
          const ww = Number(stSet.weight_kg);
          const rr = Number(stSet.reps);
          if (Number.isFinite(ww) && Number.isFinite(rr)) {
            if (
              sessionBest == null ||
              ww > sessionBest.w ||
              (ww === sessionBest.w && rr > sessionBest.r)
            ) {
              sessionBest = { w: ww, r: rr };
            }
            if (
              e.best_weight == null ||
              ww > e.best_weight ||
              (ww === e.best_weight && rr > (e.best_reps_at_best || 0))
            ) {
              e.best_weight = ww;
              e.best_reps_at_best = rr;
            }
          }
        }
        if (sessionBest) {
          e.history.push({
            date: w.date,
            number: w.number,
            weight: sessionBest.w,
            reps: sessionBest.r,
          });
        }
      }
    }

    sessions.push({
      id: w.id,
      number: w.number,
      date: w.date,
      title: w.title || 'Тренировка',
      type: w.type || 'strength',
      tonnage: round1(ton || 0),
      duration_min: dur != null ? round1(dur) : null,
      calories_est: cal,
      body_weight_kg: w.body_weight_kg ?? null,
      cardio: raz
        ? {
            type: raz.type || null,
            duration_sec: raz.duration_sec ?? null,
            calories: raz.calories ?? null,
            calories_per_10min: raz.calories_per_10min ?? null,
            level: raz.level ?? null,
            rpm: raz.rpm ?? null,
          }
        : null,
      sets,
      exercises,
      muscles: [...musclesInSession],
      block_types: blockTypes,
      time: w.time || null,
    });
  }

  const months = Object.values(byMonth)
    .sort((a, b) => (a.month < b.month ? -1 : 1))
    .map((m) => ({
      month: m.month,
      sessions: m.sessions,
      tonnage: round1(m.tonnage),
      avg_tonnage: m.sessions ? round1(m.tonnage / m.sessions) : 0,
      duration_min: round1(m.duration_min),
      calories_est: round1(m.calories_est),
      cardio_kcal: round1(m.cardio_kcal),
      avg_cardio_per_10:
        m.cardio_norm_n > 0 ? round2(m.cardio_norm_sum / m.cardio_norm_n) : null,
    }));

  const muscles = Object.values(byMuscle)
    .map((m) => ({
      group: m.group,
      sets: m.sets,
      tonnage: round1(m.tonnage),
      sessions: m.sessions.size,
    }))
    .sort((a, b) => b.tonnage - a.tonnage);

  const exercises = Object.values(byExercise)
    .map((e) => ({
      ...e,
      tonnage: round1(e.tonnage),
    }))
    .sort((a, b) => b.tonnage - a.tonnage);

  // frequency: sessions / weeks in period
  let perWeek = null;
  if (sorted.length >= 2) {
    const t0 = Date.parse(sorted[0].date);
    const t1 = Date.parse(sorted[sorted.length - 1].date);
    const weeks = Math.max((t1 - t0) / (7 * 86400000), 1 / 7);
    perWeek = round2(sorted.length / weeks);
  } else if (sorted.length === 1) {
    perWeek = null;
  }

  const last = sessions[sessions.length - 1] || null;
  const prev = sessions.length >= 2 ? sessions[sessions.length - 2] : null;

  let tonnageDelta = null;
  if (last && prev && prev.tonnage) {
    tonnageDelta = round1(last.tonnage - prev.tonnage);
  }

  // cardio log (all sources)
  let cardioLog = [];
  try {
    cardioLog = readJsonl(CARDIO_LOG).map((r) => ({
      date: r.date,
      type: r.type,
      calories: r.calories,
      calories_per_10min: r.calories_per_10min,
      duration_sec: r.duration_sec,
      level: r.level,
      rpm: r.rpm,
      workout_id: r.workout_id,
    }));
  } catch {
    cardioLog = [];
  }

  const meta = loadMeta();

  return {
    generated_at: new Date().toISOString(),
    meta: {
      next_workout_number: meta.next_workout_number,
      started_at: meta.started_at,
    },
    overview: {
      sessions: sorted.length,
      first_date: sorted[0]?.date || null,
      last_date: sorted[sorted.length - 1]?.date || null,
      total_tonnage: round1(totalTonnage),
      avg_tonnage: sorted.length ? round1(totalTonnage / sorted.length) : 0,
      total_duration_min: round1(totalDuration),
      avg_duration_min: sessionsWithDur ? round1(totalDuration / sessionsWithDur) : null,
      total_calories_est: round1(totalCaloriesEst),
      avg_calories_est: sessionsWithCal ? round1(totalCaloriesEst / sessionsWithCal) : null,
      total_cardio_kcal: round1(totalCardioKcal),
      per_week: perWeek,
      tonnage_delta_last: tonnageDelta,
    },
    sessions,
    months,
    muscles,
    exercises: exercises.slice(0, 40),
    cardio_log: cardioLog,
    last_workout: last,
  };
}

function htmlTemplate(payload) {
  const dataJson = JSON.stringify(payload).replace(/</g, '\\u003c');
  return `<!DOCTYPE html>
<html lang="ru">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Тренировки — дашборд</title>
  <style>
    :root {
      --bg: #0f1419;
      --bg2: #1a222d;
      --bg3: #243040;
      --card: #1a222d;
      --border: #2d3a4a;
      --text: #e7ecf3;
      --muted: #8b9bb0;
      --accent: #3d9cf0;
      --accent2: #5ee4a8;
      --warn: #f0b429;
      --danger: #f07178;
      --purple: #c792ea;
      --radius: 14px;
      --shadow: 0 8px 28px rgba(0,0,0,.35);
      --font: "Segoe UI", system-ui, -apple-system, sans-serif;
    }
    * { box-sizing: border-box; }
    body {
      margin: 0;
      font-family: var(--font);
      background: radial-gradient(1200px 600px at 10% -10%, #1a3050 0%, transparent 50%),
                  radial-gradient(900px 500px at 100% 0%, #1a3a30 0%, transparent 45%),
                  var(--bg);
      color: var(--text);
      min-height: 100vh;
      line-height: 1.45;
    }
    header {
      padding: 28px 24px 12px;
      max-width: 1280px;
      margin: 0 auto;
    }
    header h1 {
      margin: 0 0 6px;
      font-size: 1.65rem;
      font-weight: 700;
      letter-spacing: -0.02em;
    }
    header .sub {
      color: var(--muted);
      font-size: 0.92rem;
    }
    header .sub strong { color: var(--accent2); font-weight: 600; }
    main {
      max-width: 1280px;
      margin: 0 auto;
      padding: 8px 24px 48px;
      display: grid;
      gap: 18px;
    }
    .kpis {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(150px, 1fr));
      gap: 12px;
    }
    .kpi {
      background: linear-gradient(160deg, var(--bg2), var(--bg3));
      border: 1px solid var(--border);
      border-radius: var(--radius);
      padding: 14px 16px;
      box-shadow: var(--shadow);
    }
    .kpi .label {
      font-size: 0.75rem;
      text-transform: uppercase;
      letter-spacing: 0.06em;
      color: var(--muted);
      margin-bottom: 6px;
    }
    .kpi .value {
      font-size: 1.45rem;
      font-weight: 700;
      font-variant-numeric: tabular-nums;
    }
    .kpi .hint {
      font-size: 0.78rem;
      color: var(--muted);
      margin-top: 4px;
    }
    .kpi .delta-up { color: var(--accent2); }
    .kpi .delta-down { color: var(--danger); }
    .grid-2 {
      display: grid;
      grid-template-columns: 1.2fr 1fr;
      gap: 18px;
    }
    .grid-3 {
      display: grid;
      grid-template-columns: repeat(3, 1fr);
      gap: 18px;
    }
    @media (max-width: 960px) {
      .grid-2, .grid-3 { grid-template-columns: 1fr; }
    }
    .card {
      background: var(--card);
      border: 1px solid var(--border);
      border-radius: var(--radius);
      padding: 16px 18px 18px;
      box-shadow: var(--shadow);
      min-width: 0;
    }
    .card h2 {
      margin: 0 0 12px;
      font-size: 1rem;
      font-weight: 600;
      display: flex;
      align-items: center;
      gap: 8px;
    }
    .card h2 .dot {
      width: 8px; height: 8px; border-radius: 50%;
      background: var(--accent);
      display: inline-block;
    }
    .chart-wrap {
      position: relative;
      width: 100%;
      height: 240px;
    }
    .chart-wrap.tall { height: 280px; }
    canvas { width: 100% !important; height: 100% !important; display: block; }
    table {
      width: 100%;
      border-collapse: collapse;
      font-size: 0.88rem;
    }
    th, td {
      text-align: left;
      padding: 8px 10px;
      border-bottom: 1px solid var(--border);
      font-variant-numeric: tabular-nums;
    }
    th {
      color: var(--muted);
      font-weight: 600;
      font-size: 0.75rem;
      text-transform: uppercase;
      letter-spacing: 0.04em;
    }
    tr:hover td { background: rgba(61,156,240,.06); }
    .num { text-align: right; }
    .tag {
      display: inline-block;
      padding: 2px 8px;
      border-radius: 999px;
      background: rgba(61,156,240,.15);
      color: var(--accent);
      font-size: 0.75rem;
      font-weight: 600;
    }
    .last-box {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(120px, 1fr));
      gap: 10px;
    }
    .last-item {
      background: var(--bg3);
      border-radius: 10px;
      padding: 10px 12px;
    }
    .last-item .l { font-size: 0.72rem; color: var(--muted); text-transform: uppercase; letter-spacing: .04em; }
    .last-item .v { font-size: 1.05rem; font-weight: 650; margin-top: 2px; }
    .muscles-list { display: flex; flex-wrap: wrap; gap: 6px; margin-top: 10px; }
    .muscles-list span {
      background: rgba(94,228,168,.12);
      color: var(--accent2);
      padding: 3px 9px;
      border-radius: 999px;
      font-size: 0.78rem;
    }
    .empty {
      color: var(--muted);
      font-size: 0.9rem;
      padding: 24px 0;
      text-align: center;
    }
    footer {
      max-width: 1280px;
      margin: 0 auto;
      padding: 0 24px 32px;
      color: var(--muted);
      font-size: 0.8rem;
    }
    .scroll {
      max-height: 360px;
      overflow: auto;
    }
    .scroll::-webkit-scrollbar { width: 8px; height: 8px; }
    .scroll::-webkit-scrollbar-thumb { background: var(--border); border-radius: 4px; }
  </style>
</head>
<body>
  <header>
    <h1>Тренировки — дашборд</h1>
    <div class="sub">
      Новые записи с №166 · обновлено: <strong id="genAt">—</strong>
      · следующий номер: <strong id="nextNum">—</strong>
    </div>
  </header>
  <main>
    <section class="kpis" id="kpis"></section>

    <section class="card" id="lastCard">
      <h2><span class="dot" style="background:var(--accent2)"></span>Последняя тренировка</h2>
      <div id="lastBody"></div>
    </section>

    <section class="grid-2">
      <div class="card">
        <h2><span class="dot"></span>Тоннаж по сессиям</h2>
        <div class="chart-wrap tall"><canvas id="chartTonnage"></canvas></div>
      </div>
      <div class="card">
        <h2><span class="dot" style="background:var(--warn)"></span>Кардио: ккал / 10 мин</h2>
        <div class="chart-wrap tall"><canvas id="chartCardio"></canvas></div>
      </div>
    </section>

    <section class="grid-3">
      <div class="card">
        <h2><span class="dot" style="background:var(--purple)"></span>Длительность, мин</h2>
        <div class="chart-wrap"><canvas id="chartDuration"></canvas></div>
      </div>
      <div class="card">
        <h2><span class="dot" style="background:var(--danger)"></span>Ккал сессии (часы)</h2>
        <div class="chart-wrap"><canvas id="chartCal"></canvas></div>
      </div>
      <div class="card">
        <h2><span class="dot" style="background:var(--accent2)"></span>Тоннаж по группам мышц</h2>
        <div class="chart-wrap"><canvas id="chartMuscles"></canvas></div>
      </div>
    </section>

    <section class="grid-2">
      <div class="card">
        <h2><span class="dot"></span>Журнал тренировок</h2>
        <div class="scroll">
          <table>
            <thead>
              <tr>
                <th>№</th>
                <th>Дата</th>
                <th class="num">Тоннаж</th>
                <th class="num">Мин</th>
                <th class="num">Ккал</th>
                <th class="num">Разминка</th>
              </tr>
            </thead>
            <tbody id="tblSessions"></tbody>
          </table>
        </div>
      </div>
      <div class="card">
        <h2><span class="dot" style="background:var(--warn)"></span>Топ упражнений по тоннажу</h2>
        <div class="scroll">
          <table>
            <thead>
              <tr>
                <th>Упражнение</th>
                <th>Группа</th>
                <th class="num">Лучший</th>
                <th class="num">Σ кг</th>
                <th class="num">Сес.</th>
              </tr>
            </thead>
            <tbody id="tblEx"></tbody>
          </table>
        </div>
      </div>
    </section>

    <section class="card">
      <h2><span class="dot" style="background:var(--purple)"></span>По месяцам</h2>
      <div class="scroll">
        <table>
          <thead>
            <tr>
              <th>Месяц</th>
              <th class="num">Сессий</th>
              <th class="num">Тоннаж Σ</th>
              <th class="num">Тоннаж ср.</th>
              <th class="num">Время Σ</th>
              <th class="num">Разминка ккал</th>
              <th class="num">ккал/10мин ср.</th>
            </tr>
          </thead>
          <tbody id="tblMonths"></tbody>
        </table>
      </div>
    </section>
  </main>
  <footer>
    Файл генерируется скриптом <code>npm run dashboard</code> / автоматически при
    <code>node scripts/add-workout.js</code>. Данные из <code>data/workouts/</code>.
  </footer>

  <script id="payload" type="application/json">${dataJson}</script>
  <script>
(function () {
  const DATA = JSON.parse(document.getElementById('payload').textContent);

  function fmt(n, digits) {
    if (n == null || n === '' || Number.isNaN(n)) return '—';
    const d = digits != null ? digits : (Math.abs(n) >= 100 ? 0 : 1);
    return Number(n).toLocaleString('ru-RU', {
      maximumFractionDigits: d,
      minimumFractionDigits: 0,
    });
  }

  function fmtDate(iso) {
    if (!iso) return '—';
    const [y, m, d] = iso.split('-');
    return d + '.' + m + '.' + y;
  }

  function fmtWhen(iso) {
    if (!iso) return '—';
    try {
      const dt = new Date(iso);
      return dt.toLocaleString('ru-RU', {
        day: '2-digit', month: '2-digit', year: 'numeric',
        hour: '2-digit', minute: '2-digit'
      });
    } catch { return iso; }
  }

  document.getElementById('genAt').textContent = fmtWhen(DATA.generated_at);
  document.getElementById('nextNum').textContent = DATA.meta?.next_workout_number ?? '—';

  const o = DATA.overview || {};
  const delta = o.tonnage_delta_last;
  let deltaHtml = '';
  if (delta != null) {
    const cls = delta >= 0 ? 'delta-up' : 'delta-down';
    const sign = delta > 0 ? '+' : '';
    deltaHtml = '<div class="hint ' + cls + '">к пред. ' + sign + fmt(delta) + ' кг</div>';
  }

  const kpis = [
    { label: 'Тренировок', value: fmt(o.sessions, 0), hint: (o.first_date && o.last_date) ? (fmtDate(o.first_date) + ' — ' + fmtDate(o.last_date)) : '' },
    { label: 'Тоннаж Σ', value: fmt(o.total_tonnage) + ' кг', hint: 'ср. ' + fmt(o.avg_tonnage) + ' / сессию', extra: deltaHtml },
    { label: 'Время', value: o.avg_duration_min != null ? fmt(o.avg_duration_min) + ' мин' : '—', hint: 'средняя длительность' },
    { label: 'Ккал (часы)', value: o.avg_calories_est != null ? fmt(o.avg_calories_est, 0) : '—', hint: 'среднее по сессиям с данными' },
    { label: 'Разминка Σ', value: fmt(o.total_cardio_kcal) + ' ккал', hint: 'сумма кардио-разминок' },
    { label: 'Частота', value: o.per_week != null ? fmt(o.per_week, 1) + ' / нед' : '—', hint: 'сессий в неделю' },
  ];

  document.getElementById('kpis').innerHTML = kpis.map(function (k) {
    return '<div class="kpi"><div class="label">' + k.label + '</div><div class="value">' + k.value +
      '</div>' + (k.hint ? '<div class="hint">' + k.hint + '</div>' : '') + (k.extra || '') + '</div>';
  }).join('');

  // last workout
  const last = DATA.last_workout;
  const lastBody = document.getElementById('lastBody');
  if (!last) {
    lastBody.innerHTML = '<div class="empty">Пока нет тренировок</div>';
  } else {
    const c = last.cardio || {};
    lastBody.innerHTML =
      '<div class="last-box">' +
      item('№', last.number) +
      item('Дата', fmtDate(last.date)) +
      item('Тоннаж', fmt(last.tonnage) + ' кг') +
      item('Длительность', last.duration_min != null ? fmt(last.duration_min) + ' мин' : '—') +
      item('Ккал (часы)', last.calories_est != null ? fmt(last.calories_est, 0) : '—') +
      item('Разминка', c.calories != null ? (fmt(c.calories) + ' ккал') : '—') +
      item('ккал/10 мин', c.calories_per_10min != null ? fmt(c.calories_per_10min) : '—') +
      item('Подходы', last.sets || '—') +
      '</div>' +
      (last.muscles && last.muscles.length
        ? '<div class="muscles-list">' + last.muscles.map(function (m) {
            return '<span>' + escapeHtml(m) + '</span>';
          }).join('') + '</div>'
        : '');
  }

  function item(l, v) {
    return '<div class="last-item"><div class="l">' + l + '</div><div class="v">' + v + '</div></div>';
  }

  function escapeHtml(s) {
    return String(s)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  // tables
  const sess = DATA.sessions || [];
  document.getElementById('tblSessions').innerHTML = sess.slice().reverse().map(function (s) {
    const raz = s.cardio && s.cardio.calories_per_10min != null
      ? fmt(s.cardio.calories_per_10min)
      : '—';
    return '<tr>' +
      '<td><span class="tag">' + s.number + '</span></td>' +
      '<td>' + fmtDate(s.date) + '</td>' +
      '<td class="num">' + fmt(s.tonnage) + '</td>' +
      '<td class="num">' + (s.duration_min != null ? fmt(s.duration_min) : '—') + '</td>' +
      '<td class="num">' + (s.calories_est != null ? fmt(s.calories_est, 0) : '—') + '</td>' +
      '<td class="num">' + raz + '</td>' +
      '</tr>';
  }).join('') || '<tr><td colspan="6" class="empty">Нет данных</td></tr>';

  document.getElementById('tblEx').innerHTML = (DATA.exercises || []).slice(0, 25).map(function (e) {
    const best = e.best_weight != null
      ? (fmt(e.best_weight) + '×' + (e.best_reps_at_best != null ? e.best_reps_at_best : '—'))
      : '—';
    const name = escapeHtml(e.name) + (e.variant ? ' <span style="color:var(--muted)">— ' + escapeHtml(e.variant) + '</span>' : '');
    return '<tr>' +
      '<td>' + name + '</td>' +
      '<td>' + escapeHtml(e.muscle_group || '') + '</td>' +
      '<td class="num">' + best + '</td>' +
      '<td class="num">' + fmt(e.tonnage) + '</td>' +
      '<td class="num">' + e.sessions + '</td>' +
      '</tr>';
  }).join('') || '<tr><td colspan="5" class="empty">Нет данных</td></tr>';

  document.getElementById('tblMonths').innerHTML = (DATA.months || []).map(function (m) {
    return '<tr>' +
      '<td>' + m.month + '</td>' +
      '<td class="num">' + m.sessions + '</td>' +
      '<td class="num">' + fmt(m.tonnage) + '</td>' +
      '<td class="num">' + fmt(m.avg_tonnage) + '</td>' +
      '<td class="num">' + fmt(m.duration_min) + '</td>' +
      '<td class="num">' + fmt(m.cardio_kcal) + '</td>' +
      '<td class="num">' + (m.avg_cardio_per_10 != null ? fmt(m.avg_cardio_per_10) : '—') + '</td>' +
      '</tr>';
  }).join('') || '<tr><td colspan="7" class="empty">Нет данных</td></tr>';

  // ——— charts (canvas, no deps) ———
  const colors = {
    grid: 'rgba(139,155,176,0.15)',
    axis: '#8b9bb0',
    line: '#3d9cf0',
    fill: 'rgba(61,156,240,0.15)',
    line2: '#f0b429',
    fill2: 'rgba(240,180,41,0.12)',
    line3: '#c792ea',
    line4: '#f07178',
    bar: '#5ee4a8',
    barFill: 'rgba(94,228,168,0.55)',
  };

  function niceMax(v) {
    if (!v || v <= 0) return 1;
    const p = Math.pow(10, Math.floor(Math.log10(v)));
    const n = v / p;
    let m;
    if (n <= 1) m = 1;
    else if (n <= 2) m = 2;
    else if (n <= 5) m = 5;
    else m = 10;
    return m * p;
  }

  function drawLineChart(canvas, points, opts) {
    opts = opts || {};
    const ctx = canvas.getContext('2d');
    const dpr = window.devicePixelRatio || 1;
    const rect = canvas.parentElement.getBoundingClientRect();
    const W = Math.max(rect.width, 100);
    const H = Math.max(rect.height, 100);
    canvas.width = W * dpr;
    canvas.height = H * dpr;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, W, H);

    const pad = { l: 48, r: 16, t: 16, b: 36 };
    const plotW = W - pad.l - pad.r;
    const plotH = H - pad.t - pad.b;

    if (!points.length) {
      ctx.fillStyle = colors.axis;
      ctx.font = '13px Segoe UI, sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText('Нет данных', W / 2, H / 2);
      return;
    }

    const vals = points.map(function (p) { return p.y; }).filter(function (v) { return v != null; });
    const minY = opts.minY != null ? opts.minY : 0;
    let maxY = opts.maxY != null ? opts.maxY : niceMax(Math.max.apply(null, vals.concat([0])));
    if (maxY <= minY) maxY = minY + 1;

    // grid
    ctx.strokeStyle = colors.grid;
    ctx.fillStyle = colors.axis;
    ctx.lineWidth = 1;
    ctx.font = '11px Segoe UI, sans-serif';
    ctx.textAlign = 'right';
    ctx.textBaseline = 'middle';
    const ticks = 4;
    for (let i = 0; i <= ticks; i++) {
      const y = pad.t + plotH * (1 - i / ticks);
      const val = minY + (maxY - minY) * (i / ticks);
      ctx.beginPath();
      ctx.moveTo(pad.l, y);
      ctx.lineTo(pad.l + plotW, y);
      ctx.stroke();
      ctx.fillText(fmt(val, opts.yDigits != null ? opts.yDigits : 0), pad.l - 6, y);
    }

    // x labels
    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';
    const n = points.length;
    const step = Math.max(1, Math.floor(n / 6));
    for (let i = 0; i < n; i++) {
      if (i % step !== 0 && i !== n - 1) continue;
      const x = pad.l + (n === 1 ? plotW / 2 : (plotW * i) / (n - 1));
      ctx.fillText(points[i].label || '', x, pad.t + plotH + 8);
    }

    // line + fill
    const lineColor = opts.color || colors.line;
    const fillColor = opts.fill || colors.fill;

    function xy(i, y) {
      const x = pad.l + (n === 1 ? plotW / 2 : (plotW * i) / (n - 1));
      const yy = pad.t + plotH * (1 - (y - minY) / (maxY - minY));
      return [x, yy];
    }

    // only defined points
    const defined = [];
    for (let i = 0; i < n; i++) {
      if (points[i].y != null) defined.push({ i: i, y: points[i].y });
    }
    if (!defined.length) return;

    // fill under line
    if (opts.fill !== false && defined.length) {
      ctx.beginPath();
      for (let k = 0; k < defined.length; k++) {
        const p = xy(defined[k].i, defined[k].y);
        if (k === 0) ctx.moveTo(p[0], p[1]);
        else ctx.lineTo(p[0], p[1]);
      }
      const lastP = xy(defined[defined.length - 1].i, defined[defined.length - 1].y);
      const firstP = xy(defined[0].i, defined[0].y);
      ctx.lineTo(lastP[0], pad.t + plotH);
      ctx.lineTo(firstP[0], pad.t + plotH);
      ctx.closePath();
      ctx.fillStyle = fillColor;
      ctx.fill();
    }

    ctx.beginPath();
    for (let k = 0; k < defined.length; k++) {
      const p = xy(defined[k].i, defined[k].y);
      if (k === 0) ctx.moveTo(p[0], p[1]);
      else ctx.lineTo(p[0], p[1]);
    }
    ctx.strokeStyle = lineColor;
    ctx.lineWidth = 2.5;
    ctx.lineJoin = 'round';
    ctx.stroke();

    // points
    for (let k = 0; k < defined.length; k++) {
      const p = xy(defined[k].i, defined[k].y);
      ctx.beginPath();
      ctx.arc(p[0], p[1], 4, 0, Math.PI * 2);
      ctx.fillStyle = lineColor;
      ctx.fill();
      ctx.strokeStyle = '#0f1419';
      ctx.lineWidth = 1.5;
      ctx.stroke();
    }
  }

  function drawBarChart(canvas, items, opts) {
    opts = opts || {};
    const ctx = canvas.getContext('2d');
    const dpr = window.devicePixelRatio || 1;
    const rect = canvas.parentElement.getBoundingClientRect();
    const W = Math.max(rect.width, 100);
    const H = Math.max(rect.height, 100);
    canvas.width = W * dpr;
    canvas.height = H * dpr;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, W, H);

    const pad = { l: 8, r: 12, t: 12, b: 12 };
    if (!items.length) {
      ctx.fillStyle = colors.axis;
      ctx.font = '13px Segoe UI, sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText('Нет данных', W / 2, H / 2);
      return;
    }

    const maxLabel = Math.min(110, Math.max.apply(null, items.map(function (it) {
      return ctx.measureText ? 0 : 80;
    }).concat([80])));

    // measure labels
    ctx.font = '11px Segoe UI, sans-serif';
    let labelW = 0;
    items.forEach(function (it) {
      labelW = Math.max(labelW, ctx.measureText(it.label).width);
    });
    labelW = Math.min(labelW + 8, 120);
    pad.l = labelW;

    const plotW = W - pad.l - pad.r - 40;
    const rowH = (H - pad.t - pad.b) / items.length;
    const maxV = niceMax(Math.max.apply(null, items.map(function (it) { return it.value; }).concat([0])));

    items.forEach(function (it, i) {
      const y = pad.t + i * rowH + rowH * 0.15;
      const h = rowH * 0.7;
      const w = maxV > 0 ? (plotW * it.value) / maxV : 0;
      ctx.fillStyle = colors.axis;
      ctx.textAlign = 'right';
      ctx.textBaseline = 'middle';
      ctx.fillText(it.label, pad.l - 6, y + h / 2);

      ctx.fillStyle = colors.barFill;
      ctx.beginPath();
      roundRect(ctx, pad.l, y, Math.max(w, 2), h, 4);
      ctx.fill();

      ctx.fillStyle = colors.axis;
      ctx.textAlign = 'left';
      ctx.fillText(fmt(it.value, 0), pad.l + w + 6, y + h / 2);
    });
  }

  function roundRect(ctx, x, y, w, h, r) {
    ctx.moveTo(x + r, y);
    ctx.arcTo(x + w, y, x + w, y + h, r);
    ctx.arcTo(x + w, y + h, x, y + h, r);
    ctx.arcTo(x, y + h, x, y, r);
    ctx.arcTo(x, y, x + w, y, r);
    ctx.closePath();
  }

  function shortLabel(s) {
    // 2026-07-26 → 26.07
    if (!s) return '';
    const p = s.split('-');
    if (p.length === 3) return p[2] + '.' + p[1];
    return s;
  }

  const tonPts = sess.map(function (s) {
    return { label: shortLabel(s.date), y: s.tonnage };
  });
  drawLineChart(document.getElementById('chartTonnage'), tonPts, {
    color: colors.line, fill: colors.fill, yDigits: 0
  });

  const cardioPts = sess.map(function (s) {
    return {
      label: shortLabel(s.date),
      y: s.cardio && s.cardio.calories_per_10min != null ? s.cardio.calories_per_10min : null,
    };
  });
  drawLineChart(document.getElementById('chartCardio'), cardioPts, {
    color: colors.line2, fill: colors.fill2, yDigits: 0,
    minY: cardioPts.some(function (p) { return p.y != null; }) ? 140 : 0,
  });

  const durPts = sess.map(function (s) {
    return { label: shortLabel(s.date), y: s.duration_min };
  });
  drawLineChart(document.getElementById('chartDuration'), durPts, {
    color: colors.line3, fill: 'rgba(199,146,234,0.12)', yDigits: 0
  });

  const calPts = sess.map(function (s) {
    return { label: shortLabel(s.date), y: s.calories_est };
  });
  drawLineChart(document.getElementById('chartCal'), calPts, {
    color: colors.line4, fill: 'rgba(240,113,120,0.12)', yDigits: 0
  });

  const muscleItems = (DATA.muscles || []).slice(0, 8).map(function (m) {
    return { label: m.group, value: m.tonnage };
  });
  drawBarChart(document.getElementById('chartMuscles'), muscleItems);

  window.addEventListener('resize', function () {
    drawLineChart(document.getElementById('chartTonnage'), tonPts, {
      color: colors.line, fill: colors.fill, yDigits: 0
    });
    drawLineChart(document.getElementById('chartCardio'), cardioPts, {
      color: colors.line2, fill: colors.fill2, yDigits: 0,
      minY: cardioPts.some(function (p) { return p.y != null; }) ? 140 : 0,
    });
    drawLineChart(document.getElementById('chartDuration'), durPts, {
      color: colors.line3, fill: 'rgba(199,146,234,0.12)', yDigits: 0
    });
    drawLineChart(document.getElementById('chartCal'), calPts, {
      color: colors.line4, fill: 'rgba(240,113,120,0.12)', yDigits: 0
    });
    drawBarChart(document.getElementById('chartMuscles'), muscleItems);
  });
})();
  </script>
</body>
</html>
`;
}

function writeDashboard(payload) {
  ensureDir(EXPORTS);
  const html = htmlTemplate(payload);
  const outPath = path.join(EXPORTS, 'dashboard.html');
  fs.writeFileSync(outPath, html, 'utf8');
  // convenient root copy for double-click open
  const rootCopy = path.join(path.resolve(__dirname, '..'), 'dashboard.html');
  fs.writeFileSync(rootCopy, html, 'utf8');
  // GitHub Pages открывает index.html — тот же дашборд
  const indexCopy = path.join(path.resolve(__dirname, '..'), 'index.html');
  fs.writeFileSync(indexCopy, html, 'utf8');
  return outPath;
}

function main() {
  const workouts = loadWorkouts();
  const payload = buildPayload(workouts);
  const out = writeDashboard(payload);
  console.log(`OK: ${out}`);
  console.log(`Сессий: ${payload.overview.sessions}, тоннаж Σ: ${payload.overview.total_tonnage}`);
  console.log(`Копия: dashboard.html и index.html (корень проекта)`);
}

if (require.main === module) {
  main();
}

module.exports = { buildPayload, writeDashboard, main };
