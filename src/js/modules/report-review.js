import { $, on, put, show, submit, value } from '../core/dom.js';
import { go, registerPageHook } from '../core/router.js';
import { getReportDelivery, onReportDeliveryChange, retryReportDelivery, startNotice, state, uiState } from '../core/state.js';
import { onLanguageChange, t, translatePlace, translateRecipient } from '../services/i18n.js';
import { say } from '../services/speech.js';
import { patioSpotLabel } from './patio-picker.js';

let draft;
let receipt;

export function reportPlaceLabel(place, patioSpot) {
  const spotLabel = place === 'patio' ? patioSpotLabel(patioSpot) : '';
  if (spotLabel) return spotLabel;
  if (place === 'unknown') return t('report_place_unknown');
  if (place === 'private') return t('report_place_private');
  return place ? translatePlace(place) : t('report_place_missing');
}

export function reviewReport(report) {
  draft = report;
  const editor = $('report-review-text');
  editor.value = report.text;
  editor.setCustomValidity('');
  $('report-contact').value = '';
  go('report-review');
}

export function sendStudentReport({ text, place = '', recipient, context, extra }) {
  uiState.lastReport = text;
  state.place = place;
  const { code } = startNotice(text, place, recipient, context, extra);
  receipt = { code, text };
  go('report-receipt', false);
}

function renderReview() {
  show('form-report-review', Boolean(draft));
  show('report-review-empty', !draft);
  if (!draft) return;

  put('report-review-place', reportPlaceLabel(draft.placeChoice ?? draft.place, draft.patioSpot));
  put('report-review-recipient', translateRecipient(draft.recipient));
  put('report-review-context', draft.context || draft.contextLabel || '');
  show('report-review-context-row', Boolean(draft.context || draft.contextLabel));
}

function renderReceipt() {
  const code = receipt?.code;
  const delivery = getReportDelivery(code);
  put('report-receipt-status', delivery ? t(`report_delivery_${delivery}`) : '');
  put('report-receipt-code', code ? t('fb_safe_code', { code }) : '');
  show('report-receipt-details', Boolean(code));
  show('btn-receipt-open-lookup', !code);
  if (delivery !== 'pending' && document.activeElement === $('btn-receipt-retry')) {
    $('report-receipt-status').focus();
  }
  show('btn-receipt-retry', delivery === 'pending');
}

export function initReportReview() {
  registerPageHook('report-review', renderReview);
  registerPageHook('report-receipt', renderReceipt);
  onLanguageChange(() => {
    renderReview();
    renderReceipt();
  });
  onReportDeliveryChange((code) => {
    if (code === receipt?.code && uiState.page === 'report-receipt') renderReceipt();
  });

  const editor = $('report-review-text');
  editor.addEventListener('input', () => editor.setCustomValidity(''));
  submit('form-report-review', () => {
    if (!draft) return;
    const text = value('report-review-text');
    if (!text) {
      editor.setCustomValidity(t('report_review_required'));
      editor.reportValidity();
      return;
    }
    if (text.length > editor.maxLength) {
      editor.setCustomValidity(t('report_text_too_long', { max: editor.maxLength }));
      editor.reportValidity();
      return;
    }
    const contactPreference = value('report-contact');
    const report = {
      ...draft,
      text,
      extra: { ...draft.extra, ...(contactPreference && { contactPreference }) },
    };
    if (text !== draft.text && report.extra?.guidedDetails) {
      const { guidedDetails, ...extra } = report.extra;
      report.extra = extra;
    }
    draft = null;
    editor.value = '';
    $('report-contact').value = '';
    sendStudentReport(report);
  });

  on('btn-speak-for-me', () => say(receipt?.text || ''));
  on('btn-receipt-retry', () => retryReportDelivery(receipt?.code));
  on('btn-receipt-check', () => {
    $('safe-status-code').value = receipt.code;
    go('safe-status');
    $('form-safe-status').requestSubmit();
  });
}
