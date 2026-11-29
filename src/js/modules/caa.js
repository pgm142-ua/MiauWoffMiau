/**
 * Módulo del Tablero CAA («Voz Prestada») con pictogramas.
 */

import { $, all, on, put, show } from '../core/dom.js';
import { pages, uiState, words } from '../core/state.js';
import { closeModal, go, openModal, registerPageHook } from '../core/router.js';
import { onLanguageChange, t } from '../services/i18n.js';
import { message, say, stopSpeaking } from '../services/speech.js';
import { mountPatioPicker } from './patio-picker.js';
import { reportPlaceLabel, reviewReport } from './report-review.js';

const TONE_CLASSES = ['tone-y', 'tone-g', 'tone-b', 'tone-o', 'tone-p'];
const SHORT_TONES = new Set(['y', 'g', 'b', 'o', 'p']);
const wordMeta = [];
const REPORT_PLACES = { patio: 'patio', pasillo: 'hallways', clase: 'class' };
let composition;
let nextComposition;
let editIndex = null;
let patioPicker;

function normalizeTone(rawTone, el) {
  if (rawTone) {
    if (SHORT_TONES.has(rawTone)) return `tone-${rawTone}`;
    return rawTone;
  }
  return TONE_CLASSES.find((cls) => el.classList.contains(cls)) || '';
}

function getWordMeta(idOrWord) {
  const btn = all('[data-caa-id], [data-caa]').find(
    (el) => el.dataset.caaId === idOrWord || el.dataset.caa === idOrWord
  );
  if (!btn) return { id: '', word: idOrWord, img: '', tone: '' };

  const id = btn.dataset.caaId || '';
  const word = id ? t('caa_say_' + id) : btn.dataset.caa || idOrWord;
  const img = btn.dataset.caaImg || btn.querySelector('img')?.getAttribute('src') || '';
  const tone = normalizeTone(btn.dataset.caaTone, btn);
  const isPlace = btn.dataset.caaCat?.split(/\s+/).includes('donde');
  return { id, word, img, tone, isPlace };
}

function sentencePlace() {
  const lastPlace = wordMeta.findLast((item) => item.isPlace);
  return REPORT_PLACES[lastPlace?.id] || '';
}

function reportPlaceChoice() {
  return $('caa-place').value || sentencePlace();
}

function syncPatioPicker() {
  const place = sentencePlace();
  $('caa-place').options[0].textContent = place
    ? t('caa_place_from_phrase', { place: reportPlaceLabel(place) })
    : t('report_place_missing');
  const needsMap = !composition && reportPlaceChoice() === 'patio';
  show('caa-patio-picker', needsMap);
  if (!needsMap && !composition) patioPicker.clear();
}

function wordImage(src) {
  const img = document.createElement('img');
  img.src = src;
  img.alt = '';
  return img;
}

function renderPlaceEditor() {
  const options = $('caa-place-replacements');
  show('caa-place-editor', editIndex !== null);
  options.replaceChildren();
  if (editIndex === null) return;

  const sentence = composition?.words || words;
  const metadata = composition?.metadata || wordMeta;
  for (const tile of all('#caa-panel [data-caa-cat~="donde"]')) {
    const replacement = getWordMeta(tile.dataset.caaId);
    const option = document.createElement('button');
    option.type = 'button';
    option.className = 'chip-btn caa-place-option';
    option.id = 'caa-replace-' + replacement.id;
    option.setAttribute('aria-pressed', String(metadata[editIndex]?.id === replacement.id));
    if (replacement.img) option.append(wordImage(replacement.img));
    option.append(tile.querySelector('[data-i18n]').textContent);
    option.addEventListener('click', () => {
      const index = editIndex;
      sentence[index] = replacement.word;
      metadata[index] = replacement;
      editIndex = null;
      drawWords();
      $('caa-place-piece-' + index)?.focus();
    });
    options.append(option);
  }
}

function selectCaaTab(activeCategory) {
  let activeTabId = '';
  all('[data-caa-tab]').forEach((tab) => {
    const isActive = tab.dataset.caaTab === activeCategory;
    tab.classList.toggle('on', isActive);
    tab.setAttribute('aria-selected', String(isActive));
    tab.tabIndex = isActive ? 0 : -1;
    if (isActive && tab.id) activeTabId = tab.id;
  });

  const panel = $('caa-panel');
  if (panel && activeTabId) {
    panel.setAttribute('aria-labelledby', activeTabId);
  }

  all('.caa-tile').forEach((tile) => {
    const cat = tile.dataset.caaCat || '';
    const isVisible =
      activeCategory === 'todos' || cat.split(/\s+/).filter(Boolean).includes(activeCategory);
    tile.classList.toggle('hidden', !isVisible);
  });
}

export function drawWords() {
  const sentence = composition?.words || words;
  const metadata = composition?.metadata || wordMeta;
  const container = $('caa-sentence-chips');
  if (container) {
    container.replaceChildren();

    if (!sentence.length) {
      const placeholder = document.createElement('span');
      placeholder.className = 'caa-placeholder';
      placeholder.textContent = t('caa_placeholder');
      container.appendChild(placeholder);
    } else {
      sentence.forEach((word, index) => {
        const meta = metadata[index] || getWordMeta(word);
        const resolvedWord = meta.id ? t('caa_say_' + meta.id) : word;
        sentence[index] = resolvedWord;
        meta.word = resolvedWord;

        const chip = document.createElement('span');
        chip.className = meta.tone ? `caa-word ${meta.tone}` : 'caa-word';

        const content = document.createElement(meta.isPlace ? 'button' : 'span');
        content.className = 'caa-word-content';
        if (meta.img) content.append(wordImage(meta.img));
        content.append(resolvedWord);
        if (meta.isPlace) {
          chip.classList.add('caa-word-editable');
          content.type = 'button';
          content.id = 'caa-place-piece-' + index;
          content.setAttribute('aria-controls', 'caa-place-editor');
          content.setAttribute('aria-expanded', String(editIndex === index));
          content.setAttribute('aria-label', t('caa_edit_piece', { word: resolvedWord }));
          content.addEventListener('click', () => {
            editIndex = editIndex === index ? null : index;
            drawWords();
            if (editIndex === null) $(content.id).focus();
            else $('caa-place-replacements').querySelector('button[aria-pressed="true"]')?.focus();
          });
        }
        chip.append(content);

        const delBtn = document.createElement('button');
        delBtn.type = 'button';
        delBtn.id = 'caa-delete-piece-' + index;
        delBtn.className = 'caa-word-del';
        delBtn.setAttribute('aria-label', t('caa_del_aria', { word: resolvedWord }));
        delBtn.title = t('delete');
        delBtn.textContent = '×';
        delBtn.addEventListener('click', () => {
          sentence.splice(index, 1);
          metadata.splice(index, 1);
          editIndex = null;
          drawWords();
          ($('caa-delete-piece-' + Math.min(index, sentence.length - 1)) || $('btn-caa-clear')).focus();
        });
        chip.appendChild(delBtn);

        container.appendChild(chip);
      });
    }
  }

  put('caa-sentence-text', sentence.join(' '));
  renderPlaceEditor();
  syncPatioPicker();
}

export function addCaaWord(idOrWord) {
  if (!idOrWord) return;
  const meta = getWordMeta(idOrWord);
  (composition?.words || words).push(meta.word);
  (composition?.metadata || wordMeta).push(meta);
  drawWords();
}

export function initCaa() {
  patioPicker = mountPatioPicker('caa-patio-picker');
  $('caa-place').addEventListener('change', syncPatioPicker);
  on('caa-place-editor-close', () => {
    const index = editIndex;
    editIndex = null;
    drawWords();
    $('caa-place-piece-' + index)?.focus();
  });
  const tabs = all('[data-caa-tab]');
  tabs.forEach((tab, idx) => {
    tab.addEventListener('click', () => {
      selectCaaTab(tab.dataset.caaTab || 'todos');
    });
    tab.addEventListener('keydown', (e) => {
      let nextIdx = -1;
      if (e.key === 'ArrowRight') nextIdx = (idx + 1) % tabs.length;
      else if (e.key === 'ArrowLeft') nextIdx = (idx - 1 + tabs.length) % tabs.length;
      else if (e.key === 'Home') nextIdx = 0;
      else if (e.key === 'End') nextIdx = tabs.length - 1;
      if (nextIdx >= 0) {
        e.preventDefault();
        const nextTab = tabs[nextIdx];
        selectCaaTab(nextTab.dataset.caaTab || 'todos');
        nextTab.focus();
      }
    });
  });

  const activeTab = tabs.find(
    (tab) => tab.classList.contains('on') || tab.getAttribute('aria-selected') === 'true'
  );
  selectCaaTab(activeTab?.dataset.caaTab || 'todos');

  registerPageHook('caa', ({ previousPage, resuming }) => {
    if (resuming) return;
    if (previousPage !== 'caa') {
      composition = nextComposition;
      editIndex = null;
    }
    nextComposition = null;
    show('btn-caa-review', !composition);
    show('caa-place-group', !composition);
    drawWords();
  });

  all('[data-caa-input]').forEach((button) => {
    button.addEventListener('click', () => {
      const field = $(button.dataset.caaInput);
      if (field.disabled) return;
      nextComposition = {
        field,
        page: uiState.page,
        words: field.value ? [field.value] : [],
        metadata: field.value ? [{ word: field.value }] : [],
      };
      go('caa');
    });
  });

  on('btn-caa-clear', () => {
    (composition?.words || words).length = 0;
    (composition?.metadata || wordMeta).length = 0;
    editIndex = null;
    drawWords();
  });

  on('btn-caa-speak', () => {
    const sentence = composition?.words || words;
    if (sentence.length) {
      say(sentence.join(' '));
    } else {
      message(t('caa_empty_toast'));
    }
  });

  on('btn-caa-use-chat', () => {
    const field = composition?.field || $('chat-input');
    const text = composition
      ? composition.words.join(' ')
      : [field.value, ...words].filter(Boolean).join(' ');
    if (!composition && !words.length) return message(t('caa_empty_toast'));
    if (field.disabled) return;
    if (field.maxLength >= 0 && text.length > field.maxLength) {
      return message(t('report_text_too_long', { max: field.maxLength }));
    }
    field.value = text;
    const page = composition?.page || 'no-adapted';
    if (composition && pages.at(-1) === page) pages.pop();
    const push = !composition;
    composition = null;
    go(page, push);
    field.focus();
  });

  on('btn-show-help-screen', () => {
    stopSpeaking();
    openModal('help-screen');
  });
  on('help-screen-close', closeModal);
  $('help-screen').addEventListener('cancel', (event) => {
    event.preventDefault();
    closeModal();
  });

  on('btn-caa-review', () => {
    if (composition) return;
    if (!words.length) return message(t('caa_empty_toast'));
    const placeChoice = reportPlaceChoice();
    reviewReport({
      text: t('caa_notice_prefix', { sentence: words.join(' ') }) + ' ' +
        t('report_place_sentence', { place: reportPlaceLabel(placeChoice, patioPicker.spot) }),
      place: ['unknown', 'private'].includes(placeChoice) ? '' : placeChoice,
      placeChoice,
      patioSpot: patioPicker.spot,
      recipient: 'teacher',
      contextLabel: t('caa_context'),
      extra: { contextKey: 'caa_context' },
    });
  });

  onLanguageChange(drawWords);

  drawWords();
}
