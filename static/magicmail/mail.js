import { base64, address } from './gmail.js';
export const bindings = {
  search: 'Mod+k',
  compose: 'n',
  next: 'j',
  previous: 'k',
  reply: 'r',
  replyAll: 'a',
  forward: 'f',
  star: 's',
  archive: 'e',
  trash: 'Delete',
  unread: 'u',
  settings: ',',
  later: 'l',
};
export const titles = {
  search: 'Search',
  compose: 'New message',
  next: 'Next thread',
  previous: 'Previous thread',
  reply: 'Reply',
  replyAll: 'Reply all',
  forward: 'Forward',
  star: 'Star',
  archive: 'Archive',
  trash: 'Trash',
  unread: 'Mark unread',
  settings: 'Settings',
  later: 'Read later',
};
export const labels = {
  INBOX: 'Inbox',
  STARRED: 'Starred',
  LATER: 'Later',
  SENT: 'Sent',
  LOCAL: 'Drafts',
  ARCHIVE: 'Archive',
  TRASH: 'Trash',
  ALL: 'All mail',
};
export function chord(event) {
  if (
    event.isComposing ||
    event.altKey ||
    (event.shiftKey && event.key.length > 1)
  )
    return '';
  return (
    (event.ctrlKey || event.metaKey ? 'Mod+' : '') +
    (event.key.length === 1 ? event.key.toLowerCase() : event.key)
  );
}
export function recipients(value) {
  if (/[\r\n]/.test(value))
    throw new Error('An address contains a line break.');
  return value
    .split(/,(?=(?:[^"]*"[^"]*")*[^"]*$)/)
    .map(address)
    .filter(Boolean)
    .map((email) => {
      if (
        !/^[^\s<>,";:@]+@[^\s<>,";:@]+\.[^\s<>,";:@]+$/.test(email) ||
        /[^\x21-\x7e]/.test(email)
      )
        throw new Error('Check this email address: ' + email);
      return email;
    });
}
const encode = (text) => base64(new TextEncoder().encode(text));
const safe = (value) =>
  String(value || '')
    .replace(/[\r\n]/g, ' ')
    .trim();
const fold = (encoded) => encoded.match(/.{1,76}/g)?.join('\r\n') || '';
function encodedSubject(value) {
  const chunks = [];
  let part = '';
  for (const char of safe(value)) {
    if (new TextEncoder().encode(part + char).length > 42) {
      chunks.push(part);
      part = '';
    }
    part += char;
  }
  if (part) chunks.push(part);
  return chunks
    .map((chunk) => '=?UTF-8?B?' + encode(chunk) + '?=')
    .join('\r\n ');
}
export function outgoing(draft, from) {
  const to = recipients(draft.to),
    cc = recipients(draft.cc || ''),
    bcc = recipients(draft.bcc || '');
  if (!(to.length || cc.length || bcc.length))
    throw new Error('Add a recipient before sending.');
  const lines = ['From: ' + recipients(from)[0], 'To: ' + to.join(', ')];
  if (cc.length) lines.push('Cc: ' + cc.join(', '));
  if (bcc.length) lines.push('Bcc: ' + bcc.join(', '));
  lines.push(
    'Subject: ' + encodedSubject(draft.subject),
    'Message-ID: <' + safe(draft.id) + '@magicmail.invalid>',
    'MIME-Version: 1.0',
  );
  if (draft.mid && /^<[^<>\s]+>$/.test(draft.mid))
    lines.push(
      'In-Reply-To: ' + draft.mid,
      'References: ' + safe(draft.refs + ' ' + draft.mid),
    );
  const textPart = [
    'Content-Type: text/plain; charset=UTF-8',
    'Content-Transfer-Encoding: base64',
    '',
    fold(encode(draft.text)),
  ];
  if (draft.files?.length) {
    const boundary = 'magicmail_' + crypto.randomUUID();
    lines.push(
      'Content-Type: multipart/mixed; boundary="' + boundary + '"',
      '',
      '--' + boundary,
      ...textPart,
    );
    for (const file of draft.files) {
      const name = encodeURIComponent(safe(file.name)).replace(
        /['()*]/g,
        (c) => '%' + c.charCodeAt(0).toString(16),
      );
      lines.push(
        '--' + boundary,
        'Content-Type: application/octet-stream',
        "Content-Disposition: attachment; filename*=UTF-8''" + name,
        'Content-Transfer-Encoding: base64',
        '',
        fold(file.data),
      );
    }
    lines.push('--' + boundary + '--');
  } else lines.push(...textPart);
  return {
    raw: encode(lines.join('\r\n'))
      .replace(/\+/g, '-')
      .replace(/\//g, '_')
      .replace(/=+$/, ''),
    ...(draft.threadId ? { threadId: draft.threadId } : {}),
  };
}
export function draftFor(kind, thread, email) {
  const last = thread?.messages?.at(-1);
  const draft = {
    id: crypto.randomUUID(),
    to: '',
    cc: '',
    bcc: '',
    subject: '',
    text: '',
    files: [],
    updated: Date.now(),
  };
  if (!last || kind === 'compose') return draft;
  if (kind === 'forward') {
    draft.subject = 'Fwd: ' + thread.subject;
    draft.text =
      '\n\n---------- Forwarded message ----------\nFrom: ' +
      last.sender +
      ' <' +
      last.address +
      '>\nSubject: ' +
      thread.subject +
      '\n\n' +
      last.text;
    return draft;
  }
  draft.to = last.replyTo || last.address;
  const originalTo = last.to === 'me' ? email : last.to;
  if (draft.to.toLowerCase() === email.toLowerCase()) draft.to = originalTo;
  if (kind === 'replyAll') {
    const excluded = new Set(
      [email, ...recipients(draft.to)].map((x) => x.toLowerCase()),
    );
    draft.cc = [
      ...new Set(
        recipients([originalTo, last.cc].filter(Boolean).join(',')).filter(
          (x) => !excluded.has(x.toLowerCase()),
        ),
      ),
    ].join(', ');
  }
  draft.subject = /^re:/i.test(thread.subject)
    ? thread.subject
    : 'Re: ' + thread.subject;
  Object.assign(draft, {
    threadId: thread.id,
    mid: last.mid || '',
    refs: last.refs || '',
  });
  return draft;
}
