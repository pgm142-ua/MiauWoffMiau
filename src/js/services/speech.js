/**
 * Servicios de accesibilidad por voz (TTS/STT) y notificaciones visuales (toast / barra sorda).
 */

import { $, on, put, show, value, visible } from '../core/dom.js';
import { getLocale, t } from './i18n.js';

let toastTimer = null;
let recognitionInstance = null;
let activeUtterance = null;
let speaking = false;
const speechListeners = new Set();

function setSpeaking(next) {
  if (speaking === next) return;
  speaking = next;
  speechListeners.forEach((fn) => fn(speaking));
}

export function isSpeaking() {
  return speaking;
}

export function onSpeechStateChange(listener) {
  if (typeof listener === 'function') {
    speechListeners.add(listener);
  }
  return () => speechListeners.delete(listener);
}

export function stopSpeaking() {
  activeUtterance = null;
  window.speechSynthesis?.cancel();
  setSpeaking(false);
}

export function message(text) {
  put('toast', text);
  show('toast', true);
  if ($('gear-deaf-mode')?.checked) {
    put('visual-alert-strip', '🔔 ' + text);
    show('visual-alert-strip', true);
  }
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    show('toast', false);
    show('visual-alert-strip', false);
  }, 3600);
}

export function sayWithGuide(text) {
  if ($('gear-voice-guide')?.checked && !$('gear-deaf-mode')?.checked &&
      !visible($('safe-exit-screen'))) say(text);
}

export function say(text) {
  if (!text || $('help-screen')?.open) return;
  if ($('gear-deaf-mode')?.checked) {
    message(text);
    return;
  }
  if (!window.speechSynthesis) {
    message(text);
    return;
  }
  const utterance = new SpeechSynthesisUtterance(text);
  utterance.lang = getLocale();
  utterance.rate = Number(value('gear-speech-rate') || 1);
  const finish = () => {
    if (activeUtterance !== utterance) return;
    activeUtterance = null;
    setSpeaking(false);
  };
  utterance.onend = finish;
  utterance.onerror = finish;
  activeUtterance = utterance;
  window.speechSynthesis.cancel();
  setSpeaking(true);
  window.speechSynthesis.speak(utterance);
}

export function abortSpeechRecognition() {
  recognitionInstance?.abort();
}

function getButtonLabelElement(btn) {
  const span = btn.querySelector('span[data-i18n], span:not([aria-hidden="true"])');
  return span || btn;
}

function setChatMicVisual(active) {
  const micBtn = $('btn-chat-mic');
  if (micBtn) {
    micBtn.classList.toggle('rec', active);
    micBtn.setAttribute('aria-pressed', String(active));
  }
  $('chat-composer-field')?.classList.toggle('rec', active);
}

export function initSpeechRecognition() {
  const Recognition = window.SpeechRecognition || window.webkitSpeechRecognition;
  const micMap = {
    'btn-mic-step0': ['input-voice-answer', 'mic_sample_step0'],
    'btn-mic-dis-detail': ['input-dis-detail', 'mic_sample_dis_detail'],
    'btn-voice-adapted': ['adapted-note', 'mic_sample_adapted'],
    'btn-chat-mic': ['chat-input', 'mic_sample_chat'],
    'btn-voice-q': ['q-situation-text', 'mic_sample_q'],
    'btn-voice-diary': ['diary-desc', 'mic_sample_diary'],
    'btn-voice-daily-story': ['daily-story-input', 'mic_sample_daily_story'],
  };

  Object.entries(micMap).forEach(([btnId, [inputId, sampleKey]]) => {
    on(btnId, () => {
      const btn = $(btnId);
      if (!btn) return;
      const isChatMic = btnId === 'btn-chat-mic';
      const labelEl = getButtonLabelElement(btn);
      const origText = labelEl.textContent;
      const restoreLabel = () => {
        const key = labelEl.dataset?.i18n;
        labelEl.textContent = key ? t(key) : origText;
        if (isChatMic) setChatMicVisual(false);
      };
      labelEl.textContent = t('mic_listening');
      if (isChatMic) setChatMicVisual(true);

      const applyTranscript = (text, autoSendChat = false) => {
        restoreLabel();
        const inputEl = $(inputId);
        if (inputEl) {
          inputEl.value = text;
          inputEl.focus();
        }
        if (isChatMic && autoSendChat) {
          $('form-chat')?.requestSubmit();
        } else {
          message(t('mic_captured', { text }));
        }
      };

      if (Recognition) {
        try {
          recognitionInstance?.abort();
          recognitionInstance = new Recognition();
          recognitionInstance.lang = getLocale();
          recognitionInstance.onresult = (e) => applyTranscript(e.results[0][0].transcript, true);
          recognitionInstance.onerror = () => setTimeout(() => applyTranscript(t(sampleKey), true), 900);
          recognitionInstance.onend = restoreLabel;
          recognitionInstance.start();
        } catch {
          setTimeout(() => applyTranscript(t(sampleKey), true), 900);
        }
      } else {
        setTimeout(() => applyTranscript(t(sampleKey), true), 900);
      }
    });
  });
}
