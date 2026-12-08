const cdn = 'https://cdn.jsdelivr.net/npm';
const pdfBase = cdn + '/pdfjs-dist@5.4.624/build/';
const ocrBase = cdn + '/tesseract.js@6.0.1/dist/';
const weekdays = /^(su(?:n(?:day)?)?|mon(?:day)?|tu(?:e(?:s|sday)?)?|wed(?:s|nesday)?|th(?:u(?:r|rs|rsday)?)?|fri(?:day)?|sa(?:t(?:urday)?)?)$/i;
const hours = '(?:[01]?\\d|2[0-3])';
const suffix = '[ap]\\.?\\s*m\\.?';
const preciseClock = hours + '(?:[:.]\\s*)[0-5]\\d(?:\\s*' + suffix + ')?';
const compactClock = '(?:[01]\\d|2[0-3])[0-5]\\d';
const markedClock = hours + '\\s*' + suffix;
const rangeClock = '(?:' + [preciseClock, compactClock, markedClock, hours].join('|') + ')';
const singleClock = '(?:' + [preciseClock, markedClock].join('|') + ')';
const clockRange = new RegExp('(?:(?<start>' + rangeClock + ')\\s*(?:[-–—−]|to)\\s*(?<end>' + rangeClock + ')|(?<single>' + singleClock + '))', 'gi');
const nonClass = /^(?:[-–—/]+|(?:lunch|break|recess|free|free period|interval|short break|assembly)(?:\s+break)?|(?:room|hall|venue)\s*[:#-]?\s*[\w-]+|[\d\s]+)$/i;
const dayNames = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];

const middle = (word, axis) => axis === 'x' ? (word.x0 + word.x1) / 2 : (word.y0 + word.y1) / 2;
const dayNumber = word => dayNames.findIndex(day => day.startsWith(word.text.toLowerCase().replace(/[.,:]+$/, '').slice(0, 3)));
const isDay = word => weekdays.test(word.text.replace(/[.,:]+$/, ''));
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

function oneEditApart(a, b) {
  if (Math.abs(a.length - b.length) > 1) return false;
  if (a.length === b.length) {
    return [...a].filter((letter, i) => letter !== b[i]).length === 1;
  }
  const [shorter, longer] = a.length < b.length ? [a, b] : [b, a];
  const mismatch = [...shorter].findIndex((letter, i) => letter !== longer[i]);
  const i = mismatch < 0 ? shorter.length : mismatch;
  return shorter === longer.slice(0, i) + longer.slice(i + 1);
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
  const courseNames = new Map([...names.values()].map(name => [codeKey(name), name]));
  const codes = new Map([...aliases, ...names]);
  return name => {
    const key = codeKey(name);
    const exact = codes.get(key) || courseNames.get(key);
    if (exact) return { name: exact, certainty: 3 };
    const short = /^[a-z0-9]{2,7}$/.test(key) && /^[a-z0-9 ]+$/i.test(name);
    if (!short) return { name, certainty: 0 };
    const variants = key.length >= 3 && key.endsWith('u') ? [key, key.slice(0, -1) + 'ii'] : [key];
    const similar = new Set([...codes].filter(([code, title]) => title && variants.some(variant =>
      variant.length >= 3 ? variant === code || oneEditApart(variant, code) :
        code.length === 2 && oneEditApart(variant, code) &&
        [...code].every((letter, i) => letter === variant[i] || ['rt', 'tr', 'il', 'li'].includes(letter + variant[i]))
    )).map(([, title]) => title));
    return similar.size === 1 ? { name: [...similar][0], certainty: 2 } :
      { name, certainty: 0, needsReview: names.size >= 3 };
  };
}

function withSubjectName(resolveName, sourceLabel, slots) {
  return { ...resolveName(sourceLabel), sourceLabel, slots };
}

function cleanSubjectLabel(text) {
  return text.replace(/^[\s|¦[\]•:]+|[\s|¦[\]•:]+$/g, '').replace(/\s+/g, ' ').trim();
}

function classifySubject(words, name, resolveName, slots) {
  const label = cleanSubjectLabel(name);
  if (nonClass.test(label) || !/\p{L}/u.test(label)) return null;
  const subject = withSubjectName(resolveName, label, slots);
  if (subject.certainty >= 2) return subject;
  if (!/[\p{L}\p{N}]{2}/u.test(label)) return null;
  const confidence = words.map(word => word.confidence).filter(Number.isFinite);
  const weakRead = confidence.length && confidence.filter(value => value < 60).length * 2 >= confidence.length;
  const tokens = label.match(/[\p{L}\p{N}]+/gu) || [];
  const shortCode = tokens.length <= 2 && tokens[0]?.length <= 2;
  const crowdedCodes = tokens.length >= 2 && tokens.every(token => /^[A-Z\d]{1,4}$/.test(token)) &&
    (tokens.length > 2 || !/^[IVX]+$/.test(tokens[1]));
  if (weakRead || shortCode || crowdedCodes || /\bbatch\b|\blab\s*\d/i.test(label)) subject.needsReview = true;
  return subject;
}

function extractRuledTimetable(words, grid, height, sharedGlossary) {
  const columnOf = x => grid.columns.findIndex((line, i) => i > 0 && x >= grid.columns[i - 1].at && x < line.at) - 1;
  const rows = grid.rows.slice(1).map(() => grid.columns.slice(1).map(() => []));
  for (const word of words) {
    const y = middle(word, 'y');
    const row = grid.rows.findIndex((line, i) => i > 0 && y >= grid.rows[i - 1].at && y < line.at) - 1;
    const col = columnOf(middle(word, 'x'));
    if (row >= 0 && col >= 0) rows[row][col].push(word);
  }
  const headers = rows.map(row => row.flat().filter(isDay));
  const resolveName = sharedGlossary || readGlossary(words.filter(word => middle(word, 'y') > grid.rows.at(-1).at), height);
  const sections = headers.flatMap((header, i) => new Set(header.map(dayNumber)).size >= 2 ? [i] : []);
  if (!sections.length) return extractDayRows(rows, grid, height, isDay, resolveName);
  const classes = [];
  for (const [section, headerIndex] of sections.entries()) {
    const weekdaysByColumn = new Map();
    for (const word of fillWeekdayGaps(headers[headerIndex].sort((a, b) => a.x0 - b.x0), 'x')) {
      weekdaysByColumn.set(columnOf(middle(word, 'x')), dayNumber(word));
    }
    const firstDayColumn = Math.min(...weekdaysByColumn.keys());
    if (firstDayColumn < 0) continue;
    const scheduleRows = rows.slice(headerIndex + 1, sections[section + 1]);
    const clocks = scheduleRows.map(row => periodClock(row.slice(0, firstDayColumn).flat(), height));
    const labels = labelTimes(clocks.filter(Boolean));
    let nextLabel = 0;
    for (const [i, row] of scheduleRows.entries()) {
      const time = clocks[i] ? labels[nextLabel++] : '';
      const isPeriod = periodNumber(linesOf(row.slice(0, firstDayColumn).flat(), height).join(' ')) !== null;
      for (const [column, day] of weekdaysByColumn) {
        const cell = (headerIndex + 1 + i) + ':' + column;
        if (time || isPeriod) classes.push(...timedCell(row[column], height, resolveName, day, time, cell));
        else classes.push(...readInlineSessions(row[column], height).flatMap(session =>
          timedCell(session.words, height, resolveName, day, session.time)));
      }
    }
  }
  return classes;
}

function timedCell(words, height, resolveName, day, time, cell) {
  const lines = linesOf(words, height).map(cleanSubjectLabel).filter(Boolean);
  const slots = [{ day, time }];
  const text = lines.join(' ').replace(/\(\s*(?:lab|room|hall|venue)\b[^)]*\)/gi, '')
    .replace(/\b(?:lab|room|hall|venue)\s*\d[^()]*\)/gi, '');
  const batches = [];
  let from = 0;
  for (const match of text.matchAll(/\bbatch\s*[-:]?\s*(\d{1,2}|iii|ii|[a-z])\b/gi)) {
    const label = text.slice(from, match.index).replace(/^[\s/+,;–—-]+/, '').trim();
    from = match.index + match[0].length;
    const subject = classifySubject(words, label, resolveName, slots);
    if (!subject) continue;
    const group = match[1].toUpperCase().replace(/^[IL]$/, '1').replace(/^II$/, '2').replace(/^III$/, '3');
    batches.push({ ...subject, name: subject.name + ' Practical (Batch ' + group + ')', batch: true });
  }
  if (batches.length) return batches;
  const lecture = lines.filter(line => !nonClass.test(line) && !/^\(?(?:lab|room|hall|venue)\s*\d/i.test(line)).join(' ');
  const subject = classifySubject(words, lecture, resolveName, slots);
  return subject ? [{ ...subject, cell }] : [];
}

function extractDayRows(rows, grid, height, isDay, resolveName) {
  const dayColumn = rows[0].map((_, col) => rows.filter(row => row[col].some(isDay)).length)
    .reduce((best, count, col, counts) => count > counts[best] ? col : best, 0);
  const dayLabels = rows.map(row => row[dayColumn].find(isDay));
  for (const [i, label] of dayLabels.entries()) {
    if (!label) continue;
    const x = middle(label, 'x');
    let row = i;
    while (row > 0 && !rows[row - 1][dayColumn].length && !dayLabels[row - 1]) {
      const divider = grid.rows[row];
      if (divider.start === undefined || (x >= divider.start && x <= divider.end)) break;
      dayLabels[--row] = label;
    }
  }
  const firstDay = dayLabels.findIndex(Boolean);
  if (firstDay < 0) return [];
  const headings = rows.slice(0, firstDay).map(row => row.map(cell => {
    const clock = periodClock(cell, height);
    return clock || (periodNumber(linesOf(cell, height).join(' ')) !== null ? {} : null);
  }));
  const periods = headings.reduce((best, row) => row.filter(Boolean).length > best.filter(Boolean).length ? row : best, []);
  const labels = labelTimes(periods.filter(period => period?.clocks));
  let nextLabel = 0;
  const names = periods.map(period => period?.clocks ? labels[nextLabel++] : '');
  const classes = [];
  let day = -1;
  for (const [i, row] of rows.slice(firstDay).entries()) {
    const heading = dayLabels[firstDay + i];
    if (heading) day = dayNumber(heading);
    row.forEach((cell, column) => {
      if (column === dayColumn || day < 0) return;
      if (periods[column]) classes.push(...timedCell(cell, height, resolveName, day, names[column], (firstDay + i) + ':' + column));
      else classes.push(...readInlineSessions(cell, height).flatMap(session =>
        timedCell(session.words, height, resolveName, day, session.time)));
    });
  }
  return classes;
}

function timetableScore(classes) {
  const slots = new Map();
  for (const subject of classes) {
    for (const { day, time } of subject.slots) {
      const timing = time.includes(' - ') ? 3 : time ? 2 : 1;
      slots.set(subject.name.toLowerCase() + ':' + day + ':' + time, subject.needsReview ? timing * .15 : timing);
    }
  }
  return [...slots.values()].reduce((total, weight) => total + weight, 0);
}

function sharedSubjectKey(passes, grid) {
  const readers = passes.map(words => readGlossary(
    words.filter(word => middle(word, 'y') > grid.rows.at(-1).at), typicalWordHeight(words)
  ));
  return name => {
    const readings = readers.map(read => read(name));
    let best = readings[0];
    for (const reading of readings) {
      if (reading.certainty > best.certainty) best = reading;
      else if (!best.certainty && reading.needsReview) best = reading;
    }
    return best;
  };
}

function reconcileReadings(passes, best) {
  const cellKey = subject => subject.cell + ':' + subject.slots[0].day;
  const namesByCell = new Map();
  for (const pass of passes) {
    for (const subject of pass) {
      if (!subject.cell) continue;
      const cell = cellKey(subject);
      const names = namesByCell.get(cell) || new Map();
      const key = codeKey(subject.name);
      const current = names.get(key);
      const entry = current && current.subject.certainty > subject.certainty ? current.subject : subject;
      names.set(key, { subject: entry, votes: (current?.votes || 0) + 1 });
      namesByCell.set(cell, names);
    }
  }
  const score = entry => entry.subject.certainty * 4 + entry.votes - (entry.subject.needsReview ? 2 : 0);
  const preferred = names => [...names.values()].sort((a, b) => score(b) - score(a))[0];
  const result = best.map(subject => {
    if (!subject.cell) return subject;
    const cell = cellKey(subject);
    const names = namesByCell.get(cell);
    namesByCell.delete(cell);
    if (!names) return subject;
    const reading = preferred(names);
    const existing = names.get(codeKey(subject.name));
    if (existing && score(existing) >= score(reading)) return subject;
    const time = subject.slots[0].time;
    const replacement = reading.subject.slots[0].time;
    return { ...reading.subject, slots: [{ day: subject.slots[0].day, time: time.includes(' - ') ? time : replacement || time }] };
  });
  for (const names of namesByCell.values()) {
    const reading = preferred(names);
    // An OCR pass can miss a real cell. Restore it only when the subject key or a second read supports it.
    if (!reading.subject.needsReview && (reading.subject.certainty >= 2 || reading.votes >= 2)) result.push(reading.subject);
  }
  return result;
}

function collectTimes(words, tolerance, gap, allowBare = false) {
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
      const { start, end, single } = match.groups;
      if (end && /^\d{1,2}$/.test(start) && /^\d{1,2}$/.test(end) && (!allowBare || text.trim() !== match[0].trim())) continue;
      const matched = offsets.filter(part => part.end > match.index && part.start < match.index + match[0].length);
      const first = matched[0].word;
      const last = matched.at(-1).word;
      times.push({ x0: first.x0, x1: last.x1, y0: first.y0, y1: first.y1, clocks: single ? [single] : [start, end] });
    }
  }
  return times;
}

function periodNumber(text) {
  const match = text.trim().match(/^(?:(?:period|session|slot|lecture|p)\s*[.#:-]?\s*)?(\d{1,2})(?:st|nd|rd|th|\.)?$/i);
  return match && +match[1] > 0 && +match[1] <= 16 ? +match[1] : null;
}

function periodClock(words, height) {
  const times = collectTimes(words, height * 0.65, height * 2.5, true);
  if (times.length === 2 && times.every(time => time.clocks.length === 1)) {
    return { ...times[0], clocks: [...times[0].clocks, ...times[1].clocks] };
  }
  return times.sort((a, b) => b.clocks.length - a.clocks.length || a.x0 - b.x0)[0];
}

function readClock(text) {
  const normalized = text.toLowerCase().replace(/\s+/g, '').replace(/([ap])\.?m\.?$/, '$1m');
  const [, digits, minute = '0', meridiem] = normalized.match(/^(\d{1,4})(?:[:.](\d{2}))?([ap]m)?$/);
  const compact = digits.length === 4;
  const hour = Number(compact ? digits.slice(0, 2) : digits);
  const min = Number(compact ? digits.slice(2) : minute);
  const fixed = compact || hour >= 13 || hour === 0 || /^0\d$/.test(digits);
  const minutes = meridiem ? (hour % 12) * 60 + min + (meridiem === 'pm' ? 720 : 0) : hour * 60 + min;
  return { hour, minutes, fixed, compact, meridiem };
}

function labelTimes(anchors) {
  const uses24Hours = anchors.some(anchor => anchor.clocks.some(text => {
    const value = readClock(text);
    return value.compact || value.hour === 0 || value.hour > 12;
  }));
  let previous = -1;
  const format = minutes => {
    const hour = Math.floor(minutes / 60) % 24;
    return (hour % 12 || 12) + ':' + String(minutes % 60).padStart(2, '0') + (hour < 12 ? ' AM' : ' PM');
  };
  return anchors.map(anchor => {
    const startClock = readClock(anchor.clocks[0]);
    const endClock = anchor.clocks[1] ? readClock(anchor.clocks[1]) : null;
    const candidates = entry => entry.fixed || entry.meridiem || uses24Hours ? [entry.minutes] : [
      entry.minutes % 720, entry.minutes % 720 + 720
    ];
    const startValues = candidates(startClock);
    const knownEnd = endClock && (endClock.fixed || endClock.meridiem || uses24Hours);
    const latestBeforeEnd = knownEnd ? [...startValues].reverse().find(value => value < endClock.minutes) : undefined;
    const earliest = previous < 0 ? (startClock.hour < 7 ? 720 : 420) : previous;
    const start = latestBeforeEnd ?? startValues.find(value => value >= earliest) ?? startValues.at(-1);
    const end = endClock && (candidates(endClock).find(value => value > start) ?? candidates(endClock).at(-1));
    previous = start;
    return end !== null ? format(start) + ' - ' + format(end) : format(start);
  });
}

function wordsWithoutTimes(words, anchors, height) {
  return words.filter(word => !anchors.some(time => {
    const x = middle(word, 'x');
    return x >= time.x0 && x <= time.x1 && Math.abs(middle(word, 'y') - middle(time, 'y')) <= height * 0.65;
  }));
}

function readInlineSessions(words, height) {
  const anchors = groupByPosition(words, 'y', height * 0.65).flatMap(row => {
    const found = collectTimes(row.words, height * 0.65, height * 2.2);
    if (found.length !== 2 || found.some(anchor => anchor.clocks.length !== 1)) return found;
    const [start, end] = found;
    if (row.words.some(word => middle(word, 'x') > start.x1 && middle(word, 'x') < end.x0 && /[a-z\d,;|/]/i.test(word.text))) return found;
    return [{ ...start, x1: end.x1, clocks: [start.clocks[0], end.clocks[0]] }];
  });
  if (!anchors.length) return [];
  const labels = labelTimes(anchors);
  const subjectWords = wordsWithoutTimes(words, anchors, height);
  const cells = anchors.map(() => []);
  for (const word of subjectWords) {
    const sameLine = anchors.filter(time => Math.abs(middle(word, 'y') - middle(time, 'y')) <= height * 0.65);
    const nearest = sameLine.length ? anchors.indexOf(sameLine[closest(sameLine, middle(word, 'x'), 'x')]) :
      closest(anchors, middle(word, 'y'), 'y');
    cells[nearest].push(word);
  }
  return cells.flatMap((cell, i) => {
    const named = cell.some(word => /\p{L}/u.test(word.text));
    if (named) return [{ words: cell, time: labels[i] }];
    const peers = anchors.filter((other, j) => j !== i && Math.abs(middle(other, 'y') - middle(anchors[i], 'y')) <= height * 0.65 &&
      cells[j].some(word => /\p{L}/u.test(word.text)));
    return peers.length === 1 ? [{ words: cells[anchors.indexOf(peers[0])], time: labels[i] }] : [];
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

function typicalWordHeight(words) {
  const heights = words.map(word => word.y1 - word.y0).sort((a, b) => a - b);
  return Math.max(4, heights[Math.floor(heights.length / 2)] || 4);
}

export function extractTimetable(words, grid, sharedGlossary) {
  if (!words.length) return [];
  const height = typicalWordHeight(words);
  const resolveName = sharedGlossary || (name => ({ name, certainty: 0 }));
  if (grid) {
    const classes = extractRuledTimetable(words, grid, height, sharedGlossary);
    if (classes.length) return classes;
  }
  const dayWords = words.filter(isDay);
  const weekHeaders = groupByPosition(dayWords, 'y', height).filter(row =>
    new Set(row.words.map(dayNumber)).size >= 3);
  if (weekHeaders.length > 1) {
    return weekHeaders.flatMap((header, index) => {
      const top = index === 0 ? -Infinity : header.position - height / 2;
      const bottom = weekHeaders[index + 1]?.position ?? Infinity;
      return extractTimetable(words.filter(word => middle(word, 'y') >= top && middle(word, 'y') < bottom - height / 2), null, resolveName);
    });
  }
  const listRows = groupByPosition(words, 'y', height * 0.65).map(row => {
    const days = row.words.filter(isDay);
    if (days.length !== 1) return [];
    return readInlineSessions(row.words.filter(word => word !== days[0]), height).flatMap(session =>
      timedCell(session.words, height, resolveName, dayNumber(days[0]), session.time));
  }).filter(row => row.length);
  if (listRows.length >= 2 && !weekHeaders.length) return listRows.flat();
  const orientations = ['x', 'y'].flatMap(dayAxis => {
    const timeAxis = dayAxis === 'x' ? 'y' : 'x';
    return groupByPosition(dayWords, timeAxis, height).map(group => ({
      dayAxis, timeAxis,
      days: [...new Map(group.words.map(word => [dayNumber(word), word])).values()]
    }));
  }).sort((a, b) => b.days.length - a.days.length);
  const times = collectTimes(words, height * 0.6, height * 1.5);
  for (const { dayAxis, timeAxis, days: detectedDays } of orientations) {
    if (detectedDays.length < 2) break;
    const days = fillWeekdayGaps(detectedDays.sort((a, b) => middle(a, dayAxis) - middle(b, dayAxis)), dayAxis);
    const dayHeader = middle(days[0], timeAxis);
    const firstDay = middle(days[0], dayAxis);
    const isPeriodLocation = item => middle(item, dayAxis) < firstDay - height / 2 && middle(item, timeAxis) > dayHeader + height / 2;
    const timeCandidates = times.filter(isPeriodLocation);
    const timeGroup = groupByPosition(timeCandidates, dayAxis, height * 3).sort((a, b) => b.words.length - a.words.length)[0];
    const numberedPeriods = timeGroup ? [] : groupByPosition(words.filter(word => isPeriodLocation(word) && periodNumber(word.text) !== null), dayAxis, height * 1.5)
      .map(group => group.words.sort((a, b) => middle(a, timeAxis) - middle(b, timeAxis)))
      .filter(group => group.length >= 2 && group.every((word, i) => i === 0 || periodNumber(word.text) > periodNumber(group[i - 1].text)))
      .sort((a, b) => b.length - a.length)[0] || [];
    if (!timeGroup && !numberedPeriods.length && dayAxis === 'x') {
      const columns = days.map(() => []);
      for (const word of words.filter(word => middle(word, 'y') > dayHeader + height)) {
        const x = middle(word, 'x');
        if (withinSchedule(days, x, 'x', height * 3)) columns[closest(days, x, 'x')].push(word);
      }
      const cards = columns.flatMap((column, i) => readInlineSessions(column, height).flatMap(session =>
        timedCell(session.words, height, resolveName, dayNumber(days[i]), session.time)));
      if (cards.length) return cards;
    }
    const periods = timeGroup ? groupByPosition(timeGroup.words, timeAxis, height).map(group => group.words[0]) : numberedPeriods.sort((a, b) => middle(a, timeAxis) - middle(b, timeAxis));
    if (!periods.length) continue;
    const labels = timeGroup ? labelTimes(periods) : periods.map(() => '');
    const cells = new Map();
    const bodyWords = words.filter(word => middle(word, timeAxis) > dayHeader + height / 2 &&
      !dayWords.includes(word) && !periods.some(period =>
        middle(word, 'x') >= period.x0 && middle(word, 'x') <= period.x1 &&
        Math.abs(middle(word, 'y') - middle(period, 'y')) <= height * 0.6));
    for (const word of bodyWords) {
      const dayPosition = middle(word, dayAxis);
      const timePosition = middle(word, timeAxis);
      if (!withinSchedule(days, dayPosition, dayAxis, height * 2) ||
          !withinSchedule(periods, timePosition, timeAxis, height * 4)) continue;
      const d = closest(days, dayPosition, dayAxis);
      const t = closest(periods, timePosition, timeAxis);
      if (dayPosition <= middle(periods[t], dayAxis) + height) continue;
      const key = d + ':' + t;
      if (!cells.has(key)) cells.set(key, { d, t, words: [] });
      cells.get(key).words.push(word);
    }
    const classes = [...cells.values()].flatMap(({ d, t, words: cellWords }) =>
      timedCell(cellWords, height, resolveName, dayNumber(days[d]), labels[t]));
    if (classes.length) return classes;
  }
  const sections = [];
  for (const row of groupByPosition(words, 'y', height * 0.6)) {
    const days = new Set();
    const text = [];
    for (const word of row.words) {
      const parts = word.text.replace(/[.:,]$/, '').split(/[/,–—-]/).filter(Boolean);
      if (parts.length && parts.every(part => weekdays.test(part))) {
        parts.forEach(part => days.add(dayNumber({ text: part })));
      } else text.push(word);
    }
    if (days.size) sections.push({ days: [...days], words: [] });
    sections.at(-1)?.words.push(...text);
  }
  return sections.flatMap(section => readInlineSessions(section.words, height).flatMap(session =>
    section.days.flatMap(day => timedCell(session.words, height, resolveName, day, session.time))));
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
    const scale = Math.max(1400, Math.min(2200, longest)) / longest;
    canvas.width = Math.ceil(image.naturalWidth * scale);
    canvas.height = Math.ceil(image.naturalHeight * scale);
    const context = canvas.getContext('2d');
    context.imageSmoothingQuality = 'high';
    context.fillStyle = '#fff';
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.drawImage(image, 0, 0, canvas.width, canvas.height);
    return canvas;
  } finally {
    URL.revokeObjectURL(url);
  }
}

export async function timetableFileType(file) {
  const bytes = new Uint8Array(await file.slice(0, 16).arrayBuffer());
  const startsWith = sequence => sequence.every((byte, i) => bytes[i] === byte);
  if (startsWith([37, 80, 68, 70, 45])) return 'application/pdf';
  if (startsWith([255, 216, 255])) return 'image/jpeg';
  if (startsWith([137, 80, 78, 71, 13, 10, 26, 10])) return 'image/png';
  if (startsWith([82, 73, 70, 70]) && String.fromCharCode(...bytes.slice(8, 12)) === 'WEBP') return 'image/webp';
  if (/\.csv$/i.test(file.name) || file.type === 'text/csv') return 'text/csv';
  throw new Error('Choose a PDF, JPG, PNG, WebP or CSV timetable.');
}

export function readTimetableCSV(text) {
  const rows = [[]];
  let field = '', quoted = false;
  for (let i = 0; i < text.length; i++) {
    const char = text[i];
    if (char === '"' && quoted && text[i + 1] === '"') {
      field += '"';
      i++;
    } else if (char === '"' && (quoted || !field)) {
      quoted = !quoted;
    } else if (!quoted && (char === ',' || char === '\n')) {
      rows.at(-1).push(field.trim());
      field = '';
      if (char === '\n') rows.push([]);
    } else {
      field += char;
    }
  }
  rows.at(-1).push(field.trim());
  const headers = rows.shift().map(value => value.toLowerCase().replace(/[^a-z]/g, ''));
  const column = (...names) => headers.findIndex(header => names.includes(header));
  const dayIndex = column('day', 'weekday');
  const subjectIndex = column('subject', 'course', 'class', 'subjectname', 'coursename');
  const startIndex = column('time', 'start', 'starttime', 'classtime');
  const endIndex = column('end', 'endtime');
  if (quoted || dayIndex < 0 || subjectIndex < 0 || startIndex < 0) {
    throw new Error('Choose a CSV timetable with Day, Subject and Time columns, or Day, Subject, Start and End.');
  }
  return rows.flatMap(row => {
    if (!row.some(Boolean)) return [];
    const day = row[dayIndex], subject = row[subjectIndex];
    if (!subject || !day || !isDay({ text: day })) {
      throw new Error('Choose a CSV timetable with a subject and a weekday on every class row.');
    }
    const time = [row[startIndex], row[endIndex]].filter(Boolean).join(' - ');
    const match = Array.from(time.matchAll(clockRange)).find(item => item[0] === time);
    const label = match ? labelTimes([{ clocks: match.groups.single ? [match.groups.single] : [match.groups.start, match.groups.end] }])[0] : '';
    return [{ name: subject, slots: [{ day: dayNumber({ text: day }), time: label }], needsReview: !label }];
  });
}

function rotatedTimetable(canvas, angle) {
  const rotated = document.createElement('canvas');
  const sideways = angle % 180 !== 0;
  rotated.width = sideways ? canvas.height : canvas.width;
  rotated.height = sideways ? canvas.width : canvas.height;
  const context = rotated.getContext('2d');
  context.translate(rotated.width / 2, rotated.height / 2);
  context.rotate(angle * Math.PI / 180);
  context.drawImage(canvas, -canvas.width / 2, -canvas.height / 2);
  return rotated;
}

function hasReadableSchedule(classes) {
  const clear = classes.filter(subject => !subject.needsReview);
  return clear.length >= 2 && new Set(clear.flatMap(subject => subject.slots.map(slot => slot.day))).size >= 2;
}

function strengthenTimetableText(canvas) {
  const adjusted = document.createElement('canvas');
  adjusted.width = canvas.width;
  adjusted.height = canvas.height;
  const context = adjusted.getContext('2d', { willReadFrequently: true });
  context.drawImage(canvas, 0, 0);
  const image = context.getImageData(0, 0, canvas.width, canvas.height);
  const pixels = image.data;
  for (let i = 0; i < pixels.length; i += 4) {
    const gray = 0.299 * pixels[i] + 0.587 * pixels[i + 1] + 0.114 * pixels[i + 2];
    pixels[i] = pixels[i + 1] = pixels[i + 2] = (gray - 145) * 1.6 + 145;
  }
  context.putImageData(image, 0, 0);
  return adjusted;
}

export async function readTimetableFile(file, signal, { retry = false } = {}) {
  signal.throwIfAborted();
  const type = await timetableFileType(file);
  signal.throwIfAborted();
  if (type === 'text/csv') {
    const text = await file.text();
    signal.throwIfAborted();
    return readTimetableCSV(text);
  }
  const isPdf = type === 'application/pdf';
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
      } else image = await imageCanvas(file.type === type ? file : file.slice(0, file.size, type));
      signal.throwIfAborted();
      const grid = ruledGrid(image);
      let best = embedded ? extractTimetable(embedded, grid) : [];
      const embeddedDays = new Set(best.flatMap(subject => subject.slots.map(slot => slot.day)));
      if (!retry && best.length >= 8 && embeddedDays.size >= 3 && best.every(subject => !subject.needsReview)) {
        results.push(...best);
        image.width = image.height = 0;
        continue;
      }
      const clean = grid ? withoutRules(image, grid) : image;
      try {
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
        const recognize = async (source, mode) => {
          await worker.setParameters({ tessedit_pageseg_mode: mode });
          signal.throwIfAborted();
          const result = await worker.recognize(source, {}, { blocks: true });
          signal.throwIfAborted();
          return (result.data.blocks || []).flatMap(block => block.paragraphs)
            .flatMap(paragraph => paragraph.lines).flatMap(line => line.words)
            .map(word => ({ text: word.text, confidence: word.confidence, ...word.bbox }));
        };
        const wordPasses = [];
        for (const [mode, source] of [['11', clean], ['3', clean], ...(grid ? [['11', image]] : [])]) {
          wordPasses.push(await recognize(source, mode));
        }
        if (retry) {
          const adjusted = strengthenTimetableText(clean);
          try {
            wordPasses.push(await recognize(adjusted, '6'));
          } finally {
            adjusted.width = adjusted.height = 0;
          }
        }
        const subjectKey = grid ? sharedSubjectKey(wordPasses, grid) : undefined;
        const readings = wordPasses.map(words => extractTimetable(words, grid, subjectKey));
        for (const detected of readings) {
          if (timetableScore(detected) > timetableScore(best)) best = detected;
        }
        if (grid) best = reconcileReadings(readings, best);
        if (!hasReadableSchedule(best)) {
          for (const angle of [90, 270, 180]) {
            const rotated = rotatedTimetable(image, angle);
            let rotatedClean;
            try {
              const rotatedGrid = ruledGrid(rotated);
              rotatedClean = rotatedGrid ? withoutRules(rotated, rotatedGrid) : rotated;
              const detected = extractTimetable(await recognize(rotatedClean, '11'), rotatedGrid);
              if (timetableScore(detected) > timetableScore(best)) best = detected;
              if (hasReadableSchedule(best)) break;
            } finally {
              if (rotatedClean) rotatedClean.width = rotatedClean.height = 0;
              rotated.width = rotated.height = 0;
            }
          }
        }
        results.push(...best);
      } catch (error) {
        signal.throwIfAborted();
        if (!best.length) throw error;
        results.push(...best);
      } finally {
        clean.width = clean.height = image.width = image.height = 0;
      }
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
