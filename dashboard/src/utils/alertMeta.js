export const ALERT_META = {
  geofence_breach: { label: 'Geofence Breach', color: '#fb7185', bg: 'rgba(251, 113, 133, 0.14)' },
  suspected_dark_transit: { label: 'Dark Transit', color: '#f59e0b', bg: 'rgba(245, 158, 11, 0.14)' },
  suspected_illegal_fishing: { label: 'Loitering / Poaching', color: '#c084fc', bg: 'rgba(192, 132, 252, 0.14)' },
  identity_conflict: { label: 'Identity Conflict', color: '#ef4444', bg: 'rgba(239, 68, 68, 0.16)' },
  unresolved_dark_vessel: { label: 'Unresolved Dark', color: '#94a3b8', bg: 'rgba(148, 163, 184, 0.14)' },
  IDENTITY_FRAUD: { label: 'Identity Fraud', color: '#ef4444', bg: 'rgba(239, 68, 68, 0.16)' },
  SUSPECTED_ILLEGAL_FISHING: { label: 'Suspected Poaching', color: '#c084fc', bg: 'rgba(192, 132, 252, 0.14)' },
  DISTRESS: { label: 'Vessel Distress', color: '#38bdf8', bg: 'rgba(56, 189, 248, 0.14)' },
};

export function getAlertMeta(type) {
  return (
    ALERT_META[type] || {
      label: String(type || 'Alert').replace(/_/g, ' '),
      color: '#38bdf8',
      bg: 'rgba(56, 189, 248, 0.14)',
    }
  );
}
