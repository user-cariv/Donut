const cdn = 'https://cdn.jsdelivr.net/npm';
const pdfBase = cdn + '/pdfjs-dist@5.4.624/build/';
const ocrBase = cdn + '/tesseract.js@6.0.1/dist/';
const weekdays = /^(sun(?:day)?|mon(?:day)?|tue(?:s|sday)?|wed(?:s|nesday)?|thu(?:r|rs|rsday)?|fri(?:day)?|sat(?:urday)?)$/i;
const clock = '(?:[01]?\\d|2[0-3])(?:[:.]\\s*[0-5]\\d)(?:\\s*[ap]\\.?m\\.?)?|(?:1[0-2]|[1-9])\\s*[ap]\\.?m\\.?';
const clockRange = new RegExp('(' + clock + ')(?:\\s*(?:[-–—]|to)\\s*(' + clock + '))?', 'gi');
const nonClass = /^(?:[-–—/]+|(?:lunch|break|recess|free|free period)(?:\s+break)?|room\s+[\w-]+|[\d\s]+)$/i;
const dayNames = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];

const middle = (word, axis) => axis === 'x' ? (word.x0 + word.x1) / 2 : (word.y0 + word.y1) / 2;
const dayNumber = word => dayNames.indexOf(word.text.slice(0, 3).toLowerCase());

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

function collectTimes(words, tolerance, gap) {
  const times = [];
  for (const row of groupByPosition(words, 'y', tolerance)) {
    const runs = [];
    for (const word of row.words.sort((a, b) => a.x0 - b.x0)) {
      const run = runs.at(-1);
      if (run && word.x0 - run.at(-1).x1 <= gap) run.push(word);
      else runs.push([word]);
    }
    for (const run of runs) {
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

function labelTimes(anchors) {
  const uses24Hours = anchors.some(anchor => anchor.clocks.some(clock => /^(?:00|1[3-9]|2[0-3])[:.]/.test(clock)));
  let previous = -1;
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

export function extractTimetable(words) {
  if (!words.length) return [];
  const heights = words.map(word => word.y1 - word.y0).sort((a, b) => a - b);
  const height = Math.max(4, heights[Math.floor(heights.length / 2)]);
  const dayWords = words.filter(word => weekdays.test(word.text.replace(/[.:]$/, '')));
  const orientations = ['x', 'y'].flatMap(dayAxis => {
    const timeAxis = dayAxis === 'x' ? 'y' : 'x';
    return groupByPosition(dayWords, timeAxis, height).map(group => ({
      dayAxis, timeAxis,
      days: [...new Map(group.words.map(word => [word.text.slice(0, 3).toLowerCase(), word])).values()]
    }));
  }).sort((a, b) => b.days.length - a.days.length);
  const times = collectTimes(words, height * 0.6, height * 1.5);
  for (const { dayAxis, timeAxis, days } of orientations) {
    if (days.length < 2) break;
    days.sort((a, b) => middle(a, dayAxis) - middle(b, dayAxis));
    const dayHeader = middle(days[0], timeAxis);
    const firstDay = middle(days[0], dayAxis);
    const timeCandidates = times.filter(item => middle(item, dayAxis) < firstDay - height / 2 && middle(item, timeAxis) > dayHeader + height / 2);
    const timeGroup = groupByPosition(timeCandidates, dayAxis, height * 3).sort((a, b) => b.words.length - a.words.length)[0];
    if (!timeGroup) continue;
    const periods = groupByPosition(timeGroup.words, timeAxis, height).map(group => group.words[0]);
    const labels = labelTimes(periods);
    const daySpacing = (middle(days.at(-1), dayAxis) - firstDay) / (days.length - 1);
    const periodSpacing = periods.length > 1 ? (middle(periods.at(-1), timeAxis) - middle(periods[0], timeAxis)) / (periods.length - 1) : height * 4;
    const cells = new Map();
    for (const word of words) {
      const d = closest(days, middle(word, dayAxis), dayAxis);
      const t = closest(periods, middle(word, timeAxis), timeAxis);
      if (middle(word, dayAxis) <= middle(periods[t], dayAxis) + height ||
          middle(word, timeAxis) <= dayHeader + height / 2 ||
          Math.abs(middle(word, dayAxis) - middle(days[d], dayAxis)) > daySpacing * 0.56 ||
          Math.abs(middle(word, timeAxis) - middle(periods[t], timeAxis)) > periodSpacing * 0.52 ||
          weekdays.test(word.text)) continue;
      const key = d + ':' + t;
      if (!cells.has(key)) cells.set(key, { d, t, words: [] });
      cells.get(key).words.push(word);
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
  return groupByPosition(words, 'y', height * 0.6).flatMap(row => {
    const days = dayWords.filter(word => Math.abs(middle(word, 'y') - row.position) <= height * 0.6);
    const rowTimes = times.filter(time => Math.abs(middle(time, 'y') - row.position) <= height * 0.6);
    if (days.length !== 1 || rowTimes.length !== 1) return [];
    const [day] = days;
    const [time] = rowTimes;
    const name = row.words.filter(word => word !== day && (word.x1 <= time.x0 || word.x0 >= time.x1))
      .sort((a, b) => a.x0 - b.x0).map(word => word.text).join(' ').trim();
    if (!name || nonClass.test(name)) return [];
    return [{ name, slots: [{ day: dayNumber(day), time: labelTimes([time])[0] }] }];
  });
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
    const { default: tesseract } = await import(ocrBase + 'tesseract.esm.min.js');
    signal.throwIfAborted();
    worker = await tesseract.createWorker('eng', 1, {
      workerPath: ocrBase + 'worker.min.js',
      corePath: cdn + '/tesseract.js-core@6.0.0',
      langPath: cdn + '/@tesseract.js-data/eng@1.0.0/4.0.0_best_int'
    });
    signal.throwIfAborted();
    await worker.setParameters({ tessedit_pageseg_mode: '11' });
    const results = [];
    for (let number = 1; number <= (pdf?.numPages || 1); number++) {
      signal.throwIfAborted();
      let image = file;
      if (pdf) {
        const page = await pdf.getPage(number);
        signal.throwIfAborted();
        const size = page.getViewport({ scale: 1 });
        const viewport = page.getViewport({ scale: 2400 / Math.max(size.width, size.height) });
        image = document.createElement('canvas');
        image.width = Math.ceil(viewport.width);
        image.height = Math.ceil(viewport.height);
        rendering = page.render({ canvasContext: image.getContext('2d'), viewport });
        await rendering.promise;
        rendering = null;
      }
      const result = await worker.recognize(image, {}, { blocks: true });
      signal.throwIfAborted();
      const words = (result.data.blocks || []).flatMap(block => block.paragraphs)
        .flatMap(paragraph => paragraph.lines).flatMap(line => line.words)
        .map(word => ({ text: word.text, ...word.bbox }));
      results.push(...extractTimetable(words));
      if (pdf) image.width = image.height = 0;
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
