import { gmailQuery, snippetText } from './query.js';
import { read, save } from './storage.js';
export const scope = 'https://www.googleapis.com/auth/gmail.modify';
export const fresh = (auth) =>
  Boolean(auth?.token && auth.expires > Date.now() + 15000);
export async function api(
  auth,
  path,
  { method = 'GET', body, query, signal } = {},
) {
  if (!fresh(auth)) throw new Error('Reconnect Gmail to refresh your access.');
  const url = new URL('https://gmail.googleapis.com/gmail/v1/users/me/' + path);
  url.search = new URLSearchParams(query || {}).toString();
  for (let attempt = 0; ; attempt++) {
    const response = await fetch(url, {
      method,
      headers: {
        Authorization: 'Bearer ' + auth.token,
        ...(body ? { 'Content-Type': 'application/json' } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
      cache: 'no-store',
      credentials: 'omit',
      redirect: 'error',
      signal:
        signal && AbortSignal.any
          ? AbortSignal.any([signal, AbortSignal.timeout(30000)])
          : signal || AbortSignal.timeout(30000),
    });
    if (response.ok) return response.status === 204 ? {} : response.json();
    const problem = await response.json().catch(() => ({}));
    const retryable =
      [429, 500, 502, 503, 504].includes(response.status) ||
      problem.error?.errors?.some((e) =>
        ['rateLimitExceeded', 'userRateLimitExceeded'].includes(e.reason),
      );
    if (method === 'GET' && retryable && attempt < 2) {
      const seconds =
        Number(response.headers.get('Retry-After')) || 2 ** attempt;
      if (seconds <= 12) {
        await new Promise((r) => setTimeout(r, seconds * 1000));
        continue;
      }
    }
    const error = new Error(
      response.status === 401
        ? 'Reconnect Gmail to refresh your access.'
        : problem.error?.message ||
          'Gmail request failed (' + response.status + ')',
    );
    error.status = response.status;
    throw error;
  }
}
export function bytes(data) {
  return Uint8Array.from(
    atob(data.replace(/-/g, '+').replace(/_/g, '/')),
    (c) => c.charCodeAt(0),
  );
}
export function base64(data) {
  let text = '';
  for (let i = 0; i < data.length; i += 8192)
    text += String.fromCharCode(...data.subarray(i, i + 8192));
  return btoa(text);
}
const header = (part, name) =>
  part?.headers?.find((h) => h.name.toLowerCase() === name.toLowerCase())
    ?.value || '';
export const address = (value) =>
  (value.match(/<([^<>]+)>/)?.[1] || value).trim();
function summary(thread) {
  const messages = thread.messages || [];
  const last = messages.at(-1) || {},
    p = last.payload;
  const from = header(p, 'From');
  return {
    id: thread.id,
    historyId: thread.historyId,
    subject: header(messages[0]?.payload, 'Subject') || '(No subject)',
    sender: from.split('<')[0].trim().replace(/^"|"$/g, '') || address(from),
    address: address(from),
    date: Number(last.internalDate) || 0,
    snippet: snippetText(thread.snippet || last.snippet || ''),
    people: messages
      .map((m) =>
        ['From', 'To', 'Cc', 'Bcc']
          .map((key) => header(m.payload, key))
          .join(' '),
      )
      .join(' '),
    to: header(p, 'To'),
    labels: [...new Set(messages.flatMap((m) => m.labelIds || []))],
  };
}
export const boxQuery = {
  INBOX: 'in:inbox',
  STARRED: 'is:starred',
  SENT: 'in:sent',
  ARCHIVE: '-in:inbox -in:spam -in:trash -in:drafts -in:sent',
  TRASH: 'in:trash',
  SPAM: 'in:spam',
  ALL: '-in:trash -in:spam',
  DRAFT: 'in:drafts',
};
const headers = ['From', 'To', 'Cc', 'Bcc', 'Subject'];
export async function listPage(
  auth,
  box,
  query = '',
  token = '',
  onRows,
  { signal, limit = 24 } = {},
) {
  const options = {
    maxResults: String(limit),
    fields: 'nextPageToken,threads(id,historyId)',
    ...(token ? { pageToken: token } : {}),
  };
  if (box === 'SEARCH') options.q = gmailQuery(query);
  else if (boxQuery[box]) options.q = boxQuery[box];
  else options.labelIds = box;
  if (['TRASH', 'SPAM', 'SEARCH'].includes(box))
    options.includeSpamTrash = 'true';
  const data = await api(auth, 'threads', { query: options, signal });
  const refs = data.threads || [],
    rows = [];
  for (let start = 0; start < refs.length; start += 5) {
    const batch = await Promise.all(
      refs.slice(start, start + 5).map(async (ref) => {
        const cached = await read('row:' + ref.id);
        if (ref.historyId && cached?.historyId === ref.historyId) return cached;
        try {
          const thread = await api(auth, 'threads/' + ref.id, {
            signal,
            query: [
              ['format', 'metadata'],
              [
                'fields',
                'id,historyId,snippet,messages(id,internalDate,snippet,labelIds,payload/headers)',
              ],
              ...headers.map((h) => ['metadataHeaders', h]),
            ],
          });
          return summary(thread);
        } catch (e) {
          if (e.status !== 404) throw e;
        }
      }),
    );
    rows.push(...batch.filter(Boolean));
    onRows?.(rows.slice());
  }
  const page = { rows, next: data.nextPageToken || '', updated: Date.now() };
  const entries = rows.map((row) => ['row:' + row.id, row]);
  if (!token) entries.push(['page:' + box + ':' + query, page]);
  await save(auth, entries);
  return page;
}
export async function syncInbox(auth) {
  if (!fresh(auth)) return false;
  const run = async () => {
    const profile = await api(auth, 'profile');
    const last = await read('sync');
    if (
      last?.cursor !== profile.historyId ||
      !last?.cursor ||
      !(await read('page:INBOX:'))
    )
      await listPage(auth, 'INBOX');
    await save(auth, [['sync', { cursor: profile.historyId, at: Date.now() }]]);
    return true;
  };
  return globalThis.navigator?.locks
    ? navigator.locks.request('magicmail-inbox-sync', run)
    : run();
}
export async function getThread(auth, id) {
  const thread = await api(auth, 'threads/' + encodeURIComponent(id), {
    query: { format: 'full' },
  });
  const row = summary(thread);
  const messages = [];
  for (const m of thread.messages || []) {
    const payload = m.payload || {};
    const plain = [],
      html = [],
      attachments = [];
    async function visit(p) {
      const type = (p.mimeType || '').toLowerCase(),
        body = p.body || {};
      if (
        p.filename ||
        (body.attachmentId && !['text/plain', 'text/html'].includes(type))
      ) {
        attachments.push({
          name: p.filename || 'Attachment',
          mime: type,
          data: body.data,
          id: body.attachmentId,
          message: m.id,
        });
        return;
      }
      if (p.parts) {
        for (const child of p.parts) await visit(child);
        return;
      }
      if (type !== 'text/plain' && type !== 'text/html') return;
      const encoded =
        body.data ||
        (body.attachmentId
          ? (
              await api(
                auth,
                'messages/' + m.id + '/attachments/' + body.attachmentId,
              )
            ).data
          : '');
      const charset =
        header(p, 'Content-Type').match(/charset=["']?([^\s;"']+)/i)?.[1] ||
        'utf-8';
      let decoder;
      try {
        decoder = new TextDecoder(charset);
      } catch {
        decoder = new TextDecoder();
      }
      (type === 'text/plain' ? plain : html).push(
        decoder.decode(bytes(encoded)),
      );
    }
    await visit(payload);
    // An inert template keeps remote images, scripts and styles out of the document.
    let text = plain.join('\n\n');
    if (!text && html.length) {
      const template = document.createElement('template');
      template.innerHTML = html.join('\n');
      template.content
        .querySelectorAll('style,script,head,template')
        .forEach((el) => el.remove());
      template.content
        .querySelectorAll('br,p,div,tr,li,h1,h2,h3')
        .forEach((el) => el.append('\n'));
      template.content.querySelectorAll('a[href]').forEach((el) => {
        const href = el.getAttribute('href');
        if (/^https?:\/\//i.test(href) && el.textContent.trim() !== href)
          el.append(' (' + href + ')');
      });
      text = template.content.textContent
        .replace(/\n[ \t]+/g, '\n')
        .replace(/\n{3,}/g, '\n\n')
        .trim();
    }
    const from = header(payload, 'From');
    messages.push({
      id: m.id,
      sender: from.split('<')[0].trim().replace(/^"|"$/g, '') || address(from),
      address: address(from),
      replyTo: address(header(payload, 'Reply-To') || from),
      to: header(payload, 'To'),
      cc: header(payload, 'Cc'),
      mid: header(payload, 'Message-ID'),
      refs: header(payload, 'References'),
      subject: header(payload, 'Subject'),
      date: Number(m.internalDate),
      text,
      attachments,
    });
  }
  const detail = { ...row, messages };
  await save(auth, [
    ['row:' + id, row],
    ['detail:' + id, detail],
  ]);
  return detail;
}
