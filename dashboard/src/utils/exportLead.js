export function exportLeadPackage(alert) {
  const payload = {
    disclaimer: 'investigative lead — not legal evidence',
    exported_at: new Date().toISOString(),
    system: 'Varuna Real-Time Maritime Surveillance Engine',
    alert,
  };

  const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);

  const safeTs = String(alert.timestamp || Date.now()).replace(/[:.]/g, '-');
  const a = document.createElement('a');
  a.href = url;
  a.download = `varuna-lead-${alert.vessel_id}-${safeTs}.json`;
  document.body.appendChild(a);
  a.click();

  setTimeout(() => {
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  }, 0);
}
