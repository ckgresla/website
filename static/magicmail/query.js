// Gmail has sender and recipient operators. A person chip searches either role.
export function gmailQuery(query) {
  const tokens = query.match(/(?:[^\s"]+|"[^"]*")+/g) || [];
  const rawSyntax = /[{}()]|(?:^|\s)(?:OR|AROUND)(?:\s|$)/.test(query);
  return tokens
    .map((token) => {
      const who = token.match(/^(-?)(?:person|email|name):(.+)$/i);
      if (who)
        return (
          who[1] +
          '{' +
          ['from', 'to', 'cc', 'bcc']
            .map((field) => field + ':' + who[2])
            .join(' ') +
          '}'
        );
      if (
        !rawSyntax &&
        !token.includes(':') &&
        !token.startsWith('-') &&
        token !== '*'
      ) {
        return (
          '{' +
          [
            token,
            ...['from', 'to', 'cc', 'bcc', 'filename'].map(
              (field) => field + ':' + token,
            ),
          ].join(' ') +
          '}'
        );
      }
      return token.replace(/^(-?)attachment:/i, '$1filename:');
    })
    .join(' ');
}
export function snippetText(text = '') {
  const named = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };
  return text.replace(
    /&(#x[\da-f]+|#\d+|amp|lt|gt|quot|apos|nbsp);/gi,
    (raw, key) => {
      if (!key.startsWith('#')) return named[key.toLowerCase()];
      const n =
        key[1].toLowerCase() === 'x'
          ? parseInt(key.slice(2), 16)
          : Number(key.slice(1));
      return n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : raw;
    },
  );
}
