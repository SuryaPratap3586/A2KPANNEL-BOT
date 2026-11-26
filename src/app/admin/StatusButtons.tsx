import Btn from "./Btn";
import { ConfirmButton } from "./Confirm";

// Status badge + small Activate / Suspend buttons for an agent or blogger (super admin).
// Suspending only changes the status: all records, videos, earnings and payments stay; activating gives access back.
// "Remove" is the old DELETED status (hidden from the lists, data kept); it asks first.
export default function StatusButtons({
  id,
  status,
  action,
  who,
}: {
  id: string;
  status: string;
  action: (fd: FormData) => Promise<void>;
  who: string;
}) {
  const small = "!px-2 !py-0.5 !text-xs";
  const form = (s: string, btn: React.ReactNode) => (
    <form action={action}>
      <input type="hidden" name="id" value={id} />
      <input type="hidden" name="status" value={s} />
      {btn}
    </form>
  );
  return (
    <div className="flex flex-wrap items-center gap-1">
      <span
        className={
          "rounded-full px-2 py-0.5 text-xs font-semibold " +
          (status === "ACTIVE" ? "bg-green-100 text-green-800" : "bg-red-100 text-red-800")
        }
      >
        {status === "ACTIVE" ? "Active" : status === "SUSPENDED" ? "Suspended" : status}
      </span>
      {status === "ACTIVE"
        ? form(
            "SUSPENDED",
            <ConfirmButton className={"btn-r " + small} message={`Suspend ${who}? They cannot use the bot or the app until you activate them again. No data is deleted.`}>
              Suspend
            </ConfirmButton>,
          )
        : form("ACTIVE", <Btn className={"btn-g " + small}>Activate</Btn>)}
      {form(
        "DELETED",
        <ConfirmButton
          className={"text-xs text-slate-500 underline hover:text-red-700"}
          message={`Remove ${who} from the list? This blocks the account like a suspension and hides it. Records are kept.`}
        >
          Remove
        </ConfirmButton>,
      )}
    </div>
  );
}
