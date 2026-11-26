"use client";
import { useEffect } from "react";

// Any page outside the admin panel that fails to load: a maintenance message instead of technical details.
export default function AppError({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  useEffect(() => console.error(error), [error]);
  useEffect(() => {
    const id = setInterval(() => reset(), 15_000); // comes back by itself once the problem is fixed
    return () => clearInterval(id);
  }, [reset]);
  return (
    <main className="min-h-[60vh] grid place-items-center p-6 text-center">
      <div className="max-w-sm space-y-3">
        <div className="text-4xl">🛠</div>
        <p>
          Our development team is working on it. The system is temporarily under maintenance. Please try again shortly.
        </p>
        <button className="btn" onClick={() => reset()}>
          Try again
        </button>
        {error.digest && <p className="text-xs text-slate-400">Code: {error.digest}</p>}
      </div>
    </main>
  );
}
