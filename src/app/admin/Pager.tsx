import Link from "next/link";

/** "‹ Prev  Page 2 of 7  Next ›" for long lists (only shown when there is more than one page). */
export default function Pager({
  page,
  pages,
  href,
}: {
  page: number;
  pages: number;
  href: (page: number) => string;
}) {
  if (pages <= 1) return null;
  const btn = "rounded-lg border border-slate-300 bg-white px-3 py-1 text-sm hover:bg-slate-50";
  return (
    <nav className="flex items-center justify-center gap-2 py-2" aria-label="Pages">
      {page > 1 ? (
        <Link className={btn} href={href(page - 1)}>
          ‹ Prev
        </Link>
      ) : (
        <span className={btn + " opacity-40"}>‹ Prev</span>
      )}
      <span className="text-sm text-slate-600">
        Page {Math.min(page, pages)} of {pages}
      </span>
      {page < pages ? (
        <Link className={btn} href={href(page + 1)}>
          Next ›
        </Link>
      ) : (
        <span className={btn + " opacity-40"}>Next ›</span>
      )}
    </nav>
  );
}
