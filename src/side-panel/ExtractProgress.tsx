import { useEffect, useState } from 'react';

// The backend sends no progress while the model reads the files, so after the upload (real progress, first 30%) the bar
// creeps toward 95% and only completes when the request ends.
export function ExtractProgress({ uploaded, done }: { uploaded: number; done: boolean }) {
  const [elapsed, setElapsed] = useState(0);
  const uploading = uploaded < 1;
  useEffect(() => {
    if (uploading) return;
    const start = Date.now();
    const timer = setInterval(() => setElapsed(Date.now() - start), 500);
    return () => clearInterval(timer);
  }, [uploading]);
  const percent = done ? 100 : uploading ? uploaded * 30 : 30 + 65 * (1 - Math.exp(-elapsed / 40_000));
  return (
    <div
      className="flex flex-col gap-1"
      role="progressbar"
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={Math.round(percent)}>
      <div className="h-1.5 overflow-hidden rounded-full bg-nb-border/60">
        <div
          className="h-full rounded-full bg-nb-accent transition-[width] duration-500"
          style={{ width: `${percent}%` }}
        />
      </div>
      <p className="text-[11px] text-nb-fg/70">
        {done ? 'Done' : uploading ? 'Uploading files…' : 'Reading documents…'} {Math.round(percent)}%
      </p>
    </div>
  );
}
