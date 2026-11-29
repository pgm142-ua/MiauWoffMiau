/**
 * Módulo de Feedback Emocional (4 caras), plan de apoyo personalizado y exportación.
 */

import { $, all, on, put, show } from '../core/dom.js';
import { getReportDelivery, onReportDeliveryChange, state, uiState } from '../core/state.js';
import { go } from '../core/router.js';
import {
  onLanguageChange,
  t,
  translateCause,
  translateFeeling,
  translatePlace,
} from '../services/i18n.js';
import { message, say, sayWithGuide } from '../services/speech.js';

let selectedEmotionButton = null;

function renderExplanation(button, speak = false) {
  if (!button) return;
  const label = button.querySelector('.emotion-label')?.innerText.replace(/^\d+\.\s*/, '') || '';
  const fallbackReport = [
    translateFeeling(state.feeling),
    translateCause(state.cause),
    state.place && translatePlace(state.place),
  ]
    .filter(Boolean)
    .join(' · ');

  put('explanation-emotion-title', t('fb_plan_title'));
  if (uiState.lastSafeCode) {
    const delivery = getReportDelivery(uiState.lastSafeCode);
    const codeText = t('fb_safe_code', { code: uiState.lastSafeCode });
    put('explanation-safe-code', delivery ? `${codeText} · ${t('report_delivery_' + delivery)}` : codeText);
    show('explanation-safe-code', true);
  } else {
    put('explanation-safe-code', '');
    show('explanation-safe-code', false);
  }
  put('explanation-emotion-meaning', t('fb_meaning', { emotion: label }));
  put('explanation-summary', t('report_feedback_summary', { report: uiState.lastReport || fallbackReport }));
  put('explanation-plan', t('report_feedback_plan'));
  put('explanation-resources', t('fb_resources'));

  show('full-explanation-panel', true);
  if (speak) sayWithGuide(t('fb_plan_title'));
}

export function selectFeedbackEmotion(card) {
  if (!card) return;
  selectedEmotionButton = card;
  const radio = card.querySelector('.emotion-radio');
  if (radio && !radio.checked) radio.checked = true;
  all('[data-emotion]').forEach((el) => el.classList.toggle('sel', el === card));
  renderExplanation(card, true);
}

function reportText() {
  return [
    'explanation-safe-code',
    'explanation-emotion-meaning',
    'explanation-summary',
    'explanation-plan',
    'explanation-resources',
  ]
    .map((id) => $(id)?.textContent?.trim() || '')
    .filter(Boolean)
    .join('\n');
}

export function initFeedback() {
  onReportDeliveryChange((code) => {
    if (code === uiState.lastSafeCode && uiState.page === 'feedback') {
      renderExplanation(selectedEmotionButton);
    }
  });
  all('.emotion-radio').forEach((input) => {
    input.addEventListener('change', () => {
      if (input.checked) {
        selectFeedbackEmotion(input.closest('[data-emotion]'));
      }
    });
  });

  on('btn-read-explanation', () => say(reportText()));

  on('btn-copy-report', async () => {
    try {
      await navigator.clipboard.writeText(reportText());
      message(t('fb_copied_toast'));
    } catch {
      message(t('fb_copy_fallback'));
    }
  });

  on('btn-print-report', () => window.print());
  on('btn-restart', () => go('home'));

  onLanguageChange(() => {
    if (
      selectedEmotionButton &&
      $('full-explanation-panel') &&
      !$('full-explanation-panel').classList.contains('hidden')
    ) {
      renderExplanation(selectedEmotionButton, false);
    }
  });
}
