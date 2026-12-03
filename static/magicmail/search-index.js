const fold = (value) =>
  String(value || '')
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .toLowerCase();
export function prepareRow(row, body = {}) {
  const from = fold([row.sender, row.address].join(' ')),
    subject = fold(row.subject),
    snippet = fold(row.snippet);
  return {
    row,
    from,
    subject,
    snippet,
    text: fold(body.text),
    people: fold([row.people, body.people, from].join(' ')),
    filenames: fold(body.filenames),
    to: fold(body.to || row.to),
    attachments: !!body.attachments,
    labels: new Set(row.labels.map(fold)),
  };
}
function tokenize(query) {
  return (fold(query).match(/(?:[^\s"]+|"[^"]*")+/g) || []).map((word) => {
    const clean = word.replaceAll('"', ''),
      neg = clean.startsWith('-'),
      term = neg ? clean.slice(1) : clean;
    const cut = term.indexOf(':');
    return {
      neg,
      op: cut > 0 ? term.slice(0, cut) : '',
      term: cut > 0 ? term.slice(cut + 1) : term,
    };
  });
}
function score(entry, op, term, now) {
  switch (op) {
    case 'from':
      return entry.from.includes(term) ? 8 : 0;
    case 'to':
      return entry.to.includes(term) ? 6 : 0;
    case 'person':
    case 'name':
    case 'email':
      return entry.people.includes(term) ? 8 : 0;
    case 'filename':
    case 'attachment':
      return entry.filenames.includes(term) ? 8 : 0;
    case 'subject':
      return entry.subject.includes(term) ? 10 : 0;
    case 'is':
      return term === 'read'
        ? Number(!entry.labels.has('unread'))
        : Number(entry.labels.has(term));
    case 'in':
    case 'label':
      return Number(entry.labels.has(term));
    case 'has':
      return Number(term === 'attachment' && entry.attachments);
    case 'after':
    case 'before': {
      const t = Date.parse(term.replaceAll('/', '-'));
      return Number(op === 'after' ? entry.row.date >= t : entry.row.date < t);
    }
    case 'newer_than':
    case 'older_than': {
      const m = term.match(/^(\d+)([dmy])$/);
      if (!m) return 0;
      const since =
        now - Number(m[1]) * { d: 1, m: 30, y: 365 }[m[2]] * 86400000;
      return Number(
        op === 'newer_than' ? entry.row.date >= since : entry.row.date < since,
      );
    }
    case '':
      return (
        (entry.subject === term
          ? 24
          : entry.subject.startsWith(term)
            ? 14
            : entry.subject.includes(term)
              ? 9
              : 0) +
        (entry.from.startsWith(term) ? 10 : entry.from.includes(term) ? 6 : 0) +
        (entry.snippet.includes(term) ? 3 : 0) +
        (entry.text.includes(term) ? 1 : 0) +
        (entry.people.includes(term) ? 3 : 0) +
        (entry.filenames.includes(term) ? 6 : 0)
      );
    default:
      return 0;
  }
}
export function ranked(index, query, limit = 8, now = Date.now()) {
  const terms = tokenize(query),
    best = [];
  for (const entry of index) {
    let weight = 0,
      matched = true;
    for (const { neg, op, term } of terms) {
      const part = score(entry, op, term, now);
      if (neg ? part > 0 : !part) {
        matched = false;
        break;
      }
      weight += part;
    }
    if (!matched) continue;
    const at = best.findIndex(
      (hit) =>
        weight > hit.weight ||
        (weight === hit.weight && entry.row.date > hit.row.date),
    );
    if (at >= 0) best.splice(at, 0, { row: entry.row, weight });
    else if (best.length < limit) best.push({ row: entry.row, weight });
    if (best.length > limit) best.pop();
  }
  return best.map((hit) => hit.row);
}
