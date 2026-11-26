"use client";
import { useEffect, useRef, useState } from "react";
import Btn from "./Btn";

/** Small centered dialog (closes with Esc or the backdrop). */
function Modal({ open, onClose, title, children }: { open: boolean; onClose: () => void; title: string; children: React.ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    if (open && !d.open) d.showModal();
    if (!open && d.open) d.close();
  }, [open]);
  return (
    <dialog
      ref={ref}
      onClose={onClose}
      onClick={(e) => e.target === ref.current && onClose()}
      className="rounded-xl p-0 w-[min(28rem,calc(100vw-2rem))] backdrop:bg-slate-900/40"
    >
      <div className="p-4 space-y-3">
        <h3 className="font-semibold text-slate-900">{title}</h3>
        {children}
      </div>
    </dialog>
  );
}

/** Reject button: opens a dialog with common reasons (one click) or a custom reason. The reason is required. */
export function RejectButton({
  action,
  hidden,
  reasons,
  label = "Reject",
  small,
}: {
  action: (fd: FormData) => Promise<void>;
  hidden: Record<string, string>;
  reasons: string[];
  label?: string;
  small?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState("");
  const cls = "btn-r" + (small ? " !px-2 !py-1 !text-xs" : "");
  return (
    <>
      <button type="button" className={cls} onClick={() => setOpen(true)}>
        {label}
      </button>
      <Modal open={open} onClose={() => setOpen(false)} title="Reject: choose a reason">
        <form action={action} className="space-y-3" onSubmit={() => setOpen(false)}>
          {Object.entries(hidden).map(([k, v]) => (
            <input key={k} type="hidden" name={k} value={v} />
          ))}
          <div className="flex flex-wrap gap-1.5">
            {reasons.map((r) => (
              <button
                key={r}
                type="button"
                onClick={() => setReason(r)}
                className={
                  "rounded-full border px-2.5 py-1 text-xs " +
                  (reason === r ? "border-red-500 bg-red-50 text-red-700" : "border-slate-300 hover:bg-slate-50")
                }
              >
                {r}
              </button>
            ))}
          </div>
          <input
            name="reason"
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            required
            minLength={2}
            maxLength={200}
            placeholder="Or write your own reason"
            className="inp w-full"
          />
          <p className="text-xs text-slate-500">The blogger sees this reason in the app and in the bot.</p>
          <div className="flex justify-end gap-2">
            <button type="button" className="btn !bg-slate-200 !text-slate-800" onClick={() => setOpen(false)}>
              Cancel
            </button>
            <Btn className="btn-r" disabled={reason.trim().length < 2}>
              Reject
            </Btn>
          </div>
        </form>
      </Modal>
    </>
  );
}

/** Submit button that asks "Are you sure?" first (suspend, delete one log, ...). */
export function ConfirmButton({
  message,
  className = "btn",
  children,
}: {
  message: string;
  className?: string;
  children: React.ReactNode;
}) {
  return (
    <Btn
      className={className}
      onClick={(e) => {
        if (!confirm(message)) e.preventDefault();
      }}
    >
      {children}
    </Btn>
  );
}

/** Bulk delete bar. Checkboxes anywhere on the page join it with form={formId}. Both buttons open a dialog where the admin
 *  must type DELETE. "Delete all" deletes everything the server finds for the current tab + filter (not only this page). */
export function BulkDelete({
  formId,
  action,
  hidden,
  total,
  what,
  note,
}: {
  formId: string;
  action: (fd: FormData) => Promise<void>;
  hidden: Record<string, string>;
  total: number;
  what: string;
  note?: string;
}) {
  const [mode, setMode] = useState<"selected" | "all" | null>(null);
  const [typed, setTyped] = useState("");
  const [picked, setPicked] = useState(0);
  const [onPage, setOnPage] = useState(0);
  const form = useRef<HTMLFormElement>(null);
  const boxes = () => Array.from(document.querySelectorAll<HTMLInputElement>(`input[type=checkbox][form="${formId}"][name="ids"]`));
  useEffect(() => {
    const count = () => {
      const b = boxes();
      setOnPage(b.length);
      setPicked(b.filter((x) => x.checked).length);
    };
    count();
    document.addEventListener("change", count);
    return () => document.removeEventListener("change", count);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [formId, total]);
  const all = (on: boolean) => {
    boxes().forEach((b) => (b.checked = on));
    setPicked(on ? boxes().length : 0);
  };
  return (
    <div className="flex flex-wrap items-center gap-2 text-sm">
      <form id={formId} ref={form} action={action} className="contents">
        {Object.entries(hidden).map(([k, v]) => (
          <input key={k} type="hidden" name={k} value={v} />
        ))}
        <input type="hidden" name="mode" value={mode ?? "selected"} />
        <input type="hidden" name="confirm" value={typed} />
      </form>
      <label className="flex items-center gap-1.5">
        <input type="checkbox" onChange={(e) => all(e.target.checked)} checked={picked > 0 && picked === onPage} /> Select page
      </label>
      <button type="button" className="btn-r !px-2 !py-1 !text-xs" disabled={!picked} onClick={() => setMode("selected")}>
        Delete selected ({picked})
      </button>
      <button type="button" className="btn-r !px-2 !py-1 !text-xs" disabled={!total} onClick={() => setMode("all")}>
        Delete all ({total})
      </button>
      <Modal open={!!mode} onClose={() => { setMode(null); setTyped(""); }} title="Delete permanently?">
        <p className="text-sm">
          {mode === "all" ? `All ${total} ${what}` : `${picked} selected ${what}`} will be <b>permanently deleted</b>. This cannot be undone.
        </p>
        {note && <p className="text-xs text-slate-600">{note}</p>}
        <label className="block text-sm">
          Type <b>DELETE</b> to confirm
          <input value={typed} onChange={(e) => setTyped(e.target.value)} className="inp w-full mt-1" autoFocus />
        </label>
        <div className="flex justify-end gap-2">
          <button type="button" className="btn !bg-slate-200 !text-slate-800" onClick={() => { setMode(null); setTyped(""); }}>
            Cancel
          </button>
          <button
            type="button"
            className="btn-r"
            disabled={typed !== "DELETE"}
            onClick={() => {
              form.current?.requestSubmit();
              setMode(null);
              setTyped("");
            }}
          >
            Delete
          </button>
        </div>
      </Modal>
    </div>
  );
}

/** Checkbox that belongs to a BulkDelete form (works inside any layout, no nested forms). */
export const PickBox = ({ formId, value }: { formId: string; value: string }) => (
  <input type="checkbox" form={formId} name="ids" value={value} aria-label="Select" className="h-4 w-4" />
);
