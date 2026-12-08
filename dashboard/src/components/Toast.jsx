import { useEffect, useState } from 'react';

export default function Toast({ droppedCount, corroboratedNotice, actionNotice }) {
  const [banner, setBanner] = useState(null);

  useEffect(() => {
    if (droppedCount > 0) {
      setBanner({
        tone: 'danger',
        text: `Backpressure: dropped ${droppedCount} alert frames — resynced with engine state.`,
      });
      const t = setTimeout(() => setBanner(null), 3500);
      return () => clearTimeout(t);
    }
  }, [droppedCount]);

  useEffect(() => {
    if (corroboratedNotice) {
      setBanner({
        tone: 'success',
        text: `Alert upgraded to CORROBORATED (${String(corroboratedNotice.source).toUpperCase()}) for ${corroboratedNotice.vesselId}.`,
      });
      const t = setTimeout(() => setBanner(null), 4000);
      return () => clearTimeout(t);
    }
  }, [corroboratedNotice]);

  useEffect(() => {
    if (actionNotice && actionNotice.text) {
      setBanner({ tone: 'info', text: actionNotice.text });
      const t = setTimeout(() => setBanner(null), 3200);
      return () => clearTimeout(t);
    }
  }, [actionNotice]);

  if (!banner) return null;

  const palette =
    banner.tone === 'danger'
      ? { bg: 'rgba(239, 68, 68, 0.92)', border: '#fca5a5' }
      : banner.tone === 'success'
        ? { bg: 'rgba(16, 185, 129, 0.92)', border: '#6ee7b7' }
        : { bg: 'rgba(14, 116, 144, 0.92)', border: '#67e8f9' };

  return (
    <div
      style={{
        background: palette.bg,
        border: `1px solid ${palette.border}`,
        color: '#ffffff',
        padding: '8px 16px',
        borderRadius: '999px',
        fontSize: '12px',
        fontWeight: 600,
        boxShadow: '0 8px 24px rgba(0,0,0,0.45)',
        animation: 'slideUp 0.25s ease-out',
        backdropFilter: 'blur(8px)',
      }}
    >
      {banner.text}
    </div>
  );
}
