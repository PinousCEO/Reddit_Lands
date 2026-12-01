import { useEffect, useState } from 'react';

/** Asset picture rendered by the engine from the real model. */
export const Thumb = ({ assetId, size = 96 }: { assetId: string; size?: number }) => {
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    let cancelled = false;
    const tryRender = (): void => {
      if (cancelled) return;
      const next = window.__engine?.thumbnail(assetId, Math.max(112, size)) ?? null;
      if (next) setUrl(next);
      else requestAnimationFrame(tryRender);
    };
    tryRender();
    return () => {
      cancelled = true;
    };
  }, [assetId, size]);
  return <span className="thumb" style={{ width: size, height: size }}>{url && <img src={url} alt="" draggable={false} />}</span>;
};
