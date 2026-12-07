const cdn = 'https://cdn.jsdelivr.net/npm';
const pdfBase = cdn + '/pdfjs-dist@5.4.624/build/';
const ocrBase = cdn + '/tesseract.js@6.0.1/dist/';
const weekdays = /^(sun(?:day)?|mon(?:day)?|tue(?:s|sday)?|wed(?:s|nesday)?|thu(?:r|rs|rsday)?|fri(?:day)?|sat(?:urday)?)$/i;
const clock = '(?:[01]?\\d|2[0-3])(?:[:.]\\s*[0-5]\\d)(?:\\s*[ap]\\.?m\\.?)?|(?:1[0-2]|[1-9])\\s*[ap]\\.?m\\.?';
const clockRange = new RegExp('(' + clock + ')(?:\\s*(?:[-–—]|to)\\s*(' + clock + '))?', 'gi');
const nonClass = /^(?:[-–—/]+|(?:lunch|break|recess|free|free period)(?:\s+break)?|(?:room|hall|venue)\s*[:#-]?\s*[\w-]+|[\d\s]+)$/i;
const dayNames = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];

const middle = (word, axis) => axis === 'x' ? (word.x0 + word.x1) / 2 : (word.y0 + word.y1) / 2;
const dayNumber = word => dayNames.indexOf(word.text.slice(0, 3).toLowerCase());
const codeKey = text => text.toLowerCase().replace(/0/g, 'o').replace(/1/g, 'i').replace(/[^a-z0-9]/g, '');

function groupByPosition(words, axis, tolerance) {
  const groups = [];
  for (const word of [...words].sort((a, b) => middle(a, axis) - middle(b, axis))) {
    const position = middle(word, axis);
    const last = groups.at(-1);
    if (last && position - last.position <= tolerance) last.words.push(word);
    else groups.push({ position, words: [word] });
  }
  return groups;
}

function wordRuns(words, tolerance, gap) {
  return groupByPosition(words, 'y', tolerance).flatMap(row => {
    const runs = [];
    for (const word of row.words.sort((a, b) => a.x0 - b.x0)) {
      const run = runs.at(-1);
      if (run && word.x0 - run.at(-1).x1 <= gap) run.push(word);
      else runs.push([word]);
    }
    return runs;
  });
}

function linesOf(words, height) {
  return groupByPosition(words, 'y', height * 0.65).map(row =>
    row.words.sort((a, b) => a.x0 - b.x0).map(word => word.text).join(' ').trim());
}

function readGlossary(words, height) {
  const names = new Map();
  const aliases = new Map();
  for (const row of groupByPosition(words, 'y', height * 0.65)) {
    const ordered = row.words.sort((a, b) => a.x0 - b.x0);
    const text = ordered.map(word => word.text).join(' ');
    const match = text.match(/^([A-Z][A-Z0-9 ]{0,11})\s*:\s*(.+)/i);
    const gap = ordered.findIndex((word, i) => i > 0 && word.x0 - ordered[i - 1].x1 > height * 0.8);
    const code = match?.[1] || (gap > 0 ? ordered.slice(0, gap).map(word => word.text).join(' ') : '');
    const description = match?.[2] || (gap > 0 ? ordered.slice(gap).map(word => word.text).join(' ') : '');
    if (!/^[a-z][a-z0-9 ]{0,11}$/i.test(code) || !description) continue;
    const title = description.split(/\s*\(\s*by\b|\s+\[/i)[0].trim().replace(/\bIl$/, 'II');
    const name = /^respective\b/i.test(title) ? code.toUpperCase() : title;
    if (!name) continue;
    names.set(codeKey(code), name);
    const shortCode = code.replace(/\s+[IVXil]+$/, '');
    if (shortCode !== code) aliases.set(codeKey(shortCode), name);
    const numeral = name.match(/\s([IVX]+)$/)?.[1];
    if (numeral) aliases.set(codeKey(shortCode + numeral), name);
    const initials = name.match(/\b[A-Za-z]+/g)?.map(word => word[0]).join('');
    if (initials?.length >= 2 && initials.length <= 4) {
      const alias = codeKey(initials);
      aliases.set(alias, aliases.has(alias) ? '' : name);
    }
  }
  return name => {
    const key = codeKey(name);
    const exact = names.get(key) || aliases.get(key);
    if (exact) return exact;
    // A short code reported as a word can be a single OCR glyph substitution.
    if (!/^[A-Za-z]{2,5}$/.test(name) || name === name.toUpperCase()) return name;
    const similar = [...names].filter(([code]) => code.length === key.length &&
      [...code].filter((letter, i) => letter !== key[i]).length === 1 &&
      [...code].every((letter, i) => letter === key[i] || ['rt', 'tr', 'il', 'li'].includes(letter + key[i])));
    return similar.length === 1 ? similar[0][1] : name;
  };
}

function extractRuledTimetable(words, grid, height) {
  const columnOf = x => grid.columns.findIndex((line, i) => i > 0 && x >= grid.columns[i - 1].at && x < line.at) - 1;
  const rows = grid.rows.slice(1).map((bottom, i) => words.filter(word =>
    middle(word, 'y') >= grid.rows[i].at && middle(word, 'y') < bottom.at && columnOf(middle(word, 'x')) >= 0));
  const headers = rows.map(row => row.filter(word => weekdays.test(word.text.replace(/[.:]$/, ''))));
  const headerIndex = headers.reduce((best, row, i) => row.length > headers[best].length ? i : best, 0);
  if (headers[headerIndex].length < 2) return [];
  const weekdaysByColumn = new Map();
  for (const word of fillWeekdayGaps(headers[headerIndex].sort((a, b) => a.x0 - b.x0), 'x')) {
    weekdaysByColumn.set(columnOf(middle(word, 'x')), dayNumber(word));
  }
  const firstDayColumn = Math.min(...weekdaysByColumn.keys());
  if (firstDayColumn <= 0) return [];
  const resolveName = readGlossary(words.filter(word => middle(word, 'y') > grid.rows.at(-1).at), height);
  const classes = [];
  let previousClock = -1;
  for (const row of rows.slice(headerIndex + 1)) {
    const timeWords = row.filter(word => columnOf(middle(word, 'x')) < firstDayColumn);
    const clocks = collectTimes(timeWords, height * 0.65, height * 2.5)
      .sort((a, b) => b.clocks.length - a.clocks.length || a.x0 - b.x0)[0];
    if (!clocks) continue;
    const [time] = labelTimes([clocks], previousClock);
    previousClock = clockMinutes(clocks.clocks[0], previousClock, /^(?:00|1[3-9]|2[0-3])[:.]/.test(clocks.clocks[0]));
    for (const [column, day] of weekdaysByColumn) {
      const lines = linesOf(row.filter(word => columnOf(middle(word, 'x')) === column), height)
        .map(line => line.replace(/^\s*[|¦]+\s*|\s*[|¦]+\s*$/g, '').trim()).filter(Boolean);
      const batches = lines.flatMap(line => {
        const match = line.match(/^(.+?)\s*batch\s*[-:]?\s*([0-9a-z]+)\b/i);
        return match ? [{ name: resolveName(match[1].trim()) + ' Practical (Batch ' + match[2].toUpperCase().replace(/^[IL]$/, '1') + ')', batch: true }] : [];
      });
      const lecture = lines.filter(line => !nonClass.test(line) && !/^\(?lab\s*\d/i.test(line)).join(' ');
      const entries = batches.length ? batches : lecture ? [{ name: resolveName(lecture), sourceLabel: lecture }] : [];
      for (const entry of entries) classes.push({ ...entry, slots: [{ day, time }] });
    }
  }
  return classes;
}

function collectTimes(words, tolerance, gap) {
  const times = [];
  for (const run of wordRuns(words, tolerance, gap)) {
    let text = '';
    const offsets = run.map(word => {
      const start = text.length;
      text += word.text + ' ';
      return { word, start, end: text.length - 1 };
    });
    for (const match of text.matchAll(clockRange)) {
      if (/[\w:]/.test(text[match.index - 1] || '') || /[\w:]/.test(text[match.index + match[0].length] || '')) continue;
      const matched = offsets.filter(part => part.end > match.index && part.start < match.index + match[0].length);
      const first = matched[0].word;
      const last = matched.at(-1).word;
      times.push({ x0: first.x0, x1: last.x1, y0: first.y0, y1: first.y1, clocks: match.slice(1, 3).filter(Boolean) });
    }
  }
  return times;
}

function clockMinutes(text, after, uses24Hours) {
  const [, hour, minute = '0', suffix] = text.toLowerCase().replace(/[.](?=[mp]|$)/g, '').match(/^(\d{1,2})(?:[:.]\s*(\d{2}))?\s*([ap]m)?$/) || [];
  const h = Number(hour);
  const minutes = h * 60 + Number(minute);
  if (suffix) return (h % 12) * 60 + Number(minute) + (suffix === 'pm' ? 720 : 0);
  if (uses24Hours || h >= 12 || h === 0) return minutes;
  return minutes + (minutes < after || (after < 0 && h < 7) ? 720 : 0);
}

function labelTimes(anchors, previous = -1) {
  const uses24Hours = anchors.some(anchor => anchor.clocks.some(clock => /^(?:00|1[3-9]|2[0-3])[:.]/.test(clock)));
  const format = minutes => {
    const hour = Math.floor(minutes / 60) % 24;
    return (hour % 12 || 12) + ':' + String(minutes % 60).padStart(2, '0') + (hour < 12 ? ' AM' : ' PM');
  };
  return anchors.map(anchor => {
    const start = clockMinutes(anchor.clocks[0], previous, uses24Hours);
    const end = anchor.clocks[1] && clockMinutes(anchor.clocks[1], start, uses24Hours);
    previous = start;
    return end ? format(start) + ' - ' + format(end) : format(start);
  });
}

function closest(anchors, position, axis) {
  return anchors.reduce((best, item, i) => Math.abs(middle(item, axis) - position) < Math.abs(middle(anchors[best], axis) - position) ? i : best, 0);
}

function withinSchedule(anchors, position, axis, minimum) {
  const start = middle(anchors[0], axis);
  const end = middle(anchors.at(-1), axis);
  const firstGap = anchors.length > 1 ? middle(anchors[1], axis) - start : minimum;
  const lastGap = anchors.length > 1 ? end - middle(anchors.at(-2), axis) : minimum;
  return position >= start - Math.max(minimum, firstGap) * 0.6 &&
    position <= end + Math.max(minimum, lastGap) * 0.6;
}

function fillWeekdayGaps(days, axis) {
  if (days.length < 3) return days;
  const gaps = days.slice(1).map((day, i) => ({
    delta: (dayNumber(day) - dayNumber(days[i]) + 7) % 7,
    distance: middle(day, axis) - middle(days[i], axis)
  }));
  const adjacent = gaps.filter(gap => gap.delta === 1).map(gap => gap.distance).sort((a, b) => a - b);
  if (adjacent.length < 2) return days;
  const spacing = adjacent[Math.floor(adjacent.length / 2)];
  return days.flatMap((day, i) => {
    const gap = gaps[i];
    if (!gap || gap.delta !== 2 || Math.abs(gap.distance / spacing - 2) > 0.35) return [day];
    const next = days[i + 1];
    const missing = { text: dayNames[(dayNumber(day) + 1) % 7] };
    for (const key of ['x0', 'x1', 'y0', 'y1']) missing[key] = (day[key] + next[key]) / 2;
    return [day, missing];
  });
}

export function extractTimetable(words, grid) {
  if (!words.length) return [];
  const heights = words.map(word => word.y1 - word.y0).sort((a, b) => a - b);
  const height = Math.max(4, heights[Math.floor(heights.length / 2)]);
  if (grid) {
    const classes = extractRuledTimetable(words, grid, height);
    if (classes.length) return classes;
  }
  const dayWords = words.filter(word => weekdays.test(word.text.replace(/[.:]$/, '')));
  const orientations = ['x', 'y'].flatMap(dayAxis => {
    const timeAxis = dayAxis === 'x' ? 'y' : 'x';
    return groupByPosition(dayWords, timeAxis, height).map(group => ({
      dayAxis, timeAxis,
      days: [...new Map(group.words.map(word => [word.text.slice(0, 3).toLowerCase(), word])).values()]
    }));
  }).sort((a, b) => b.days.length - a.days.length);
  const times = collectTimes(words, height * 0.6, height * 1.5);
  for (const { dayAxis, timeAxis, days: detectedDays } of orientations) {
    if (detectedDays.length < 2) break;
    const days = fillWeekdayGaps(detectedDays.sort((a, b) => middle(a, dayAxis) - middle(b, dayAxis)), dayAxis);
    const dayHeader = middle(days[0], timeAxis);
    const firstDay = middle(days[0], dayAxis);
    const timeCandidates = times.filter(item => middle(item, dayAxis) < firstDay - height / 2 && middle(item, timeAxis) > dayHeader + height / 2);
    const timeGroup = groupByPosition(timeCandidates, dayAxis, height * 3).sort((a, b) => b.words.length - a.words.length)[0];
    if (!timeGroup) continue;
    const periods = groupByPosition(timeGroup.words, timeAxis, height).map(group => group.words[0]);
    const labels = labelTimes(periods);
    const cells = new Map();
    const bodyWords = words.filter(word => middle(word, timeAxis) > dayHeader + height / 2 &&
      !dayWords.includes(word) && !periods.some(period =>
        middle(word, 'x') >= period.x0 && middle(word, 'x') <= period.x1 &&
        Math.abs(middle(word, 'y') - middle(period, 'y')) <= height * 0.6));
    for (const run of wordRuns(bodyWords, height * 0.6, height * 0.8)) {
      const box = { x0: run[0].x0, x1: run.at(-1).x1, y0: run[0].y0, y1: run[0].y1 };
      const dayPosition = middle(box, dayAxis);
      const timePosition = middle(box, timeAxis);
      if (!withinSchedule(days, dayPosition, dayAxis, height * 2) ||
          !withinSchedule(periods, timePosition, timeAxis, height * 4)) continue;
      const d = closest(days, dayPosition, dayAxis);
      const t = closest(periods, timePosition, timeAxis);
      if (dayPosition <= middle(periods[t], dayAxis) + height) continue;
      const key = d + ':' + t;
      if (!cells.has(key)) cells.set(key, { d, t, words: [] });
      cells.get(key).words.push(...run);
    }
    const classes = [];
    for (const { d, t, words: cellWords } of cells.values()) {
      const name = groupByPosition(cellWords, 'y', height * 0.6)
        .map(row => row.words.sort((a, b) => a.x0 - b.x0).map(word => word.text).join(' '))
        .filter(line => !nonClass.test(line)).join(' ').trim();
      if (!name || nonClass.test(name)) continue;
      classes.push({ name, slots: [{ day: dayNumber(days[d]), time: labels[t] }] });
    }
    if (classes.length) return classes;
  }
  let currentDay;
  return groupByPosition(words, 'y', height * 0.6).flatMap(row => {
    const days = dayWords.filter(word => Math.abs(middle(word, 'y') - row.position) <= height * 0.6);
    const rowTimes = times.filter(time => Math.abs(middle(time, 'y') - row.position) <= height * 0.6);
    if (days.length === 1) currentDay = days[0];
    if (!currentDay || days.length > 1 || rowTimes.length !== 1) return [];
    const [time] = rowTimes;
    const name = row.words.filter(word => word !== currentDay && (word.x1 <= time.x0 || word.x0 >= time.x1))
      .sort((a, b) => a.x0 - b.x0).map(word => word.text).join(' ').trim();
    if (!name || nonClass.test(name)) return [];
    return [{ name, slots: [{ day: dayNumber(currentDay), time: labelTimes([time])[0] }] }];
  });
}

async function pdfWords(page, viewport) {
  const { items } = await page.getTextContent();
  if (viewport.rotation !== 0) return [];
  return items.flatMap(item => {
    if (!item.str?.trim() || !item.width) return [];
    const [, , , , x, y] = item.transform;
    const [x0, baseline] = viewport.convertToViewportPoint(x, y);
    const width = item.width * viewport.scale;
    const fontHeight = item.height * viewport.scale;
    return Array.from(item.str.matchAll(/\S+/g), token => ({
      text: token[0],
      x0: x0 + width * token.index / item.str.length,
      x1: x0 + width * (token.index + token[0].length) / item.str.length,
      y0: baseline - fontHeight,
      y1: baseline
    }));
  });
}

function scanRules(image, vertical, low, high, minimum) {
  const lines = [];
  const axisLength = vertical ? image.width : image.height;
  for (let i = 0; i < axisLength; i++) {
    let start = -1;
    let lastInk = -1;
    let run;
    for (let j = low; j <= high; j++) {
      const pixel = (vertical ? j * image.width + i : i * image.width + j) * 4;
      const dark = j < high && Math.max(image.data[pixel], image.data[pixel + 1], image.data[pixel + 2]) < 145;
      if (dark) {
        if (start < 0) start = j;
        lastInk = j;
      } else if (start >= 0 && (j - lastInk > 2 || j === high)) {
        if (lastInk - start >= minimum && (!run || lastInk - start > run.end - run.start)) {
          run = { start, end: lastInk };
        }
        start = -1;
      }
    }
    if (!run) continue;
    const previous = lines.at(-1);
    if (previous && i - previous.last <= 2) {
      previous.last = i;
      previous.at = (previous.first + i) / 2;
    } else lines.push({ ...run, first: i, last: i, at: i });
  }
  return lines;
}

function ruledGrid(canvas) {
  const context = canvas.getContext('2d');
  const pixels = context.getImageData(0, 0, canvas.width, canvas.height);
  const rows = scanRules(pixels, false, 0, canvas.width, canvas.width * 0.55);
  if (rows.length < 4 || rows.length > 32) return null;
  const top = rows[0].first;
  const bottom = rows.at(-1).last + 1;
  const left = Math.min(...rows.map(row => row.start));
  const right = Math.max(...rows.map(row => row.end));
  const columns = scanRules(pixels, true, top, bottom, (bottom - top) * 0.24)
    .filter(column => column.at >= left - 4 && column.at <= right + 4);
  return columns.length >= 4 && columns.length <= 18 ? { rows, columns } : null;
}

function withoutRules(canvas, grid) {
  const clean = document.createElement('canvas');
  clean.width = canvas.width;
  clean.height = canvas.height;
  const context = clean.getContext('2d', { willReadFrequently: true });
  context.drawImage(canvas, 0, 0);
  context.fillStyle = '#fff';
  const shortestRow = Math.min(...grid.rows.slice(1).map((row, index) => row.at - grid.rows[index].at));
  for (const column of grid.columns) {
    // Column borders can be interrupted by merged headers. Erase only the dark lines, not the header text.
    const pixels = context.getImageData(column.first, 0, column.last - column.first + 1, clean.height);
    const segments = scanRules(pixels, true, grid.rows[0].first, grid.rows.at(-1).last + 1, Math.max(8, shortestRow * 0.45));
    for (const segment of segments) {
      context.fillRect(column.first - 1, segment.start, column.last - column.first + 3, segment.end - segment.start + 1);
    }
  }
  for (const row of grid.rows) {
    context.fillRect(row.start - 2, row.first - 1, row.end - row.start + 5, row.last - row.first + 3);
  }
  return clean;
}

async function imageCanvas(file) {
  const url = URL.createObjectURL(file);
  try {
    const image = new Image();
    image.src = url;
    await image.decode();
    const canvas = document.createElement('canvas');
    const longest = Math.max(image.naturalWidth, image.naturalHeight);
    const scale = Math.max(1150, Math.min(1700, longest)) / longest;
    canvas.width = Math.ceil(image.naturalWidth * scale);
    canvas.height = Math.ceil(image.naturalHeight * scale);
    const context = canvas.getContext('2d');
    context.fillStyle = '#fff';
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.drawImage(image, 0, 0, canvas.width, canvas.height);
    return canvas;
  } finally {
    URL.revokeObjectURL(url);
  }
}

export async function readTimetableFile(file, signal) {
  signal.throwIfAborted();
  const isPdf = file.type === 'application/pdf' || /\.pdf$/i.test(file.name);
  let worker;
  let documentTask;
  let rendering;
  const stop = () => {
    rendering?.cancel();
    void Promise.resolve(worker?.terminate()).catch(() => {});
    void documentTask?.destroy().catch(() => {});
    rendering = worker = documentTask = undefined;
  };
  signal.addEventListener('abort', stop, { once: true });
  try {
    if (isPdf) {
      const pdf = await import(pdfBase + 'pdf.min.mjs');
      const data = await file.arrayBuffer();
      signal.throwIfAborted();
      pdf.GlobalWorkerOptions.workerSrc = pdfBase + 'pdf.worker.min.mjs';
      documentTask = pdf.getDocument({ data, isEvalSupported: false });
    }
    const pdf = await documentTask?.promise;
    if (pdf?.numPages > 10) throw new Error('Choose a PDF with up to 10 pages.');
    signal.throwIfAborted();
    const results = [];
    for (let number = 1; number <= (pdf?.numPages || 1); number++) {
      signal.throwIfAborted();
      let image;
      let embedded;
      if (pdf) {
        const page = await pdf.getPage(number);
        signal.throwIfAborted();
        const size = page.getViewport({ scale: 1 });
        const viewport = page.getViewport({ scale: 1700 / Math.max(size.width, size.height) });
        embedded = await pdfWords(page, viewport);
        signal.throwIfAborted();
        image = document.createElement('canvas');
        image.width = Math.ceil(viewport.width);
        image.height = Math.ceil(viewport.height);
        rendering = page.render({ canvasContext: image.getContext('2d'), viewport });
        await rendering.promise;
        rendering = null;
      } else image = await imageCanvas(file);
      signal.throwIfAborted();
      const grid = ruledGrid(image);
      let best = embedded ? extractTimetable(embedded, grid) : [];
      if (best.length >= 2) {
        results.push(...best);
        image.width = image.height = 0;
        continue;
      }
      if (!worker) {
        const { default: tesseract } = await import(ocrBase + 'tesseract.esm.min.js');
        signal.throwIfAborted();
        worker = await tesseract.createWorker('eng', 1, {
          workerPath: ocrBase + 'worker.min.js',
          corePath: cdn + '/tesseract.js-core@6.0.0',
          langPath: cdn + '/@tesseract.js-data/eng@1.0.0/4.0.0_best_int'
        });
        signal.throwIfAborted();
      }
      const clean = grid ? withoutRules(image, grid) : image;
      for (const [mode, source] of [['11', clean], ['3', clean], ...(grid ? [['11', image]] : [])]) {
        await worker.setParameters({ tessedit_pageseg_mode: mode });
        signal.throwIfAborted();
        const result = await worker.recognize(source, {}, { blocks: true });
        signal.throwIfAborted();
        const words = (result.data.blocks || []).flatMap(block => block.paragraphs)
          .flatMap(paragraph => paragraph.lines).flatMap(line => line.words)
          .map(word => ({ text: word.text, ...word.bbox }));
        const detected = extractTimetable(words, grid);
        if (detected.length > best.length) best = detected;
      }
      results.push(...best);
      clean.width = clean.height = image.width = image.height = 0;
    }
    return results;
  } catch (error) {
    if (error.name === 'PasswordException') throw new Error('Unlock the PDF before importing it.');
    throw error;
  } finally {
    signal.removeEventListener('abort', stop);
    stop();
  }
}
