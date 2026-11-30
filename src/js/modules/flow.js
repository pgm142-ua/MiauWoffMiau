/**
 * Módulo del flujo guiado principal (Pasos 0..3, Modo Adaptado 1..3 y delegación global).
 */

import { $, all, on, put, show, submit, value } from '../core/dom.js';
import { guidedReport, pages, state, uiState } from '../core/state.js';
import { go, registerPageHook } from '../core/router.js';
import { onLanguageChange, t, translateCause, translateFeeling } from '../services/i18n.js';
import { message } from '../services/speech.js';
import { chooseVoice, finishAccessibilitySetup, setDisabilitySupport, startTalk } from './accessibility.js';
import { addCaaWord } from './caa.js';
import { mountPatioPicker } from './patio-picker.js';
import { initReportReview, reportPlaceLabel, reviewReport, sendStudentReport } from './report-review.js';
import { setTeacherFilter } from './teacher-panel.js';

const YES_TOKENS = new Set(['1', 'sí', 'si', 's', 'yes', 'y', 'oui', 'o', 'ja', 'j', 'sim', 'نعم', 'أجل', 'ايوه', 'اي']);
const NO_TOKENS = new Set(['2', 'no', 'n', 'non', 'nein', 'não', 'nao', 'لا']);

const DIRECT_ROUTES = {
  'btn-chat-to-diary': 'diary',
  'btn-chat-to-questionnaire': 'questionnaire',
  'btn-to-feedback': 'feedback',
  'btn-q-to-chat': 'no-adapted',
  'btn-go-chat-from-feedback': 'no-adapted',
  'btn-nav-teacher': 'teacher-panel',
  'btn-nav-parents': 'parents',
};

let adaptedPlace = '';
let adaptedPatio;

function renderAdaptedSummary() {
  const feeling = translateFeeling(state.feeling);
  const cause = translateCause(state.cause);
  put('adapted-summary-box', [
    feeling && t('report_feeling_sentence', { feeling }),
    cause && t('report_cause_sentence', { cause }),
  ].filter(Boolean).join(' '));
}

function chooseAdaptedPlace(place) {
  adaptedPlace = place;
  show('adapted-patio-picker', place === 'patio');
  if (place !== 'patio') adaptedPatio.clear();
  all('[data-adapted-place]').forEach((button) => {
    const selected = button.dataset.adaptedPlace === place;
    button.classList.toggle('selected', selected);
    button.setAttribute('aria-pressed', String(selected));
  });
}

function resetStudentReport() {
  Object.assign(state, { role: 'alumno', branch: 'victima', feeling: '', cause: '', place: '' });
  uiState.lastReport = '';
  uiState.lastSafeCode = '';
  chooseAdaptedPlace('');
  $('adapted-note').value = '';
  $('adapted-school').value = '';
  $('form-witness').reset();
  Object.assign(guidedReport, { sensations: [], routine: '', scenes: {} });
  $('guided-help-questions').open = false;
  all('#screen-guided-help [aria-pressed="true"]').forEach((button) => {
    button.setAttribute('aria-pressed', 'false');
    button.classList.remove('selected');
  });
}

function choose(button) {
  if (!button) return;
  const val = button.dataset.value;

  switch (button.dataset.action) {
    case 'go-back':
      return go(pages.pop() || 'home', false);
    case 'start-talk':
      return startTalk();
    case 'choose-voice':
      return chooseVoice(val === 'si');
    case 'choose-user-type':
      state.role = val;
      if ($('q-user-type')) $('q-user-type').value = val;
      if (val === 'profesor') return go('teacher-panel');
      if (val === 'padres') return go('parents');
      return go('2-mode');
    case 'choose-mode':
      state.mode = val;
      return go('3-situation-type');
    case 'begin-report':
      resetStudentReport();
      state.mode = val === 'no-adapted' ? 'no_adaptado' : 'adaptado';
      if (val === 'guided-help') $('guided-help-questions').open = true;
      if (val === 'witness') state.branch = 'testigo';
      return go(val);
    case 'choose-guided-story':
      state.mode = 'adaptado';
      state.branch = 'victima';
      return go('daily-story');
    case 'choose-branch':
      if (val === 'ayuda-inmediata') return go('urgent-choice');
      if (val !== 'cuestionario') {
        chooseAdaptedPlace('');
        $('adapted-note').value = '';
        $('adapted-school').value = '';
      }
      state.branch = val;
      if (val !== 'cuestionario' && $('q-branch')) $('q-branch').value = val;
      if (val === 'cuestionario') return go('questionnaire');
      if (val === 'testigo' && state.mode === 'adaptado') {
        $('form-witness').reset();
        return go('witness');
      }
      return go(state.mode === 'adaptado' ? 'adapted-1' : 'no-adapted');
    case 'adapted-feeling':
      state.feeling = val;
      if (val === 'unknown' || val === 'sensory') return go('guided-help');
      return go('adapted-2');
    case 'adapted-cause':
      state.cause = val;
      if (val === 'unknown') return go('guided-help');
      return go('adapted-3');
  }
}

export function initFlow() {
  initReportReview();
  adaptedPatio = mountPatioPicker('adapted-patio-picker');
  registerPageHook('adapted-3', renderAdaptedSummary);
  registerPageHook('urgent-choice', () => {
    $('urgent-report-contact').value = '';
  });
  onLanguageChange(renderAdaptedSummary);

  submit('form-witness', () => {
    const observation = value('witness-observation');
    const concern = value('witness-concern');
    if (!observation) return $('witness-observation').focus();
    reviewReport({
      text: [
        t('witness_observation') + ' ' + observation,
        concern && t('witness_concern') + ' ' + concern,
      ].filter(Boolean).join('\n\n'),
      recipient: 'teacher_tutor',
      contextLabel: t('role_witness'),
      extra: { contextKey: 'role_witness' },
    });
  });

  on('btn-urgent-send', () => {
    if (uiState.page !== 'urgent-choice') return;
    const contactPreference = value('urgent-report-contact');
    sendStudentReport({
      text: t('flow_imm_report'),
      recipient: 'guidance',
      context: t('flow_imm_sender'),
      extra: {
        priority: 'critica',
        contextKey: 'role_victim',
        structuredHelp: true,
        ...(contactPreference && { contactPreference }),
      },
    });
  });

  // Delegación global de clics
  document.addEventListener('click', (e) => {
    const button = e.target.closest('button');
    if (!button) return;
    const data = button.dataset;

    if (data.go) return go(data.go);
    if (data.action) return choose(button);

    if (data.disType) return setDisabilitySupport(data.disType, button.getAttribute('aria-pressed') !== 'true');

    if (button.classList.contains('parent-signal-btn')) {
      button.setAttribute('aria-pressed', String(button.getAttribute('aria-pressed') !== 'true'));
    }

    if (data.adaptedPlace) {
      chooseAdaptedPlace(adaptedPlace === data.adaptedPlace ? '' : data.adaptedPlace);
    }

    if (data.guidedSensation) {
      const active = button.getAttribute('aria-pressed') === 'true';
      button.setAttribute('aria-pressed', String(!active));
      guidedReport.sensations = guidedReport.sensations.filter((item) => item !== data.guidedSensation);
      if (!active) guidedReport.sensations.push(data.guidedSensation);
    }

    if (data.guidedRoutine) {
      all('[data-guided-routine]').forEach((el) => {
        el.setAttribute('aria-pressed', String(el === button));
        el.classList.toggle('selected', el === button);
      });
      guidedReport.routine = data.guidedRoutine;
    }

    if (data.guidedAnswer) {
      const scene = button.closest('[data-guided-scene]');
      if (!scene) return;
      const sceneId = scene.dataset.guidedScene;
      scene.querySelectorAll('[data-guided-answer]').forEach((el) => {
        el.setAttribute('aria-pressed', String(el === button));
        el.classList.toggle('selected', el === button);
      });
      guidedReport.scenes[sceneId] = data.guidedAnswer;
    }

    if (data.text) {
      if ($('adapted-note')) $('adapted-note').value = data.text;
      message(t('ad3_phrase_added'));
    }

    if (data.caaId || data.caa) addCaaWord(data.caaId || data.caa);
    if (data.teacherFilter) setTeacherFilter(data.teacherFilter);

    if (data.prompt) {
      if ($('chat-input')) $('chat-input').value = data.prompt;
      $('form-chat')?.requestSubmit();
    }
  });

  // Rutas directas de botones
  Object.entries(DIRECT_ROUTES).forEach(([id, targetPage]) => on(id, () => go(targetPage)));

  // Respuesta rápida por texto en paso 0
  submit('form-voice-text-answer', () => {
    const normalized = value('input-voice-answer').toLowerCase().replace(/١/g, '1').replace(/٢/g, '2');
    const tokens = normalized.split(/[\s,.;!?،]+/).filter(Boolean);
    const answer = tokens.some((tok) => YES_TOKENS.has(tok))
      ? 'si'
      : tokens.some((tok) => NO_TOKENS.has(tok))
        ? 'no'
        : '';
    if (!answer) return message(t('flow_yesno_error'));
    choose(document.querySelector(`[data-action="choose-voice"][data-value="${answer}"]`));
  });

  submit('form-dis-detail-text', () => {
    const normalizeText = (text) => String(text || '')
      .toLowerCase()
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/[١-٦]/g, (d) => String('١٢٣٤٥٦'.indexOf(d) + 1));
    const normalized = normalizeText(value('input-dis-detail'));
    const parts = normalized.split(/[\s,;،]+/).filter(Boolean);
    const matches = all('[data-dis-type]').filter((btn) => {
      if (parts.includes(btn.dataset.key) || parts.includes(btn.dataset.disType)) return true;
      const titleWords = normalizeText(btn.querySelector('.check-title')?.textContent)
        .split(/[\s,;،/]+/)
        .filter((w) => w.length >= 3);
      return titleWords.some((w) => parts.includes(w));
    });
    if (!matches.length) return message(t('flow_dis_error'));
    matches.forEach((btn) => setDisabilitySupport(btn.dataset.disType, true));
    finishAccessibilitySetup();
  });

  on('btn-review-adapted', () => {
    const roleStr = t(state.branch === 'testigo' ? 'role_witness' : 'role_victim');
    const school = value('adapted-school').trim();
    const context = school
      ? t('ad3_sender_named', { school, role: roleStr })
      : t('ad3_sender_anon', { role: roleStr });
    const text = [
      $('adapted-summary-box').textContent,
      value('adapted-note').slice(0, 2000),
      t('report_place_sentence', { place: reportPlaceLabel(adaptedPlace, adaptedPatio.spot) }),
    ].filter(Boolean).join(' ');
    reviewReport({
      text,
      place: ['unknown', 'private'].includes(adaptedPlace) ? '' : adaptedPlace,
      placeChoice: adaptedPlace,
      patioSpot: adaptedPatio.spot,
      recipient: 'teacher_tutor',
      context,
    });
  });

  on('btn-guided-talk', () => {
    reviewReport({
      text: t('gh_talk_report'),
      recipient: 'guidance',
      context: t('role_victim'),
      extra: { structuredHelp: true },
    });
  });

  on('btn-review-guided-help', () => {
    const sensationKeys = {
      'me-duele-tripa-cabeza': 'gh_sens_pain',
      'mucho-ruido-luz': 'gh_sens_noise',
      'quiero-esconderme': 'gh_sens_hide',
      'corazon-fuerte': 'gh_sens_heart',
      'no-me-salen-palabras': 'gh_sens_words',
      'no-lo-se': 'gh_sens_unknown',
    };
    const sceneKeys = {
      'burlas-risas': 'gh_scene_lbl_burlas',
      exclusion: 'gh_scene_lbl_exclusion',
      'agresion-cosas': 'gh_scene_lbl_agresion',
      'ruido-gente': 'gh_scene_lbl_ruido',
      'movil-mensajes': 'gh_scene_lbl_movil',
    };
    const routineKeys = {
      entrada: 'gh_rot_entrada',
      clase: 'gh_rot_clase',
      recreo: 'gh_rot_recreo',
      pasillo: 'gh_rot_pasillo',
      comedor: 'gh_rot_comedor',
      salida: 'gh_rot_salida',
      'no-lo-se': 'gh_rot_unknown',
    };
    const answerKeys = {
      si: 'gh_ans_yes',
      no: 'gh_ans_no',
      'no-lo-se': 'gh_ans_unknown',
    };

    const sensations = guidedReport.sensations.map((item) => sensationKeys[item] ? t(sensationKeys[item]) : item);
    const scenes = Object.entries(guidedReport.scenes).map(([scene, answer]) => ({
      question: sceneKeys[scene] ? t(sceneKeys[scene]) : scene,
      answer: answerKeys[answer] ? t(answerKeys[answer]) : answer,
    }));
    const routine = guidedReport.routine;
    const routineLabel = routineKeys[routine] ? t(routineKeys[routine]) : t('report_place_missing');
    const placeByRoutine = {
      entrada: 'entrance', clase: 'class', recreo: 'patio', pasillo: 'hallways',
      comedor: 'Comedor', salida: 'entrance',
    };

    const text = t('gh_report_fmt', {
      sensations: sensations.join(', ') || t('gh_sens_none'),
      routine: routineLabel,
      scenes: scenes.map(({ question, answer }) => question + ': ' + answer).join(' · ') || t('gh_scene_none'),
    });
    reviewReport({
      text,
      place: placeByRoutine[routine] || '',
      placeChoice: routine === 'no-lo-se' ? 'unknown' : placeByRoutine[routine],
      recipient: 'guidance',
      context: t('role_victim'),
      extra: { structuredHelp: true, guidedDetails: { sensations, routineLabel, scenes }, routine },
    });
  });
}
