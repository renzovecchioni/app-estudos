/** `@` no começo de uma palavra, como `_MENTION_TOKEN` da API (o de um e-mail não conta). */
const TOKEN = /(?:^|[^\wÀ-ÿ@])@(\w*)$/;

/** A menção que está sendo escrita logo antes do cursor: onde começa o `@` e o que já foi digitado. */
export function mentionAt(text: string, cursor: number): { start: number; prefix: string } | null {
  const match = TOKEN.exec(text.slice(0, cursor));
  return match ? { start: cursor - match[1].length - 1, prefix: match[1].toLowerCase() } : null;
}

/** Troca a palavra sob o cursor por `@username` e um espaço. */
export function insertMention(text: string, cursor: number, username: string): { text: string; cursor: number } {
  const start = mentionAt(text, cursor)?.start ?? cursor;
  const before = `${text.slice(0, start)}@${username} `;
  const after = text.slice(cursor).replace(/^\w+/, "").replace(/^ /, "");
  return { text: before + after, cursor: before.length };
}
