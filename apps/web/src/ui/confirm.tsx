import { create } from "zustand";
import { Dialog } from "./Dialog";

interface ConfirmRequest {
  title: string;
  message: string;
  confirmLabel: string;
  danger?: boolean;
  resolve(ok: boolean): void;
}

const useConfirm = create<{ req: ConfirmRequest | null }>(() => ({ req: null }));

export function confirmDialog(opts: Omit<ConfirmRequest, "resolve" | "confirmLabel"> & { confirmLabel?: string }): Promise<boolean> {
  return new Promise((resolve) => {
    useConfirm.setState({ req: { confirmLabel: "Confirm", ...opts, resolve } });
  });
}

export function ConfirmHost() {
  const req = useConfirm((s) => s.req);
  const done = (ok: boolean) => { req?.resolve(ok); useConfirm.setState({ req: null }); };
  return (
    <Dialog
      open={!!req}
      onClose={() => done(false)}
      title={req?.title ?? ""}
      width={420}
      footer={
        <>
          <button type="button" className="btn" onClick={() => done(false)}>Cancel</button>
          <button type="button" className={`btn ${req?.danger ? "btn--danger" : "btn--primary"}`} onClick={() => done(true)} autoFocus>{req?.confirmLabel}</button>
        </>
      }
    >
      <p className="dialog__text">{req?.message}</p>
    </Dialog>
  );
}
