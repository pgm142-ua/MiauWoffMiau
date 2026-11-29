import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import {
  DAYS_OF_WEEK,
  SCHOOL_ZONES,
  TIME_SLOTS,
  addZoneAction,
  clearZoneActions,
  computeHeatmapModel,
  computeResponseMinutes,
  filterHeatmapReports,
  getTemporalCellKey,
  normalizePlaceId,
  normalizeStatus,
  projectIso,
  readZoneActions,
  toAnonymizedApiPayload,
} from '../src/js/modules/heatmap-engine.js';
import heatmapHandler from '../api/heatmap.js';
import reportsHandler, { __clearReportsForTests } from '../api/reports.js';

const ROOT = process.cwd();
const LANGS = ['es', 'ca', 'en', 'fr', 'de', 'pt', 'ar'];

test('selecting a time cell uses the same date, time band and active filters as its count', () => {
  const sundayAfternoon = new Date(2026, 10, 29, 16).toISOString();
  const reports = [
    { id: 'matching', createdAt: sundayAfternoon, place: 'patio', recipient: 'guidance' },
    { id: 'different-time', createdAt: new Date(2026, 10, 29, 10).toISOString(), recipient: 'guidance' },
    { id: 'different-day', createdAt: new Date(2026, 10, 28, 16).toISOString(), recipient: 'guidance' },
    { id: 'different-recipient', createdAt: sundayAfternoon, recipient: 'tutor' },
    { id: 'undated', recipient: 'guidance' },
  ];
  const nowMs = new Date(2026, 10, 29, 18).getTime();
  const model = computeHeatmapModel(reports, { period: '7d', recipient: 'guidance', nowMs });
  const selected = filterHeatmapReports(reports, { ...model.meta, nowMs })
    .filter((report) => getTemporalCellKey(report) === 'sun:afternoon');
  const cell = model.temporal.cells.find(({ day, slot }) => day === 'sun' && slot === 'afternoon');
  assert.equal(cell.count, selected.length);
  assert.deepEqual(selected.map(({ id }) => id), ['matching']);
});

function createMockRes() {
  const headers = {};
  return {
    statusCode: 200,
    headers,
    body: '',
    setHeader(k, v) {
      headers[k.toLowerCase()] = String(v);
    },
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(obj) {
      this.body = JSON.stringify(obj);
      return this;
    },
    end(str = '') {
      this.body = String(str);
      return this;
    },
    parsed() {
      return this.body ? JSON.parse(this.body) : null;
    },
  };
}

// ============================================================================
// 1. heatmap-engine.js — Normalization, Canonical Zones & Recipient Filtering
// ============================================================================

test('heatmap-engine defines 6 canonical zones and normalizes places & statuses', () => {
  assert.deepEqual(
    SCHOOL_ZONES.map((z) => z.id),
    ['class', 'hallways', 'canteen', 'patio', 'entrance', 'digital']
  );

  assert.equal(normalizePlaceId('Comedor'), 'canteen');
  assert.equal(normalizePlaceId('canteen'), 'canteen');
  assert.equal(normalizePlaceId('Pasillos / Baños'), 'hallways');
  assert.equal(normalizePlaceId('En clase'), 'class');
  assert.equal(normalizePlaceId('Móvil / Redes'), 'digital');
  assert.equal(normalizePlaceId('Entrada / Salida'), 'entrance');
  assert.equal(normalizePlaceId(''), 'patio');
  assert.equal(normalizePlaceId(null), 'patio');

  assert.equal(normalizeStatus('nuevo'), 'pendiente');
  assert.equal(normalizeStatus('pendiente'), 'pendiente');
  assert.equal(normalizeStatus('en_revision'), 'seguimiento');
  assert.equal(normalizeStatus('seguimiento'), 'seguimiento');
  assert.equal(normalizeStatus('resuelto'), 'resuelto');
});

test('heatmap-engine filters compound recipient guidance_tutor for both guidance and tutor', () => {
  const reports = [
    {
      id: 'SAFE-R1',
      place: 'patio',
      status: 'pendiente',
      recipient: 'guidance_tutor',
      createdAt: '2026-11-29T10:00:00.000Z',
    },
    {
      id: 'SAFE-R2',
      place: 'class',
      status: 'pendiente',
      recipient: 'director',
      createdAt: '2026-11-29T10:05:00.000Z',
    },
  ];

  const byGuidance = computeHeatmapModel(reports, { recipient: 'guidance' });
  const byTutor = computeHeatmapModel(reports, { recipient: 'tutor' });
  const byDirector = computeHeatmapModel(reports, { recipient: 'director' });

  assert.equal(byGuidance.kpis.totalFiltered, 1);
  assert.equal(byGuidance.zones.find((z) => z.id === 'patio').total, 1);
  assert.equal(byTutor.kpis.totalFiltered, 1);
  assert.equal(byTutor.zones.find((z) => z.id === 'patio').total, 1);
  assert.equal(byDirector.kpis.totalFiltered, 1);
  assert.equal(byDirector.zones.find((z) => z.id === 'class').total, 1);
});

// ============================================================================
// 2. QueueFest Bug Regressions: projectIso(0,0,0,0) & Period Filtering
// ============================================================================

test('projectIso preserves zero coordinates with nullish coalescing (??)', () => {
  const zeroOrigin = projectIso(0, 0, 0, 0);
  assert.deepEqual(zeroOrigin, { x: 0, y: 0 });

  const zeroStep = projectIso(2, 3, 0, 0, 0, 0);
  assert.deepEqual(zeroStep, { x: 0, y: 0 });
});

test('period filter (24h, 7d, 30d, all) consistently filters zones, bars, temporal grid, and KPIs', () => {
  const nowMs = Date.parse('2026-11-29T12:00:00.000Z');
  const hour = 60 * 60 * 1000;
  const day = 24 * hour;

  const reports = [
    { id: 'SAFE-1', place: 'patio', status: 'pendiente', createdAt: new Date(nowMs - 2 * hour).toISOString() },
    { id: 'SAFE-2', place: 'class', status: 'pendiente', createdAt: new Date(nowMs - 3 * day).toISOString() },
    { id: 'SAFE-3', place: 'canteen', status: 'pendiente', createdAt: new Date(nowMs - 15 * day).toISOString() },
    { id: 'SAFE-4', place: 'digital', status: 'pendiente', createdAt: new Date(nowMs - 60 * day).toISOString() },
  ];

  const cases = [
    ['24h', 1],
    ['7d', 2],
    ['30d', 3],
    ['all', 4],
  ];

  for (const [period, expected] of cases) {
    const m = computeHeatmapModel(reports, { period, nowMs });
    const zoneSum = m.zones.reduce((acc, z) => acc + z.total, 0);
    const barSum = m.bars.reduce((acc, b) => acc + b.total, 0);
    const cellSum = m.temporal.cells.reduce((acc, c) => acc + c.count, 0);
    assert.equal(m.kpis.totalFiltered, expected, `KPI totalFiltered for ${period}`);
    assert.equal(zoneSum, expected, `zoneSum for ${period}`);
    assert.equal(barSum, expected, `barSum for ${period}`);
    assert.equal(cellSum, expected, `temporal cellSum for ${period}`);
  }
});

// ============================================================================
// 3. Zero Incidents, Critical Severity Override & Fixed vs Relative Scale
// ============================================================================

test('zero incidents produce level none, hasData false, and heightUnits 0.4', () => {
  const model = computeHeatmapModel([]);
  assert.equal(model.kpis.totalFiltered, 0);
  assert.equal(model.kpis.hottestZone, null);
  for (const z of model.zones) {
    assert.equal(z.level, 'none');
    assert.equal(z.hasData, false);
    assert.equal(z.heightUnits, 0.4);
  }
  for (const b of model.bars) {
    assert.equal(b.percentWidth, 0);
  }
});

test('critical severity signal overrides level to critical in both fixed and relative scales', () => {
  const reports = [
    // 1 critical incident in canteen (via priority: 'critica')
    { id: 'SAFE-C1', place: 'canteen', status: 'pendiente', priority: 'critica', createdAt: '2026-11-29T10:00:00.000Z' },
    // 1 critical incident in digital (via alertLevel: 'high')
    { id: 'SAFE-C2', place: 'digital', status: 'pendiente', alertLevel: 'high', createdAt: '2026-11-29T10:05:00.000Z' },
    // 6 normal incidents in patio to skew relative scale
    ...Array.from({ length: 6 }, (_, i) => ({
      id: `SAFE-P${i}`,
      place: 'patio',
      status: 'pendiente',
      priority: 'normal',
      createdAt: `2026-11-29T11:0${i}:00.000Z`,
    })),
  ];

  for (const scaleMode of ['fixed', 'relative']) {
    const model = computeHeatmapModel(reports, { scaleMode });
    const canteen = model.zones.find((z) => z.id === 'canteen');
    const digital = model.zones.find((z) => z.id === 'digital');
    assert.equal(canteen.hasCritical, true);
    assert.equal(canteen.level, 'critical', `canteen must be critical in ${scaleMode}`);
    assert.equal(digital.hasCritical, true);
    assert.equal(digital.level, 'critical', `digital must be critical in ${scaleMode}`);
  }
});

test('fixed vs relative scale mode thresholds produce low, medium, and high accurately', () => {
  const reports = [
    // class: 1 -> fixed low
    { id: 'SAFE-A1', place: 'class', status: 'pendiente', createdAt: '2026-11-29T09:00:00.000Z' },
    // hallways: 2 -> fixed medium
    { id: 'SAFE-B1', place: 'hallways', status: 'pendiente', createdAt: '2026-11-29T09:00:00.000Z' },
    { id: 'SAFE-B2', place: 'hallways', status: 'pendiente', createdAt: '2026-11-29T09:05:00.000Z' },
    // patio: 5 -> fixed high; max = 5 => class=0.2 (low), hallways=0.4 (medium), patio=1.0 (high)
    ...Array.from({ length: 5 }, (_, i) => ({
      id: `SAFE-D${i}`,
      place: 'patio',
      status: 'pendiente',
      createdAt: `2026-11-29T10:0${i}:00.000Z`,
    })),
  ];

  const fixed = computeHeatmapModel(reports, { scaleMode: 'fixed' });
  assert.equal(fixed.zones.find((z) => z.id === 'class').level, 'low');
  assert.equal(fixed.zones.find((z) => z.id === 'hallways').level, 'medium');
  assert.equal(fixed.zones.find((z) => z.id === 'patio').level, 'high');

  // Relative scale: if max=10, 2/10=0.2 (low in relative, medium in fixed)
  const skewed = [
    { id: 'SAFE-X1', place: 'hallways', status: 'pendiente', createdAt: '2026-11-29T09:00:00.000Z' },
    { id: 'SAFE-X2', place: 'hallways', status: 'pendiente', createdAt: '2026-11-29T09:05:00.000Z' },
    ...Array.from({ length: 10 }, (_, i) => ({
      id: `SAFE-Y${i}`,
      place: 'patio',
      status: 'pendiente',
      createdAt: '2026-11-29T10:00:00.000Z',
    })),
  ];
  const rel = computeHeatmapModel(skewed, { scaleMode: 'relative' });
  assert.equal(rel.zones.find((z) => z.id === 'hallways').level, 'low');
  assert.equal(rel.zones.find((z) => z.id === 'patio').level, 'high');
});

// ============================================================================
// 4. Response Time, Bar Metrics, Layer Filtering & 7x5 Temporal Matrix
// ============================================================================

test('computeResponseMinutes distinguishes responded, waiting, 0 min, and no_data', () => {
  const nowMs = Date.parse('2026-11-29T12:00:00.000Z');

  // Responded in 15 min
  const r1 = computeResponseMinutes(
    {
      createdAt: '2026-11-29T10:00:00.000Z',
      status: 'seguimiento',
      statusHistory: [
        { status: 'nuevo', at: '2026-11-29T10:00:00.000Z' },
        { status: 'en_revision', at: '2026-11-29T10:15:00.000Z' },
      ],
    },
    nowMs
  );
  assert.deepEqual(r1, { minutes: 15, state: 'responded' });

  // Responded immediately (0 min) — distinct from no_data!
  const r0 = computeResponseMinutes(
    {
      createdAt: '2026-11-29T10:00:00.000Z',
      status: 'resuelto',
      statusHistory: [{ status: 'resuelto', at: '2026-11-29T10:00:00.000Z' }],
    },
    nowMs
  );
  assert.deepEqual(r0, { minutes: 0, state: 'responded' });

  // Waiting (pendiente with no response in history)
  const rWait = computeResponseMinutes(
    {
      createdAt: '2026-11-29T11:30:00.000Z',
      status: 'pendiente',
      statusHistory: [{ status: 'nuevo', at: '2026-11-29T11:30:00.000Z' }],
    },
    nowMs
  );
  assert.deepEqual(rWait, { minutes: 30, state: 'waiting' });

  // Resolved without statusHistory => no_data (minutes: null)
  const rNoData = computeResponseMinutes(
    {
      createdAt: '2026-11-29T10:00:00.000Z',
      status: 'resuelto',
      statusHistory: [],
    },
    nowMs
  );
  assert.deepEqual(rNoData, { minutes: null, state: 'no_data' });
});

test('bar comparison sorts correctly across all 4 metrics and enforces min 4% width when > 0', () => {
  const nowMs = Date.parse('2026-11-29T12:00:00.000Z');
  const reports = [
    // 50 open normal in patio so a 1-incident zone has ratio 0.02 -> clamped to 4%
    ...Array.from({ length: 50 }, (_, i) => ({
      id: `SAFE-M${i}`,
      place: 'patio',
      status: 'pendiente',
      createdAt: '2026-11-29T11:50:00.000Z',
    })),
    // 1 critical open in class with 120m waiting time
    {
      id: 'SAFE-CRIT',
      place: 'class',
      status: 'pendiente',
      priority: 'critica',
      createdAt: '2026-11-29T10:00:00.000Z',
    },
  ];

  const mOpen = computeHeatmapModel(reports, { metric: 'open', nowMs });
  assert.equal(mOpen.bars[0].id, 'patio');
  assert.equal(mOpen.bars[0].percentWidth, 100);
  const classBar = mOpen.bars.find((b) => b.id === 'class');
  assert.equal(classBar.percentWidth, 4);
  const emptyBar = mOpen.bars.find((b) => b.id === 'canteen');
  assert.equal(emptyBar.percentWidth, 0);

  const mTotal = computeHeatmapModel(reports, { metric: 'total', nowMs });
  assert.equal(mTotal.bars[0].id, 'patio');

  const mCrit = computeHeatmapModel(reports, { metric: 'critical', nowMs });
  assert.equal(mCrit.bars[0].id, 'class');
  assert.equal(mCrit.bars[0].metricValue, 1);

  const mResp = computeHeatmapModel(reports, { metric: 'responseTime', nowMs });
  assert.equal(mResp.bars[0].id, 'class');
  assert.equal(mResp.bars[0].avgResponseMinutes, 120);
});

test('layer filtering (incidencias, bullying, profesorado) and structuredHelpCount work', () => {
  const reports = [
    { id: 'SAFE-L1', place: 'patio', status: 'pendiente', text: 'Se ríen y me dejan solo', createdAt: '2026-11-29T10:00:00.000Z' },
    { id: 'SAFE-L2', place: 'class', status: 'pendiente', structuredHelp: true, text: 'Ayuda inmediata', createdAt: '2026-11-29T10:05:00.000Z' },
    { id: 'SAFE-L3', place: 'canteen', status: 'pendiente', text: 'Falta agua en la fuente', createdAt: '2026-11-29T10:10:00.000Z' },
  ];

  const inc = computeHeatmapModel(reports, { layer: 'incidencias' });
  assert.equal(inc.kpis.totalFiltered, 3);

  const bul = computeHeatmapModel(reports, { layer: 'bullying' });
  assert.equal(bul.kpis.totalFiltered, 2);
  assert.equal(bul.zones.find((z) => z.id === 'class').structuredHelpCount, 1);
  assert.equal(bul.zones.find((z) => z.id === 'canteen').total, 0);

  const prof = computeHeatmapModel(reports, { layer: 'profesorado' });
  assert.equal(prof.kpis.totalFiltered, 3);
});

test('7x5 temporal matrix produces 35 cells, peakCell, and isRepeatedPattern when count >= 2', () => {
  // Use local timestamps constructed via Date(y, m, d, h, min) to avoid TZ flakiness
  const mondayRecess1 = new Date(2026, 10, 23, 11, 45).toISOString(); // Mon recess
  const mondayRecess2 = new Date(2026, 10, 23, 12, 0).toISOString();  // Mon recess
  const tuesdayEntry = new Date(2026, 10, 24, 8, 30).toISOString();   // Tue entry

  const model = computeHeatmapModel([
    { id: 'SAFE-T1', place: 'patio', status: 'pendiente', createdAt: mondayRecess1 },
    { id: 'SAFE-T2', place: 'patio', status: 'pendiente', createdAt: mondayRecess2 },
    { id: 'SAFE-T3', place: 'entrance', status: 'pendiente', createdAt: tuesdayEntry },
  ]);

  assert.equal(model.temporal.cells.length, DAYS_OF_WEEK.length * TIME_SLOTS.length);
  assert.equal(model.temporal.cells.length, 35);
  assert.equal(model.temporal.peakCell.day, 'mon');
  assert.equal(model.temporal.peakCell.slot, 'recess');
  assert.equal(model.temporal.peakCell.count, 2);
  assert.equal(model.temporal.peakCell.isRepeatedPattern, true);
  assert.equal(model.temporal.repeatPatternsCount, 1);
});

test('zone actions CRUD and toAnonymizedApiPayload strip all PII, report text, context, and action notes', () => {
  clearZoneActions();
  assert.deepEqual(readZoneActions(), []);

  addZoneAction({
    zoneId: 'Comedor',
    actionType: 'guard',
    note: 'Secret operational note mentioning Leo 2B',
  });
  const actions = readZoneActions();
  assert.equal(actions.length, 1);
  assert.equal(actions[0].zoneId, 'canteen');

  const reports = [
    {
      id: 'SAFE-PII1',
      place: 'canteen',
      status: 'pendiente',
      text: 'Texto privado de alumno Juan Perez en comedor',
      context: 'Juan Perez - 4B',
      createdAt: '2026-11-29T13:00:00.000Z',
    },
  ];
  const model = computeHeatmapModel(reports, {}, actions);
  const payload = toAnonymizedApiPayload(model);
  const serialized = JSON.stringify(payload);

  assert.equal(serialized.includes('Juan Perez'), false, 'must not leak student name');
  assert.equal(serialized.includes('Texto privado'), false, 'must not leak report text');
  assert.equal(serialized.includes('Secret operational note'), false, 'must not leak action note');
  assert.equal(payload.zones.find((z) => z.id === 'canteen').recentActions[0].note, undefined);

  clearZoneActions();
  assert.deepEqual(readZoneActions(), []);
});

// ============================================================================
// 5. api/heatmap.js — HTTP Method, Auth, Headers, Filtering & Zero PII
// ============================================================================

test('api/heatmap.js enforces 405, 401, Bearer & X-Staff-Token auth, security headers, query filters, and zero PII', () => {
  __clearReportsForTests();
  try {
    // 405 on POST
    const res405 = createMockRes();
    heatmapHandler({ method: 'POST', headers: {} }, res405);
    assert.equal(res405.statusCode, 405);
    assert.equal(res405.headers['cache-control'], 'no-store');
    assert.equal(res405.headers['x-content-type-options'], 'nosniff');

    // 401 without token
    const res401a = createMockRes();
    heatmapHandler({ method: 'GET', headers: {} }, res401a);
    assert.equal(res401a.statusCode, 401);

    // 401 with wrong token
    const res401b = createMockRes();
    heatmapHandler({ method: 'GET', headers: { 'x-staff-token': 'WRONG' } }, res401b);
    assert.equal(res401b.statusCode, 401);

    // Seed two reports via api/reports.js POST
    const postRes1 = createMockRes();
    reportsHandler(
      {
        method: 'POST',
        body: {
          id: 'SAFE-HM01',
          place: 'canteen',
          priority: 'critica',
          recipient: 'guidance',
          text: 'CONFIDENTIAL_STUDENT_STORY_ALPHA',
          context: 'CONFIDENTIAL_CLASS_3A',
        },
      },
      postRes1
    );
    assert.equal(postRes1.statusCode, 201);

    const postRes2 = createMockRes();
    reportsHandler(
      {
        method: 'POST',
        body: {
          id: 'SAFE-HM02',
          place: 'patio',
          priority: 'normal',
          recipient: 'director',
          text: 'CONFIDENTIAL_STUDENT_STORY_BETA',
          context: 'CONFIDENTIAL_CLASS_5B',
        },
      },
      postRes2
    );
    assert.equal(postRes2.statusCode, 201);

    // 200 with X-Staff-Token + security headers + zero PII
    const res200a = createMockRes();
    heatmapHandler(
      { method: 'GET', url: '/api/heatmap', headers: { 'x-staff-token': 'CONTIGO' } },
      res200a
    );
    assert.equal(res200a.statusCode, 200);
    assert.equal(res200a.headers['cache-control'], 'no-store');
    assert.equal(res200a.headers['x-content-type-options'], 'nosniff');
    assert.equal(res200a.body.includes('CONFIDENTIAL_STUDENT_STORY'), false);
    assert.equal(res200a.body.includes('CONFIDENTIAL_CLASS'), false);
    const dataA = res200a.parsed();
    assert.equal(dataA.ok, true);
    assert.equal(dataA.heatmap.kpis.totalFiltered, 2);

    // 200 with Authorization: Bearer + query param filtering (severity=critica)
    const res200b = createMockRes();
    heatmapHandler(
      {
        method: 'GET',
        url: '/api/heatmap?severity=critica&scaleMode=relative',
        headers: { authorization: 'Bearer CONTIGO' },
      },
      res200b
    );
    assert.equal(res200b.statusCode, 200);
    const dataB = res200b.parsed();
    assert.equal(dataB.heatmap.kpis.totalFiltered, 1);
    assert.equal(dataB.heatmap.meta.scaleMode, 'relative');
    assert.equal(dataB.heatmap.zones.find((z) => z.id === 'canteen').level, 'critical');
  } finally {
    __clearReportsForTests();
  }
});

// ============================================================================
// 6. UI, Accessibility & i18n Integrity
// ============================================================================

test('index.html #screen-teacher-panel has all required heatmap landmarks and zero anti-patterns', () => {
  const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
  const tpStart = html.indexOf('id="screen-teacher-panel"');
  assert.ok(tpStart > 0, '#screen-teacher-panel must exist');
  const tpEnd = html.indexOf('</section>', html.indexOf('teacher-inbox-list', tpStart));
  const tpSection = html.slice(tpStart, tpEnd + 10);

  const requiredIds = [
    'teacher-heatmap-section',
    'hm-iso-svg',
    'hm-zone-buttons',
    'hm-bars-list',
    'hm-temporal-grid',
    'hm-detail-panel',
    'form-hm-action',
    'teacher-zone-filter-bar',
    'teacher-hotspot-bars',
  ];
  for (const id of requiredIds) {
    assert.ok(tpSection.includes(`id="${id}"`), `#${id} must exist inside #screen-teacher-panel`);
  }

  assert.equal(/role="tab"/i.test(tpSection), false, 'no role="tab" inside heatmap/teacher panel');
  assert.equal(/<div[^>]+role="button"/i.test(tpSection), false, 'no <div role="button"> inside teacher panel');

  const thJs = fs.readFileSync(path.join(ROOT, 'src/js/modules/teacher-heatmap.js'), 'utf8');
  const heJs = fs.readFileSync(path.join(ROOT, 'src/js/modules/heatmap-engine.js'), 'utf8');
  assert.equal(/window\.prompt\s*\(/.test(thJs + heJs), false, 'no window.prompt in heatmap code');
  assert.equal(/role=["']tab["']/.test(thJs), false, 'no role="tab" generated in teacher-heatmap.js');
});

test('every hm_* and place_canteen key exists in all 7 locales and all 7 locales have identical key sets', async () => {
  const locales = {};
  for (const lang of LANGS) {
    locales[lang] = (await import(`../src/js/services/locales/${lang}.js`)).default;
  }

  const esKeys = Object.keys(locales.es).sort();
  for (const lang of LANGS.slice(1)) {
    const langKeys = Object.keys(locales[lang]).sort();
    assert.deepEqual(langKeys, esKeys, `Locale ${lang} key set must match es`);
  }

  const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
  const tpStart = html.indexOf('id="screen-teacher-panel"');
  const tpEnd = html.indexOf('</section>', html.indexOf('teacher-inbox-list', tpStart));
  const tpHtml = html.slice(tpStart, tpEnd + 10);
  const thJs = fs.readFileSync(path.join(ROOT, 'src/js/modules/teacher-heatmap.js'), 'utf8');
  const tpJs = fs.readFileSync(path.join(ROOT, 'src/js/modules/teacher-panel.js'), 'utf8');

  const referencedKeys = new Set(['place_canteen']);
  for (const m of tpHtml.matchAll(/data-i18n(?:-[a-z-]+)?="([^"]+)"/g)) {
    if (m[1].startsWith('hm_') || m[1] === 'place_canteen') referencedKeys.add(m[1]);
  }
  for (const src of [thJs, tpJs]) {
    for (const m of src.matchAll(/\bt(?:Safe)?\(\s*'([a-z0-9_]+)'/g)) {
      if (m[1].startsWith('hm_') || m[1] === 'place_canteen') referencedKeys.add(m[1]);
    }
  }
  for (const lvl of ['none', 'low', 'medium', 'high', 'critical']) referencedKeys.add(`hm_level_${lvl}`);
  for (const day of DAYS_OF_WEEK) referencedKeys.add(`hm_day_${day}`);
  for (const slot of TIME_SLOTS) referencedKeys.add(`hm_slot_${slot.id}`);
  for (const z of SCHOOL_ZONES) referencedKeys.add(z.shortKey);
  for (const a of ['guard', 'observe', 'guidance', 'tea_calm']) referencedKeys.add(`hm_action_${a}`);

  for (const key of referencedKeys) {
    for (const lang of LANGS) {
      const val = locales[lang][key];
      assert.equal(
        typeof val === 'string' && val.trim().length > 0,
        true,
        `Missing or empty i18n key "${key}" in locale "${lang}"`
      );
    }
  }
});


test('resolving alerts dynamically cools down zone level and active critical status', () => {
  const reports = [
    { id: 'SAFE-D1', place: 'hallways', status: 'pendiente', priority: 'critica', createdAt: '2026-11-29T10:00:00.000Z' },
    { id: 'SAFE-D2', place: 'patio', status: 'pendiente', priority: 'normal', createdAt: '2026-11-29T10:01:00.000Z' },
    { id: 'SAFE-D3', place: 'patio', status: 'pendiente', priority: 'normal', createdAt: '2026-11-29T10:02:00.000Z' },
    { id: 'SAFE-D4', place: 'patio', status: 'pendiente', priority: 'normal', createdAt: '2026-11-29T10:03:00.000Z' },
    { id: 'SAFE-D5', place: 'patio', status: 'pendiente', priority: 'normal', createdAt: '2026-11-29T10:04:00.000Z' },
  ];

  // Initially hallways is critical (1 open critical) and patio is high (4 open normal)
  let model = computeHeatmapModel(reports, { scaleMode: 'fixed', metric: 'open' });
  assert.equal(model.zones.find((z) => z.id === 'hallways').level, 'critical');
  assert.equal(model.zones.find((z) => z.id === 'hallways').openCritical, 1);
  assert.equal(model.zones.find((z) => z.id === 'patio').level, 'high');
  assert.equal(model.kpis.openCriticalCount, 1);

  // Resolve hallways critical + 2 patio alerts => hallways cools to none, patio cools to medium (2 open)
  reports[0].status = 'resuelto';
  reports[1].status = 'resuelto';
  reports[2].status = 'resuelto';
  model = computeHeatmapModel(reports, { scaleMode: 'fixed', metric: 'open' });
  assert.equal(model.zones.find((z) => z.id === 'hallways').level, 'none');
  assert.equal(model.zones.find((z) => z.id === 'hallways').hasCritical, false);
  assert.equal(model.zones.find((z) => z.id === 'patio').level, 'medium');
  assert.equal(model.kpis.openCriticalCount, 0);

  // Resolve 1 more patio alert => patio cools to low (1 open)
  reports[3].status = 'resuelto';
  model = computeHeatmapModel(reports, { scaleMode: 'fixed', metric: 'open' });
  assert.equal(model.zones.find((z) => z.id === 'patio').level, 'low');

  // Resolve last patio alert => patio cools to none (0 open)
  reports[4].status = 'resuelto';
  model = computeHeatmapModel(reports, { scaleMode: 'fixed', metric: 'open' });
  assert.equal(model.zones.find((z) => z.id === 'patio').level, 'none');
});
