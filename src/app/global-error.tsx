"use client";

// Last safety net (the root layout itself failed): plain maintenance page, no technical details.
export default function GlobalError({ reset }: { error: Error & { digest?: string }; reset: () => void }) {
  return (
    <html lang="en">
      <body style={{ fontFamily: "system-ui,sans-serif", display: "grid", placeItems: "center", minHeight: "100vh", margin: 0, padding: 24, textAlign: "center" }}>
        <div style={{ maxWidth: 360 }}>
          <div style={{ fontSize: 40 }}>🛠</div>
          <p>Our development team is working on it. The system is temporarily under maintenance. Please try again shortly.</p>
          <button onClick={() => reset()} style={{ padding: "8px 16px", borderRadius: 8, border: 0, background: "#1e293b", color: "#fff" }}>
            Try again
          </button>
        </div>
      </body>
    </html>
  );
}
