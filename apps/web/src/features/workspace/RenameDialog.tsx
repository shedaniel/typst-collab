import { useEffect, useState } from "react";
import { Dialog } from "~/ui/Dialog";
import { performRename, renameRequest } from "~/features/editor/lsp/features";

export function RenameDialog() {
  const [word, setWord] = useState<string | null>(null);
  const [value, setValue] = useState("");
  useEffect(() => {
    renameRequest.open = (w) => { setWord(w); setValue(w); };
    return () => { renameRequest.open = null; };
  }, []);
  const close = () => setWord(null);
  const submit = (e: React.FormEvent) => { e.preventDefault(); const v = value.trim(); close(); if (v && v !== word) void performRename(v); };
  return (
    <Dialog open={word !== null} onClose={close} title="Rename symbol" width={420} description="Every use in the project is updated, across files."
      footer={<><button type="button" className="btn" onClick={close}>Cancel</button><button type="submit" form="rename-form" className="btn btn--primary">Rename</button></>}>
      <form id="rename-form" onSubmit={submit}>
        <label className="field">
          <span className="field__label">New name for <code>{word}</code></span>
          <input className="input" value={value} onChange={(e) => setValue(e.target.value)} autoFocus onFocus={(e) => e.target.select()} spellCheck={false} />
        </label>
      </form>
    </Dialog>
  );
}
