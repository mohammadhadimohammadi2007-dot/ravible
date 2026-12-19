export default function AppPageLoading() {
  return (
    <div role="status" aria-label="Loading page" className="space-y-6 py-2">
      <div aria-hidden className="h-9 w-40 rounded-lg bg-white/[0.06]" />
      <div aria-hidden className="grid grid-cols-2 gap-4 sm:grid-cols-3 lg:grid-cols-4">
        {Array.from({ length: 4 }, (_, index) => (
          <div key={index} className="aspect-square rounded-xl bg-white/[0.04]" />
        ))}
      </div>
    </div>
  );
}
