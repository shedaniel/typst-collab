import { Fragment, type ReactNode } from "react";

const TOKEN = /(\*\*[^*\n]+\*\*|`[^`\n]+`|\[[^\]\n]+\]\((?:https?:\/\/|mailto:)[^\s)]+\)|https?:\/\/[^\s<>()]+[^\s<>().,;:!?'"])/g;

/** Light markdown for thread messages: **bold**, `code`, [links](https://…) and bare URLs. Never renders HTML. */
export function Markdown({ text }: { text: string }) {
  return <>{text.split("\n").map((line, i) => <Fragment key={i}>{i > 0 && <br />}{inline(line)}</Fragment>)}</>;
}

function inline(line: string): ReactNode[] {
  const out: ReactNode[] = [];
  let last = 0;
  for (const m of line.matchAll(TOKEN)) {
    const tok = m[0];
    if (m.index > last) out.push(line.slice(last, m.index));
    if (tok.startsWith("**")) out.push(<strong key={m.index}>{tok.slice(2, -2)}</strong>);
    else if (tok.startsWith("`")) out.push(<code key={m.index}>{tok.slice(1, -1)}</code>);
    else if (tok.startsWith("[")) {
      const close = tok.indexOf("](");
      out.push(<a key={m.index} href={tok.slice(close + 2, -1)} target="_blank" rel="noreferrer noopener">{tok.slice(1, close)}</a>);
    } else out.push(<a key={m.index} href={tok} target="_blank" rel="noreferrer noopener">{tok}</a>);
    last = m.index + tok.length;
  }
  if (last < line.length) out.push(line.slice(last));
  return out;
}

/** The same light markdown with the markers stripped (one-line previews). */
export const plainText = (text: string) =>
  text.replace(/\*\*([^*\n]+)\*\*/g, "$1").replace(/`([^`\n]+)`/g, "$1").replace(/\[([^\]\n]+)\]\([^)\s]+\)/g, "$1");
