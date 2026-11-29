import { $, on, put, show, submit, value } from '../core/dom.js';
import { getReportDelivery, onReportDeliveryChange, retryReportDelivery } from '../core/state.js';
import { onLanguageChange, t } from '../services/i18n.js';

const STATUS_KEYS = {
  sending: 'report_delivery_sending',
  pending: 'report_delivery_pending',
  received: 'report_delivery_received',
};

export function initSafeStatus() {
  let activeLookup;

  function render() {
    if (!activeLookup?.key) return;
    const { code, key, status, retry } = activeLookup;
    const message = status ? t('safe_result_normal', { id: code, status: t(key) }) : t(key);
    put('safe-status-result', message);
    show('safe-status-result');
    if (!retry && document.activeElement === $('safe-status-retry')) {
      $('safe-status-result')?.focus();
    }
    show('safe-status-retry', retry);
  }

  function display(lookup, key, status, retry = false) {
    if (lookup !== activeLookup) return;
    Object.assign(lookup, { key, status, retry });
    render();
  }

  function displayDelivery(lookup, delivery) {
    display(lookup, STATUS_KEYS[delivery], delivery, delivery === 'pending');
  }

  submit('form-safe-status', async () => {
    const code = value('safe-status-code').toUpperCase();
    const lookup = { code };
    activeLookup = lookup;
    if (!/^SAFE-[A-Z0-9]{3,12}$/.test(code)) {
      display(lookup, 'safe_err_format');
      return;
    }

    const delivery = getReportDelivery(code);
    if (delivery === 'sending' || delivery === 'pending') {
      displayDelivery(lookup, delivery);
      return;
    }

    display(lookup, 'safe_lookup_loading');
    let fallback = 'safe_lookup_unavailable';
    try {
      const response = await fetch('/api/reports?id=' + encodeURIComponent(code), {
        headers: { Accept: 'application/json' },
        signal: globalThis.AbortSignal?.timeout?.(12000),
      });
      if (response.ok) {
        const report = await response.json();
        if (report?.id === code) {
          const key = report.reviewedAt
            ? report.status === 'resuelto' ? 'safe_lookup_resolved' : 'safe_lookup_reviewed'
            : 'report_delivery_received';
          display(lookup, key, 'received');
          return;
        }
      } else if (response.status === 404) {
        fallback = 'safe_lookup_not_found';
      }
    } catch {
      // The server could not confirm the current status.
    }

    if (delivery === 'received') {
      display(lookup, 'safe_lookup_previously_received', 'received');
    } else {
      display(lookup, fallback);
    }
  });

  on('safe-status-retry', () => {
    if (activeLookup?.retry) retryReportDelivery(activeLookup.code);
  });
  onReportDeliveryChange((code, delivery) => {
    if (activeLookup?.code === code && delivery) displayDelivery(activeLookup, delivery);
  });
  onLanguageChange(render);
}
