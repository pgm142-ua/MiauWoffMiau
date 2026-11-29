import { put, show, submit, value } from '../core/dom.js';
import { inbox } from '../core/state.js';
import { t } from '../services/i18n.js';

export function initSafeStatus() {
  submit('form-safe-status', async () => {
    const code = value('safe-status-code').trim().toUpperCase();
    if (!/^SAFE-[A-Z0-9]{3,8}$/.test(code)) {
      put('safe-status-result', t('safe_err_format'));
      show('safe-status-result', true);
      return;
    }

    let result = null;
    try {
      const response = await fetch('/api/reports?id=' + encodeURIComponent(code), {
        headers: { Accept: 'application/json' },
      });
      if (response.ok) result = await response.json();
    } catch {
      result = null;
    }

    const local = inbox.find((item) => item.id === code);
    const report =
      result ||
      (local
        ? {
            id: local.id,
            status: local.status,
            priority: local.priority,
            date: local.date,
          }
        : null);

    if (!report) {
      put('safe-status-result', t('safe_err_not_found'));
    } else {
      const statusKeys = {
        pendiente: 'safe_status_pending',
        seguimiento: 'safe_status_tracking',
        resuelto: 'safe_status_resolved',
      };
      const statusLabel = t(statusKeys[report.status] || 'safe_status_pending');
      put(
        'safe-status-result',
        t(report.priority === 'critica' ? 'safe_result_critical' : 'safe_result_normal', {
          id: report.id,
          status: statusLabel,
        })
      );
    }
    show('safe-status-result', true);
  });
}
