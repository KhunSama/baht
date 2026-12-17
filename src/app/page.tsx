// Temporary Phase 0 landing page. It only proves that the theme, fonts
// (including Thai) and Tailwind work. It shows no financial data.
export default function Home() {
  return (
    <main className="flex flex-1 items-center justify-center px-4 py-16">
      <section className="w-full max-w-sm rounded-card border border-border bg-surface p-8 text-center shadow-sm">
        <div
          aria-hidden="true"
          className="mx-auto mb-6 flex h-14 w-14 items-center justify-center rounded-2xl bg-primary-soft text-2xl font-semibold text-primary"
        >
          ฿
        </div>
        <h1 className="text-3xl font-semibold tracking-tight">Baht</h1>
        <p className="mt-2 text-muted">Your money, one message away.</p>
        <p className="mt-1 text-sm text-muted">เงินของคุณ แค่ส่งข้อความเดียว</p>
        <p className="mt-6 inline-flex items-center rounded-full bg-primary-soft px-3 py-1 text-xs font-medium text-primary">
          Phase 3 · Chat tracking ready
        </p>
      </section>
    </main>
  );
}
