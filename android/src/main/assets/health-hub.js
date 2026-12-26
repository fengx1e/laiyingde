// Only approved numeric summaries cross the Android bridge. Keep them in memory for this page.
(function (root) {
  'use strict';
  const slots = new Map();
  let serial = 0;
  const en = () => root.LaiyingdeLang?.lang === 'en';
  const date = ms => new Date(ms + 8 * 3600000).toISOString();
  const clock = sec => date(sec * 1000).slice(11, 16);

  function recovery(data, measurements) {
    if (!data.day || data.day !== date(Date.now()).slice(0, 10)) return '';
    const parts = [];
    if (data.minutes) parts.push((en() ? 'Sleep ' : '昨晚睡眠 ') + (data.minutes / 60).toFixed(1) + ' h');
    if (data.rhr) {
      const diff = data.delta == null ? '' : en()
        ? ' (' + (data.delta > 0 ? '+' : '') + data.delta + ' vs 7-day avg)'
        : '（较7日均值' + (data.delta ? (data.delta > 0 ? '高' : '低') + Math.abs(data.delta) : '持平') + '）';
      parts.push((en() ? 'Resting HR ' : '晨起静息心率 ') + data.rhr + ' bpm' + diff);
    }
    const recorded = measurements?.some(m => m.day === data.day && m.weight > 0);
    return parts.join(' · ') + (data.kg && !recorded
      ? '<button class="btn btn-sm" type="button" data-act="bridge" data-cmd="healthWeight">' +
        (en() ? 'Import weight ' : '导入今日体重 ') + data.kg + ' kg</button>' : '');
  }

  const precise = sec => date(sec * 1000).slice(11, 19);
  const caption = (chinese, english) => en() ? english : chinese;
  // Older backup writers used epoch seconds or milliseconds for these fields.
  function legacyTime(value) {
    if (!Number.isSafeInteger(value) || value <= 0) return null;
    return value > 1e12 ? value : value * 1000;
  }
  const lowerBound = (list, sec) => {
    let lo = 0, hi = list.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (list[mid][0] < sec) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  };

  // Epoch-second samples are sorted and de-duplicated by the native bridge.
  function timeline(samples, start, end, sport) {
    const rows = samples.slice(lowerBound(samples, start), lowerBound(samples, end + 1));
    const steps = rows.slice(1).map(([ts], i) => ts - rows[i][0]).sort((a,b) => a-b);
    const interval = steps.length ? (steps[steps.length >> 1] + steps[(steps.length - 1) >> 1]) / 2 : null;
    const limit = sport ? 1 : Math.min(90, Math.max(5, 1.5 * (interval || 60)));
    const gaps = [], runs = [];
    let prev = start, sum = 0, peak = 0, min = 240;
    for (const point of rows) {
      const [ts, bpm] = point;
      const split = ts - prev > limit;
      if (split || (!runs.length && sport && ts > start)) gaps.push([prev, ts]);
      if (!runs.length || split) runs.push([]);
      runs[runs.length-1].push(point);
      prev = ts;
      min = Math.min(min, bpm);
      peak = Math.max(peak, bpm);
      sum += bpm;
    }
    if (end - prev > limit || (sport && end > prev)) gaps.push([prev, end]);
    return {start, end, rows, runs, gaps, interval, min, peak, avg: rows.length ? Math.round(sum / rows.length) : null};
  }

  // Match only the completion second. The execution and recovery windows are
  // separate observations and never substitute for the instantaneous BPM.
  function setPoints(rec, samples) {
    const points = [];
    const done = new Set();
    for (const g of [...(rec.kept || []), ...(rec.moves || [])]) {
      (g.sets || []).forEach((row, i) => {
        if (row[3] !== 1 || done.has(row[0])) return;
        const id = row[0], mark = rec.marks?.[id] || {};
        done.add(id);
        const at = mark.at ?? legacyTime(mark.endedAt ?? mark.completedAt);
        if (!Number.isSafeInteger(at) || at < rec.startedAt || at > rec.endedAt || at <= 0) return;
        const t = at / 1000;
        const seconds = ['time','weight_time','distance_time'].includes(g.log) && row[2] > 0 ? row[2] : 45;
        const started = legacyTime(mark.startedAt);
        const begin = started != null && started >= rec.startedAt && started <= at ? started / 1000 : t - seconds;
        const index = lowerBound(samples, Math.floor(t));
        const bpm = samples[index]?.[0] === Math.floor(t) ? samples[index][1] : null;
        const active = samples.slice(lowerBound(samples, begin), lowerBound(samples, Math.floor(t) + 1));
        const rest = samples.slice(lowerBound(samples, t + 45), lowerBound(samples, Math.floor(t + 90) + 1));
        const peak = active.length ? active.reduce((m, p) => Math.max(m, p[1]), 0) : null;
        const avg = active.length ? +(active.reduce((n, p) => n + p[1], 0) / active.length).toFixed(1) : null;
        const after = rest.length ? rest.reduce((m, p) => Math.min(m, p[1]), 240) : null;
        points.push({id, number:i+1, t, begin, bpm, peak, avg, after});
      });
    }
    return {points:points.sort((a,b) => a.t-b.t), missing: done.size - points.length};
  }

  // Separate blocks for alternating exercises. Never give the next exercise's
  // first set to the previous one's 90-second recovery tail.
  function slices(full, points, group, sport) {
    const ids = new Set(group.sets.filter(r => r[3] === 1).map(r => r[0]));
    const charts = [];
    for (let i = 0; i < points.length; ) {
      if (!ids.has(points[i].id)) { i++; continue; }
      const first = i;
      while (i < points.length && ids.has(points[i].id)) i++;
      const from = Math.min(Math.floor(points[first].t), Math.max(full.start, Math.floor(points[first].begin),
        first ? Math.floor(points[first-1].t)+1 : full.start));
      const last = Math.floor(points[i-1].t);
      const to = Math.max(last, Math.min(full.end, last+90, points[i] ? Math.floor(points[i].begin)-1 : full.end));
      charts.push({span: timeline(full.rows, from, to, sport), points:points.slice(first, i)});
    }
    return {charts, missing:ids.size - charts.reduce((n,c) => n+c.points.length,0)};
  }

  const setLabel = p => caption('第 ' + p.number + ' 组', 'Set ' + p.number) + ' · ' + precise(p.t) +
    caption(' 完成 · ', ' completed · ') + (p.bpm == null ? caption('心率缺失','No reading') : p.bpm + ' bpm');

  function detail(p, index) {
    const values = [];
    if (p.peak == null) values.push(caption('执行时段心率缺失', 'No execution reading'));
    else values.push(caption('平均 ', 'Average ') + p.avg, caption('峰值 ', 'Peak ') + p.peak);
    if (p.after == null) values.push(caption('休息时段心率缺失', 'No recovery reading'));
    else {
      values.push(caption('休息约 60 秒 ', 'After ~60s ') + p.after);
      if (p.peak != null) values.push((p.peak >= p.after ? caption('回落 ', 'Drop ') : caption('上升 ', 'Rise ')) +
        Math.abs(p.peak-p.after) + ' bpm');
    }
    return '<div data-hr-detail="' + index + '"' + (index ? ' hidden' : '') + '><b>' + setLabel(p) +
      '</b><div>' + values.join(' · ') + '</div></div>';
  }

  function chart(span, points, id, sport) {
    const {start, end, rows, runs, gaps, interval, min, peak, avg} = span;
    const duration = Math.max(1,end - start);
    const exercise = !!points.length;
    const title = exercise ? caption('动作心率','Exercise heart rate') : caption('全程心率','Workout heart rate');
    const range = (exercise ? precise : clock);
    const header = '<section class="' + (exercise ? 'hub-exercise' : 'card') + ' hub-chart tabular">' +
      '<div class="hub-heading"><b>' + title + '</b><span>' + range(start) + ' – ' + range(end) + '</span></div>';
    const bottom = Math.min(75, min - 6), top = Math.max(160, peak + 8);
    const x = t => +(29 + (Math.min(t,end) - start) / duration * 285).toFixed(2);
    const y = bpm => +(122 - (bpm - bottom) / (top - bottom) * 114).toFixed(2);
    const grid = [30,60,90,120,150,180,210,240].filter(bpm => bpm > bottom && bpm <= top)
      .map(bpm => '<text x="22" y="' + (y(bpm)+3.5) + '" text-anchor="end">' + bpm + '</text>' +
        '<path d="M29 ' + y(bpm) + 'H314" stroke="currentColor" stroke-opacity=".43" stroke-dasharray="4 4"/>').join('');
    const ticks = end === start ? [0] : duration < 240 ? [0, .5, 1] : [0, .25, .5, .75, 1];
    const labels = ticks.map(f => {
      const t = start + duration * f;
      return '<text x="' + x(t) + '" y="141" text-anchor="' + (f === 0 ? 'start' : f === 1 ? 'end' : 'middle') +
        '">' + date(t * 1000).slice(11, duration < 240 ? 19 : 16) + '</text>';
    }).join('');
    const bands = gaps.map(([a,b]) => '<rect class="hub-gap" x="' + x(a) + '" width="' + (x(b)-x(a)).toFixed(2) +
      '" y="6" height="117" fill="url(#hub-hatch-' + id + ')"/>').join('');
    const lines = runs.map(run => run.length === 1
      ? '<circle cx="' + x(run[0][0]) + '" cy="' + y(run[0][1]) + '" r="2.4" fill="var(--accent)"/>'
      : '<polyline points="' + run.map(([t,bpm]) => x(t) + ',' + y(bpm)).join(' ') +
        '" fill="none" stroke="var(--accent)" stroke-width="1.8" stroke-linejoin="round" stroke-linecap="round"/>').join('');
    const dots = points.map((p, i) => '<g data-hr-marker="' + i + '" data-x="' + x(p.t) + '" class="' +
      (i ? '' : 'is-selected') + '"><title>' + setLabel(p) + '</title><path d="M' + x(p.t) +
      ' 6V123" stroke-dasharray="3 3"/><circle cx="' + x(p.t) + '" cy="' + (p.bpm == null ? 123 : y(p.bpm)) +
      '" r="3.8" class="' + (p.bpm == null ? 'is-missing' : '') + '"/></g>').join('');
    const summary = avg == null ? caption('该时段心率缺失','No readings for this interval') :
      caption('平均 ', 'Average ') + avg + caption(' · 峰值 ', ' · Peak ') + peak + ' bpm';
    const density = rows.length + caption(' 个采样点',' samples') +
      (interval ? caption(' · 间隔中位数 ' + interval + ' 秒', ' · Median interval ' + interval + 's') : '');
    const notes = [];
    if (gaps.length && rows.length) {
      const format = ([a,b]) => [a,b].map(t => date(t*1000).slice(11, a % 60 || b % 60 ? 19 : 16)).join('–');
      notes.push(caption('心率缺失 · ', 'Missing HR · ') + gaps.slice(0,2).map(format).join(' / ') +
        (gaps.length > 2 ? caption(' 等 ' + gaps.length + ' 段', ' (' + gaps.length + ' gaps)') : ''));
    }
    const controls = exercise ? '<div class="hub-set-picker">' + points.map((p,i) =>
      '<button type="button" aria-pressed="' + (i === 0) + '" data-hr-pick="' + i + '">#' + p.number +
      ' · ' + precise(p.t) + '</button>').join('') + '</div>' : '';
    return header + (exercise ? '<div class="hub-set-focus" aria-live="polite">' + points.map(detail).join('') +
      '</div>' : '<div class="hub-stats">' + summary + '</div>') +
      '<svg viewBox="0 0 320 148" role="img" aria-label="' + title + ' · ' + summary + '">' +
      '<defs><pattern id="hub-hatch-' + id + '" width="6" height="6" patternUnits="userSpaceOnUse">' +
      '<path d="M0 6L6 0" stroke="currentColor" stroke-opacity=".3"/></pattern></defs>' + bands + grid + labels +
      '<path d="M29 123H314" stroke="var(--border-strong)"/>' + lines + dots + '</svg>' + controls +
      (!exercise ? '<div class="hub-caption"><span>' + density + '</span><span>' +
        (sport ? caption('小米运动明细','Mi workout') : caption('全天心率','Daily HR')) + '</span></div>' : '') +
      (notes.length ? '<p>' + notes.join('<br>') + '</p>' : '') + '</section>';
  }

  function selectPoint(event) {
    const section = event.target.closest?.('.hub-exercise');
    if (!section) return;
    const button = event.target.closest('[data-hr-pick]');
    const markers = Array.from(section.querySelectorAll('[data-hr-marker]'));
    let selected = button ? Number(button.dataset.hrPick) : -1;
    const svg = event.target.closest('svg');
    if (svg && markers.length) {
      const bounds = svg.getBoundingClientRect();
      if (!bounds.width) return;
      const x = 320 * (event.clientX - bounds.left) / bounds.width;
      selected = markers.reduce((best, m, i) => Math.abs(+m.dataset.x - x) <
        Math.abs(+markers[best].dataset.x - x) ? i : best, 0);
    }
    if (!markers[selected]) return;
    markers.forEach((m,i) => m.classList.toggle('is-selected', i === selected));
    section.querySelectorAll('[data-hr-detail]').forEach((m,i) => { m.hidden = i !== selected; });
    section.querySelectorAll('[data-hr-pick]').forEach((m,i) => {
      m.setAttribute('aria-pressed', String(i === selected));
      if (i === selected) {
        const list = m.parentElement;
        list.scrollLeft += m.getBoundingClientRect().left - list.getBoundingClientRect().left -
          (list.clientWidth - m.offsetWidth) / 2;
      }
    });
  }
  root.document?.addEventListener?.('click', selectPoint);

  function render(item) {
    item.overview = '';
    item.actions = [];
    if (!item.record) {
      item.overview = recovery(item.data, item.measurements);
      return;
    }
    const {samples, sport} = item.data;
    if (!Array.isArray(samples) || !samples.length) return;
    const rec = item.record;
    const start = Math.floor(rec.startedAt/1000), end = Math.floor(rec.endedAt/1000);
    if (end <= start) return;
    const full = timeline(samples, start, end, sport);
    if (!full.rows.length) return;
    const {points, missing} = setPoints(rec, sport ? full.rows : samples);
    item.overview = chart(full, [], item.id + '-all', sport);
    if (item.data.cached) item.overview += '<div class="hub-time-note">' + caption(
      '暂时无法更新，显示上次同步的心率。', 'Unable to refresh. Showing the last synced readings.') + '</div>';
    if (missing) item.overview += '<div class="hub-time-note">' + caption(
      missing + ' 组缺少有效完成时间，无法定位到动作。', missing + ' sets have no recorded completion time.') + '</div>';
    if (!points.length) return;
    item.actions = item.groups.map((g, index) => {
      const part = slices(full, points, g, sport);
      return part.charts.map(({span,points:marks}, n) => chart(span, marks,
        item.id + '-' + index + '-' + n, sport)).join('') + (part.missing ?
          '<div class="hub-time-note">' + caption(part.missing + ' 组未记录完成时间',
            part.missing + ' sets without a completion time') + '</div>' : '');
    });
  }

  function slot(model, send, record, groups) {
    const kind = record ? 'chart' : 'recovery';
    const site = model.cloudSync?.enabled && !model.app?.localOnly;
    const source = record ? model.workoutHeart?.source : 'site';
    const enabled = source === 'local' ? model.workoutHeart?.local : source === 'site' && site;
    if (!enabled) { slots.delete(kind); return ''; }
    const key = record ? [source,record.session,record.startedAt,record.endedAt].join('/') : date(Date.now()).slice(0, 10);
    let item = slots.get(kind);
    const fresh = !item || item.key !== key || Date.now() - item.created > 300000 ||
      (source === 'local' && !root.document?.getElementById('hub-' + item.id));
    if (fresh) {
      item = {id: ++serial, key, source, send, created: Date.now(), data: {}};
      slots.set(kind, item);
    }
    item.record = record;
    item.groups = groups || (record ? [...(record.kept || []), ...(record.moves || [])] : []);
    item.measurements = model.personal?.measurements;
    render(item);
    if (fresh) send('healthRead', {session: record?.session || '', requestId: item.id});
    return '<div class="hub-' + kind + '-slot" id="hub-' + item.id + '">' + item.overview + '</div>';
  }

  function exerciseSlot(record, index) {
    const item = slots.get('chart');
    if (!item || item.record !== record) return '';
    return '<div class="hub-exercise-slot" id="hub-' + item.id + '-ex-' + index + '">' +
      (item.actions[index] || '') + '</div>';
  }

  function receive(id, data) {
    const item = [...slots.values()].find(v => v.id === id);
    if (!item) return;
    item.data = data || {};
    render(item);
    const node = root.document.getElementById('hub-' + id);
    if (!node) return;
    node.innerHTML = item.overview;
    item.groups.forEach((_, i) => {
      const target = root.document.getElementById('hub-' + id + '-ex-' + i);
      if (target && target !== node) target.innerHTML = item.actions[i] || '';
    });
  }

  function reset() {
    slots.clear();
    root.document?.querySelectorAll?.('.hub-chart-slot,.hub-exercise-slot,.hub-recovery-slot')
      .forEach(node => node.replaceChildren());
  }
  // Returning from a manual sync in the hub should refresh the open record,
  // including a previously empty result, without waiting for the normal TTL.
  function refreshLocal() {
    const item = slots.get('chart');
    if (item?.source !== 'local' || !root.document?.getElementById('hub-' + item.id)) return;
    item.created = Date.now();
    item.send('healthRead', {session:item.record.session, requestId:item.id});
  }
  root.LaiyingdeHealth = {slot, exerciseSlot, receive, reset, refreshLocal};
})(typeof window === 'undefined' ? globalThis : window);
