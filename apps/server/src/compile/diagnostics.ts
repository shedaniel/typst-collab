import type { Diagnostic } from "@typst-collab/shared";

const ANSI = /\u001b\[[0-9;]*m/g;
const HEADER = /^(error|warning): (.*)$/;
const LOCATION = /^\s*┌─ (.+):(\d+):(\d+)\s*$/;
const SOURCE_LINE = /^\s*\d+ │ ?(.*)$/;
const CARET_LINE = /^\s*│ ?( *)(\^+)(?:\s.*)?$/;
const NOTE = /^\s*= (\w+): (.*)$/;
const TRACE = /^ {2}(while .+)$/;
const ASCII_ONLY = /^[\x20-\x7e]*$/;

/**
 * Parse `typst compile --diagnostic-format human` output into diagnostics. Lines that are not part of a
 * diagnostic (download progress, blank lines, code excerpts of stack traces) are ignored.
 *
 * Typst 0.15 prints 0-based columns in the header (`main.typ:4:4`); the caret line under the excerpt is used to
 * detect 1-based output (older/newer versions) whenever the excerpt is plain ASCII. Columns count code points.
 */
export function parseDiagnostics(output: string): Diagnostic[] {
  const diagnostics: Diagnostic[] = [];
  let cur: Diagnostic | null = null;
  let located = false;
  let inMessage = false;
  let rawCol = 0;
  let sourceLine = "";

  const flush = () => {
    if (cur) diagnostics.push(cur);
    cur = null;
  };

  for (const line of output.replace(ANSI, "").split(/\r\n|\n|\r/)) {
    const header = HEADER.exec(line);
    if (header) {
      flush();
      cur = { file: null, line: 1, column: 1, severity: header[1] as Diagnostic["severity"], message: header[2]! };
      located = false;
      inMessage = true;
      continue;
    }
    if (!cur) continue;

    const loc = LOCATION.exec(line);
    if (loc && !located) {
      located = true;
      inMessage = false;
      cur.file = loc[1]!;
      cur.line = Number(loc[2]);
      rawCol = Number(loc[3]);
      cur.column = rawCol + 1; // adjusted below if the caret line proves the header is already 1-based
      continue;
    }
    if (inMessage) {
      if (line.trim() === "") inMessage = false;
      else cur.message += `\n${line.trim()}`;
      continue;
    }

    const src = SOURCE_LINE.exec(line);
    if (src) {
      sourceLine = src[1]!;
      continue;
    }
    const caret = CARET_LINE.exec(line);
    if (caret && located && cur.endLine === undefined) {
      const start = caret[1]!.length;
      const end = start + caret[2]!.length;
      if (ASCII_ONLY.test(sourceLine.slice(0, end))) {
        if (rawCol === start + 1) cur.column = rawCol;
        cur.endLine = cur.line;
        cur.endColumn = cur.column + (end - start);
      }
      continue;
    }
    const note = NOTE.exec(line);
    if (note) {
      (cur.hints ??= []).push(note[1] === "hint" ? note[2]! : `${note[1]}: ${note[2]}`);
      continue;
    }
    const trace = TRACE.exec(line);
    if (trace) (cur.hints ??= []).push(trace[1]!);
  }
  flush();
  return diagnostics;
}
