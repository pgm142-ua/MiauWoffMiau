import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');

test('speech respects silent mode and ignores completion from a cancelled utterance', async () => {
  const { isSpeaking, say, sayWithGuide, stopSpeaking } = await import('../src/js/services/speech.js');
  const utterances = [];
  const guide = { checked: false };
  globalThis.document = {
    getElementById: (id) => id === 'gear-voice-guide' ? guide : null,
  };
  globalThis.window = {
    speechSynthesis: {
      cancel() {},
      speak(utterance) { utterances.push(utterance); },
    },
  };
  globalThis.SpeechSynthesisUtterance = class {
    constructor(text) { this.text = text; }
  };

  try {
    sayWithGuide('Lectura automática');
    assert.equal(utterances.length, 0);
    say('Lee mi frase');
    guide.checked = true;
    sayWithGuide('Otra lectura');
    assert.deepEqual(utterances.map(({ text }) => text), ['Lee mi frase', 'Otra lectura']);
    utterances[0].onend();
    assert.equal(isSpeaking(), true);
    utterances[1].onend();
    assert.equal(isSpeaking(), false);
  } finally {
    stopSpeaking();
    delete globalThis.SpeechSynthesisUtterance;
    delete globalThis.window;
    delete globalThis.document;
  }
});

test('index.html enforces First Rule of WAI-ARIA (native HTML elements first)', async () => {
  const html = await fs.readFile(path.join(ROOT_DIR, 'index.html'), 'utf8');

  // Native <dialog> for all modals (no <div role="dialog">)
  assert.doesNotMatch(html, /<div\b[^>]*\brole="dialog"/i, 'Use native <dialog> instead of <div role="dialog">');
  assert.match(html, /<dialog\b[^>]*\bid="safe-exit-screen"/i);
  assert.match(html, /<dialog\b[^>]*\bid="gear-modal"/i);
  assert.match(html, /<dialog\b[^>]*\bid="api-modal"/i);

  // Native <progress> (no <div role="progressbar">)
  assert.doesNotMatch(html, /<div\b[^>]*\brole="progressbar"/i, 'Use native <progress> instead of <div role="progressbar">');
  assert.match(html, /<progress\b[^>]*\bid="progress-bar"[^>]*\baria-labelledby="progress-label"/i);

  // Native <nav> (no <div role="navigation">)
  assert.doesNotMatch(html, /<div\b[^>]*\brole="navigation"/i, 'Use native <nav> instead of <div role="navigation">');
  assert.match(html, /<nav\b[^>]*\bclass="home-chips"/i);

  // Native <section> (no <div role="region">)
  assert.doesNotMatch(html, /<div\b[^>]*\brole="region"/i, 'Use native <section> instead of <div role="region">');

  // Native <ul>/<li> (no <div role="list">)
  assert.doesNotMatch(html, /<div\b[^>]*\brole="list"/i, 'Use native <ul>/<ol> instead of <div role="list">');
  assert.match(html, /<ul\b[^>]*\bid="daily-story-causes"/i);

  // Native <fieldset> + <input type="radio"> (no custom role="radiogroup" / role="radio")
  assert.doesNotMatch(html, /\brole="radiogroup"/i, 'Use native <fieldset> + <input type="radio">');
  assert.doesNotMatch(html, /\brole="radio"/i, 'Use native <input type="radio">');
  const feedbackRadios = html.match(/<input\b[^>]*\btype="radio"[^>]*\bname="feedback-emotion"/gi) || [];
  assert.equal(feedbackRadios.length, 4, 'Expected 4 native radio inputs for feedback emotions');

  // No clickable non-native controls (<div role="button"> / <span role="button">)
  assert.doesNotMatch(html, /<(?:div|span)\b[^>]*\brole="button"/i, 'Use native <button> instead of div/span role="button"');

  // No redundant landmark roles on native <header> / <footer>
  assert.doesNotMatch(html, /<header\b[^>]*\brole="banner"/i, 'Avoid redundant role="banner" on <header>');
  assert.doesNotMatch(html, /<footer\b[^>]*\brole="contentinfo"/i, 'Avoid redundant role="contentinfo" on <footer>');
});

test('index.html enforces valid WAI-ARIA attributes and WCAG 2.1 AA/AAA requirements', async () => {
  const html = await fs.readFile(path.join(ROOT_DIR, 'index.html'), 'utf8');

  // Valid tablist/tab/tabpanel pattern (no aria-pressed on role="tab")
  const tabTags = html.match(/<button\b[^>]*\brole="tab"[^>]*>/gi) || [];
  assert.equal(tabTags.length, 6, 'Expected 6 CAA tab buttons');
  for (const tag of tabTags) {
    assert.doesNotMatch(tag, /\baria-pressed=/i, `Invalid aria-pressed on role="tab": ${tag}`);
    assert.match(tag, /\baria-selected="(?:true|false)"/i, `Missing aria-selected on role="tab": ${tag}`);
    assert.match(tag, /\baria-controls="caa-panel"/i, `Missing aria-controls on role="tab": ${tag}`);
  }
  assert.match(html, /<div\b[^>]*\bid="caa-panel"[^>]*\brole="tabpanel"[^>]*\baria-labelledby="caa-tab-todos"/i);

  // Valid menuitemcheckbox for toggleable chat menu item (no aria-pressed on role="menuitem")
  assert.doesNotMatch(html, /\brole="menuitem"[^>]*\baria-pressed=/i, 'Use role="menuitemcheckbox" + aria-checked instead of role="menuitem" + aria-pressed');
  assert.match(html, /<button\b[^>]*\bid="btn-toggle-auto-tts"[^>]*\brole="menuitemcheckbox"[^>]*\baria-checked="false"/i);

  // Every role="group" has an accessible name (aria-label or aria-labelledby)
  const groupTags = html.match(/<[a-z0-9]+\b[^>]*\brole="group"[^>]*>/gi) || [];
  assert.ok(groupTags.length > 0);
  for (const tag of groupTags) {
    assert.match(
      tag,
      /\b(?:aria-label|aria-labelledby)=/i,
      `role="group" must have an accessible name: ${tag}`
    );
  }

  // Place pills expose pressed state
  const placeButtons = html.match(/<button\b[^>]*\bdata-adapted-place="[^"]+"[^>]*>/gi) || [];
  assert.equal(placeButtons.length, 6);
  for (const btn of placeButtons) {
    assert.match(btn, /\baria-pressed="false"/i, `Place should start unselected: ${btn}`);
  }

  // Every <img> has an alt attribute
  const imgTags = html.match(/<img\b[^>]*>/gi) || [];
  assert.ok(imgTags.length > 0);
  for (const img of imgTags) {
    assert.match(img, /\balt="/i, `Missing alt attribute on <img>: ${img}`);
  }

  // Skip link and main landmark
  assert.match(html, /<a\b[^>]*href="#main-content"[^>]*class="skip-link"/i);
  assert.match(html, /<main\b[^>]*\bid="main-content"/i);
});

test('JS modules keep native dialog/progress/ARIA contracts consistent', async () => {
  const [routerJs, a11yJs, caaJs, chatJs, teacherJs, dailyStoryJs] = await Promise.all([
    fs.readFile(path.join(ROOT_DIR, 'src/js/core/router.js'), 'utf8'),
    fs.readFile(path.join(ROOT_DIR, 'src/js/modules/accessibility.js'), 'utf8'),
    fs.readFile(path.join(ROOT_DIR, 'src/js/modules/caa.js'), 'utf8'),
    fs.readFile(path.join(ROOT_DIR, 'src/js/modules/chat.js'), 'utf8'),
    fs.readFile(path.join(ROOT_DIR, 'src/js/modules/teacher-panel.js'), 'utf8'),
    fs.readFile(path.join(ROOT_DIR, 'src/js/modules/daily-story.js'), 'utf8'),
  ]);

  assert.match(routerJs, /\.showModal\b/);
  assert.match(routerJs, /progressBar\.max\s*=/);
  assert.match(routerJs, /progressBar\.value\s*=/);

  assert.match(a11yJs, /safeExit\?\.showModal/);
  assert.match(a11yJs, /addEventListener\('cancel'/);

  const tabSelection = caaJs.slice(caaJs.indexOf('function selectCaaTab'), caaJs.indexOf('export function drawWords'));
  assert.match(tabSelection, /aria-selected/);
  assert.doesNotMatch(tabSelection, /aria-pressed/);
  assert.match(caaJs, /ArrowRight/);
  assert.match(caaJs, /ArrowLeft/);

  assert.match(chatJs, /menuitemcheckbox/);
  assert.match(chatJs, /setAttribute\('aria-checked'/);

  assert.match(teacherJs, /select\.setAttribute\('aria-label'/);
  assert.doesNotMatch(dailyStoryJs, /role',\s*'listitem'/);
});

test('guided help route includes sensations, routine, and Yes/No/Unknown scenes', async () => {
  const [html, flowJs, teacherJs] = await Promise.all([
    fs.readFile(path.join(ROOT_DIR, 'index.html'), 'utf8'),
    fs.readFile(path.join(ROOT_DIR, 'src/js/modules/flow.js'), 'utf8'),
    fs.readFile(path.join(ROOT_DIR, 'src/js/modules/teacher-panel.js'), 'utf8'),
  ]);

  assert.match(html, /<section\b[^>]*\bid="screen-guided-help"/i);
  assert.match(html, /data-guided-sensation="me-duele-tripa-cabeza"/i);
  assert.match(html, /data-guided-routine="recreo"/i);
  assert.equal((html.match(/data-guided-answer="no-lo-se"/gi) || []).length >= 5, true);
  assert.match(flowJs, /go\('guided-help'\)/);
  assert.match(flowJs, /btn-review-guided-help/);
  assert.match(teacherJs, /tp_structured_help_title/);
});

test('zero window.prompt occurrences across src/js and accessible staff auth gate in index.html', async () => {
  async function walkJs(dir) {
    const entries = await fs.readdir(dir, { withFileTypes: true });
    const files = [];
    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        files.push(...(await walkJs(full)));
      } else if (entry.name.endsWith('.js')) {
        files.push(full);
      }
    }
    return files;
  }

  const jsFiles = await walkJs(path.join(ROOT_DIR, 'src/js'));
  assert.ok(jsFiles.length > 0);
  for (const file of jsFiles) {
    const content = await fs.readFile(file, 'utf8');
    assert.doesNotMatch(
      content,
      /\bwindow\.prompt\s*\(/,
      `Found forbidden window.prompt() in ${path.relative(ROOT_DIR, file)}`
    );
  }

  const html = await fs.readFile(path.join(ROOT_DIR, 'index.html'), 'utf8');
  const teacherSectionMatch = html.match(/<section\b[^>]*\bid="screen-teacher-panel"[\s\S]*?<\/section>\s*<\/main>/i);
  assert.ok(teacherSectionMatch, 'Expected #screen-teacher-panel section');
  const teacherSection = teacherSectionMatch[0];
  assert.match(teacherSection, /<form\b[^>]*\bid="form-teacher-auth"/i);
  assert.match(teacherSection, /<label\b[^>]*\bfor="teacher-auth-token"/i);
  assert.match(
    teacherSection,
    /<input\b[^>]*\btype="password"[^>]*\bid="teacher-auth-token"[^>]*\bautocomplete="current-password"/i
  );
  assert.match(teacherSection, /<p\b[^>]*\bid="teacher-auth-error"[^>]*\baria-live="polite"/i);
  assert.match(teacherSection, /<button\b[^>]*\bid="btn-teacher-logout"/i);
  assert.doesNotMatch(teacherSection, /demo:\s*CONTIGO/i, 'Never expose demo password in UI');
});

test('guided-help toggle buttons have aria-pressed="false" inside <fieldset> with <legend>', async () => {
  const html = await fs.readFile(path.join(ROOT_DIR, 'index.html'), 'utf8');
  const guidedMatch = html.match(/<section\b[^>]*\bid="screen-guided-help"[\s\S]*?<\/section>/i);
  assert.ok(guidedMatch, 'Expected #screen-guided-help section');
  const guidedHtml = guidedMatch[0];

  const fieldsets = guidedHtml.match(/<fieldset\b[^>]*\bdata-guided-scene="[^"]+"[\s\S]*?<\/fieldset>/gi) || [];
  assert.equal(fieldsets.length, 5, 'Expected 5 <fieldset> scene groups in #screen-guided-help');

  let totalAnswerButtons = 0;
  for (const fsHtml of fieldsets) {
    assert.match(fsHtml, /<legend\b[^>]*>[\s\S]+?<\/legend>/i, `Missing <legend> in guided-scene fieldset: ${fsHtml}`);
    const answerBtns = fsHtml.match(/<button\b[^>]*\bdata-guided-answer="[^"]+"[^>]*>/gi) || [];
    assert.equal(answerBtns.length, 3, 'Expected 3 Yes/No/Unknown toggle buttons per fieldset');
    for (const btn of answerBtns) {
      assert.match(btn, /\baria-pressed="false"/i, `Missing aria-pressed="false" on guided answer button: ${btn}`);
    }
    totalAnswerButtons += answerBtns.length;
  }
  assert.equal(totalAnswerButtons, 15, 'Expected 15 guided-help answer toggle buttons total');
});

test('teacher-panel.js uses semantic CSS class instead of inline #b42318 border', async () => {
  const [teacherJs, componentsCss] = await Promise.all([
    fs.readFile(path.join(ROOT_DIR, 'src/js/modules/teacher-panel.js'), 'utf8'),
    fs.readFile(path.join(ROOT_DIR, 'src/styles/components.css'), 'utf8'),
  ]);

  assert.doesNotMatch(teacherJs, /#b42318/i, 'Remove inline #b42318 border from teacher-panel.js');
  assert.match(teacherJs, /report-card-critical/);
  assert.match(componentsCss, /\.record\.report-card-critical\b/);
  assert.match(componentsCss, /\.contrast\s+\.record\.report-card-critical\b/);
});

test('router.js registers guided-help and safe-status in FLOW_STEPS and NAV_TAB_MAP', async () => {
  const routerJs = await fs.readFile(path.join(ROOT_DIR, 'src/js/core/router.js'), 'utf8');
  const flowStepsBlock = routerJs.match(/const\s+FLOW_STEPS\s*=\s*\{[\s\S]*?\};/)?.[0] || '';
  const navTabBlock = routerJs.match(/const\s+NAV_TAB_MAP\s*=\s*\{[\s\S]*?\};/)?.[0] || '';

  assert.match(flowStepsBlock, /'guided-help'\s*:/);
  assert.match(flowStepsBlock, /'safe-status'\s*:/);
  assert.match(navTabBlock, /'guided-help'\s*:/);
  assert.match(navTabBlock, /'safe-status'\s*:/);
});

test('student report review is editable and the receipt exposes delivery status', async () => {
  const html = await fs.readFile(path.join(ROOT_DIR, 'index.html'), 'utf8');
  assert.match(html, /<label\b[^>]*for="report-review-text"/i);
  assert.match(html, /<textarea\b[^>]*id="report-review-text"[^>]*required/i);
  assert.match(html, /<section\b[^>]*id="screen-urgent-choice"[\s\S]*?id="btn-urgent-send"/i);
  assert.match(html, /<div\b[^>]*role="status">\s*<strong\b[^>]*id="report-receipt-status"/i);
});

test('every new i18n key exists in all 7 locales (es, ca, en, fr, de, pt, ar)', async () => {
  const locales = ['es', 'ca', 'en', 'fr', 'de', 'pt', 'ar'];
  const requiredKeys = [
    'home_chip_safe_status',
    'safe_badge',
    'safe_title',
    'safe_desc',
    'safe_code_label',
    'safe_code_ph',
    'safe_btn_check',
    'safe_err_format',
    'safe_err_not_found',
    'safe_status_pending',
    'safe_status_tracking',
    'safe_status_resolved',
    'safe_result_normal',
    'safe_result_critical',
    'br_imm_title',
    'br_imm_desc',
    'feel_5',
    'feel_5_sub',
    'feel_6',
    'feel_6_sub',
    'c_unk',
    'c_unk_d',
    'flow_imm_report',
    'flow_imm_sender',
    'flow_imm_last_report',
    'gh_badge',
    'gh_title',
    'gh_desc',
    'gh_intro',
    'gh_talk',
    'gh_questions',
    'gh_talk_report',
    'gh_body_title',
    'gh_body_aria',
    'gh_sens_pain',
    'gh_sens_noise',
    'gh_sens_hide',
    'gh_sens_heart',
    'gh_sens_words',
    'gh_sens_unknown',
    'gh_sens_none',
    'gh_when_title',
    'gh_when_aria',
    'gh_rot_entrada',
    'gh_rot_clase',
    'gh_rot_recreo',
    'gh_rot_pasillo',
    'gh_rot_comedor',
    'gh_rot_salida',
    'gh_rot_unknown',
    'gh_scenes_aria',
    'gh_scenes_title',
    'gh_scene_burlas',
    'gh_scene_exclusion',
    'gh_scene_agresion',
    'gh_scene_ruido',
    'gh_scene_movil',
    'gh_scene_lbl_burlas',
    'gh_scene_lbl_exclusion',
    'gh_scene_lbl_agresion',
    'gh_scene_lbl_ruido',
    'gh_scene_lbl_movil',
    'gh_scene_none',
    'gh_ans_yes',
    'gh_ans_no',
    'gh_ans_unknown',
    'gh_btn_send',
    'gh_report_fmt',
    'gh_report_sender',
    'patio_map_title',
    'patio_court',
    'patio_benches',
    'patio_gate',
    'caa_change_place',
    'caa_edit_piece',
    'caa_place_from_phrase',
    'report_pause',
    'calm_return_phrase',
    'gear_preview',
    'gear_preview_phrase',
    'gear_preview_next',
    'par_place_label',
    'par_recipient_label',
    'par_safe_confirm_prefix',
    'q_safe_confirm',
    'q_safe_confirm_critical',
    'tp_auth_title',
    'tp_auth_desc',
    'tp_auth_label',
    'tp_auth_ph',
    'tp_auth_submit',
    'tp_auth_error_empty',
    'tp_auth_error_invalid',
    'tp_auth_success',
    'tp_btn_logout',
    'tp_logged_out',
    'tp_status_updated_note',
    'tp_structured_help_title',
    'tp_structured_help_guide',
    'tp_priority_critical',
    'tp_priority_normal',
    'api_server_desc',
    'calm_static',
    'calm_start',
    'calm_paused',
    'calm_complete',
  ];

  for (const lang of locales) {
    const mod = await import(`../src/js/services/locales/${lang}.js`);
    const dict = mod.default;
    for (const key of requiredKeys) {
      assert.equal(
        typeof dict[key],
        'string',
        `Missing i18n key "${key}" in locale ${lang}.js`
      );
      assert.ok(
        dict[key].trim().length > 0,
        `Empty i18n key "${key}" in locale ${lang}.js`
      );
    }
  }
});
