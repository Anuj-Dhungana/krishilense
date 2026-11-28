export default function ChartsLoading() {
  return (
    <main
      className="mx-auto max-w-5xl space-y-6 px-4 py-8"
      role="status"
      aria-busy="true"
    >
      <span className="sr-only">Loading crop charts</span>

      <header className="animate-pulse space-y-3" aria-hidden="true">
        <div className="h-8 w-2/3 rounded-lg bg-slate-200" />
        <div className="h-4 w-1/2 rounded bg-slate-200" />
      </header>

      <section
        className="grid animate-pulse grid-cols-1 gap-4 rounded-2xl border border-slate-200 bg-white p-5 sm:grid-cols-2"
        aria-hidden="true"
      >
        <div className="space-y-2">
          <div className="h-3 w-1/3 rounded bg-slate-200" />
          <div className="h-10 rounded-xl bg-slate-200" />
        </div>
        <div className="space-y-2">
          <div className="h-3 w-1/3 rounded bg-slate-200" />
          <div className="h-10 rounded-xl bg-slate-200" />
        </div>
      </section>

      <section
        className="animate-pulse rounded-2xl border border-slate-200 bg-white p-5"
        aria-hidden="true"
      >
        <div className="flex items-center gap-4">
          <div className="h-14 w-14 rounded-xl bg-slate-200" />
          <div className="flex-1 space-y-2">
            <div className="h-6 w-1/2 rounded bg-slate-200" />
            <div className="h-4 w-1/3 rounded bg-slate-200" />
          </div>
          <div className="hidden h-10 w-32 rounded-xl bg-slate-200 sm:block" />
        </div>
      </section>

      <section
        className="grid animate-pulse grid-cols-1 gap-4 sm:grid-cols-3"
        aria-hidden="true"
      >
        {Array.from({ length: 3 }, (_, index) => (
          <div key={index} className="h-32 rounded-2xl border border-slate-200 bg-white p-5">
            <div className="h-3 w-2/3 rounded bg-slate-200" />
            <div className="mt-5 h-8 w-1/2 rounded bg-slate-200" />
            <div className="mt-3 h-3 w-1/3 rounded bg-slate-200" />
          </div>
        ))}
      </section>

      <section
        className="animate-pulse space-y-5 rounded-2xl border border-slate-200 bg-white p-6"
        aria-hidden="true"
      >
        <div className="flex gap-2 border-b border-slate-100 pb-4">
          <div className="h-9 w-28 rounded-xl bg-slate-200" />
          <div className="h-9 w-28 rounded-xl bg-slate-200" />
        </div>
        <div className="h-72 rounded-xl bg-slate-100">
          <div className="flex h-full items-end gap-3 px-8 pb-6">
            {Array.from({ length: 12 }, (_, index) => (
              <div
                key={index}
                className="flex-1 rounded-t bg-slate-200"
                style={{ height: `${30 + ((index * 17) % 55)}%` }}
              />
            ))}
          </div>
        </div>
      </section>

      <section
        className="grid animate-pulse grid-cols-1 gap-4 sm:grid-cols-2"
        aria-hidden="true"
      >
        {Array.from({ length: 2 }, (_, index) => (
          <div key={index} className="h-32 rounded-2xl border border-slate-200 bg-white p-5">
            <div className="h-4 w-1/2 rounded bg-slate-200" />
            <div className="mt-5 h-6 w-1/3 rounded bg-slate-200" />
            <div className="mt-3 h-3 w-3/4 rounded bg-slate-200" />
          </div>
        ))}
      </section>
    </main>
  );
}
