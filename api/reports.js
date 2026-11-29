import crypto from 'node:crypto';

/**
 * NOTE: In-memory Map storage is intended for demo/development only.
 * In production, back this endpoint with a persistent KV store or database
 * so reports survive serverless cold starts and multi-instance scaling.
 */
const reports = new Map();

const ALLOWED_PATCH_STATUSES = new Set(['nuevo', 'en_revision', 'resuelto']);
const ALLOWED_POST_STATUSES = new Set(['nuevo', 'en_revision', 'resuelto', 'pendiente', 'seguimiento']);
const REPORT_ID_RE = /^SAFE-[A-Z0-9]{3,12}$/;
const MAX_TEXT_LENGTH = 2400;
const MAX_NOTE_LENGTH = 300;
const MAX_CONTEXT_LENGTH = 300;
const ANONYMOUS_PLACES = new Set(['patio', 'hallways', 'class', 'digital', 'entrance']);
const ANONYMOUS_RECIPIENTS = new Set(['guidance', 'tutor', 'director']);

function setSecurityHeaders(res) {
  res.setHeader?.('Content-Type', 'application/json; charset=utf-8');
  res.setHeader?.('Cache-Control', 'no-store');
  res.setHeader?.('X-Content-Type-Options', 'nosniff');
  res.setHeader?.('X-Storage-Mode', 'ephemeral-memory');
}

function json(res, status, payload) {
  setSecurityHeaders(res);
  if (typeof res.status === 'function' && typeof res.json === 'function') {
    return res.status(status).json(payload);
  }
  res.statusCode = status;
  res.end(JSON.stringify(payload));
}

function cleanText(value, max = MAX_TEXT_LENGTH) {
  return typeof value === 'string' ? value.trim().slice(0, max) : '';
}

function guidedMetadata(body) {
  const routine = cleanText(body.routine, 20);
  const observedDate = cleanText(body.observedDate, 10);
  const metadata = {
    ...(routine && { routine }),
    ...(body.source === 'family' && { source: 'family' }),
    ...(/^\d{4}-\d{2}-\d{2}$/.test(observedDate) && { observedDate }),
  };
  if (body.structuredHelp !== true) return metadata;
  const details = body.guidedDetails;
  if (!details || typeof details !== 'object') return { ...metadata, structuredHelp: true };

  const sensations = Array.isArray(details.sensations)
    ? details.sensations.slice(0, 6).map((value) => cleanText(value, 160)).filter(Boolean)
    : [];
  const scenes = Array.isArray(details.scenes)
    ? details.scenes.slice(0, 5).map((scene) => ({
      question: cleanText(scene?.question, 160),
      answer: cleanText(scene?.answer, 60),
    })).filter(({ question, answer }) => question && answer)
    : [];
  return {
    ...metadata,
    structuredHelp: true,
    guidedDetails: { sensations, scenes, routineLabel: cleanText(details.routineLabel, 120) },
  };
}

function normalizeId(value) {
  return cleanText(value, 30).toUpperCase();
}

function parseJsonBody(rawBody) {
  if (rawBody === undefined || rawBody === null || rawBody === '') {
    return { ok: true, data: {} };
  }
  if (typeof rawBody === 'object' && !Array.isArray(rawBody)) {
    return { ok: true, data: rawBody };
  }
  if (typeof rawBody === 'string') {
    const trimmed = rawBody.trim();
    if (!trimmed) return { ok: true, data: {} };
    try {
      const parsed = JSON.parse(trimmed);
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        return { ok: false };
      }
      return { ok: true, data: parsed };
    } catch {
      return { ok: false };
    }
  }
  return { ok: false };
}

function getHeader(req, name) {
  const headers = req?.headers;
  if (!headers || typeof headers !== 'object') return '';
  if (typeof headers.get === 'function') {
    return String(headers.get(name) || '');
  }
  const lower = name.toLowerCase();
  for (const [k, v] of Object.entries(headers)) {
    if (k.toLowerCase() === lower) {
      return Array.isArray(v) ? String(v[0] || '') : String(v || '');
    }
  }
  return '';
}

function extractStaffToken(req) {
  const direct = getHeader(req, 'x-staff-token').trim();
  if (direct) return direct;
  const auth = getHeader(req, 'authorization').trim();
  const bearerMatch = /^Bearer\s+(.+)$/i.exec(auth);
  return bearerMatch ? bearerMatch[1].trim() : '';
}

function isAuthorizedStaff(req) {
  const provided = extractStaffToken(req);
  const expected =
    typeof process.env.STAFF_ACCESS_TOKEN === 'string' && process.env.STAFF_ACCESS_TOKEN.trim()
      ? process.env.STAFF_ACCESS_TOKEN.trim()
      : 'CONTIGO';
  if (!provided) return false;
  const a = Buffer.from(provided, 'utf8');
  const b = Buffer.from(expected, 'utf8');
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

function getQueryParam(req, key) {
  if (req?.query && typeof req.query === 'object' && req.query[key] !== undefined) {
    return String(req.query[key]);
  }
  if (typeof req?.url === 'string' && req.url.includes('?')) {
    try {
      const url = new URL(req.url, 'http://localhost');
      return url.searchParams.get(key) || '';
    } catch {
      return '';
    }
  }
  return '';
}

function normalizeStatusHistory(entries, fallbackStatus, nowIso) {
  if (!Array.isArray(entries)) {
    return [{ status: fallbackStatus, at: nowIso, note: '' }];
  }
  return entries
    .filter((entry) => entry && typeof entry === 'object')
    .slice(-20)
    .map((entry) => ({
      status: cleanText(entry.status, 30) || fallbackStatus,
      at: cleanText(entry.at || entry.date, 40) || nowIso,
      note: cleanText(entry.note, MAX_NOTE_LENGTH),
    }));
}

function toSafeStudentView(report) {
  return {
    id: report.id,
    status: report.status,
    updatedAt: report.updatedAt,
    statusHistory: report.statusHistory.map(({ status, at, note }) => ({
      status,
      at,
      note,
    })),
  };
}

export default function handler(req, res) {
  setSecurityHeaders(res);
  const method = String(req?.method || 'GET').toUpperCase();

  if (method === 'POST') {
    const parsed = parseJsonBody(req?.body);
    if (!parsed.ok) {
      return json(res, 400, { error: 'INVALID_JSON' });
    }
    const body = parsed.data;
    const id = normalizeId(body.id);
    if (!REPORT_ID_RE.test(id)) {
      return json(res, 400, { error: 'INVALID_REPORT_CODE' });
    }
    const anonymous = body.anonymous === true;
    const rawText = typeof body.text === 'string' ? body.text.trim() : '';
    if (!rawText || rawText.length > MAX_TEXT_LENGTH) {
      return json(res, 400, { error: 'INVALID_TEXT' });
    }
    if (!anonymous && typeof body.context === 'string' && body.context.trim().length > MAX_CONTEXT_LENGTH) {
      return json(res, 400, { error: 'INVALID_CONTEXT' });
    }
    if (anonymous && (!ANONYMOUS_PLACES.has(body.place) || !ANONYMOUS_RECIPIENTS.has(body.recipient))) {
      return json(res, 400, { error: 'INVALID_ANONYMOUS_DESTINATION' });
    }
    const previous = reports.get(id);
    if (previous) {
      if (anonymous && previous.anonymous && previous.text === rawText &&
        previous.place === body.place && previous.recipient === body.recipient) {
        return json(res, 200, { ok: true, id });
      }
      return json(res, 409, { error: 'REPORT_ALREADY_EXISTS' });
    }

    const nowIso = new Date().toISOString();
    const initialStatus = anonymous ? 'pendiente' : ALLOWED_POST_STATUSES.has(body.status) ? body.status : 'nuevo';

    const record = {
      id,
      status: initialStatus,
      priority: body.priority === 'critica' ? 'critica' : 'normal',
      place: typeof body.place === 'string' ? cleanText(body.place, 30) : 'patio',
      recipient: cleanText(body.recipient, 30) || 'guidance',
      date: anonymous ? nowIso : cleanText(body.date, 40) || nowIso,
      createdAt: anonymous ? nowIso : cleanText(body.createdAt, 40) || nowIso,
      updatedAt: nowIso,
      text: rawText,
      context: anonymous ? '' : cleanText(body.context, MAX_CONTEXT_LENGTH),
      ...(anonymous ? { anonymous: true, contextKey: 'chat_anon_context' } : guidedMetadata(body)),
      statusHistory: normalizeStatusHistory(anonymous ? undefined : body.statusHistory, initialStatus, nowIso),
    };

    reports.set(id, record);
    return json(res, 201, { ok: true, id, status: record.status, updatedAt: record.updatedAt });
  }

  if (method === 'PATCH') {
    if (!isAuthorizedStaff(req)) {
      return json(res, 401, { error: 'UNAUTHORIZED' });
    }
    const parsed = parseJsonBody(req?.body);
    if (!parsed.ok) {
      return json(res, 400, { error: 'INVALID_JSON' });
    }
    const body = parsed.data;
    const id = normalizeId(body.id);
    if (!REPORT_ID_RE.test(id)) {
      return json(res, 400, { error: 'INVALID_REPORT_CODE' });
    }
    const report = reports.get(id);
    if (!report) {
      return json(res, 404, { error: 'REPORT_NOT_FOUND' });
    }
    if (!ALLOWED_PATCH_STATUSES.has(body.status)) {
      return json(res, 400, { error: 'INVALID_STATUS' });
    }

    const nowIso = new Date().toISOString();
    report.status = body.status;
    report.updatedAt = nowIso;
    report.statusHistory.push({
      status: body.status,
      at: nowIso,
      note: cleanText(body.note, MAX_NOTE_LENGTH),
    });
    report.statusHistory = report.statusHistory.slice(-20);

    return json(res, 200, { ok: true, report });
  }

  if (method === 'GET') {
    const id = normalizeId(getQueryParam(req, 'id'));
    if (id) {
      if (!REPORT_ID_RE.test(id)) {
        return json(res, 400, { error: 'INVALID_REPORT_CODE' });
      }
      const report = reports.get(id);
      if (!report) {
        return json(res, 404, { error: 'REPORT_NOT_FOUND' });
      }
      return json(res, 200, toSafeStudentView(report));
    }

    if (!isAuthorizedStaff(req)) {
      return json(res, 401, { error: 'UNAUTHORIZED' });
    }
    return json(res, 200, { ok: true, reports: Array.from(reports.values()) });
  }

  if (method === 'DELETE') {
    if (!isAuthorizedStaff(req)) {
      return json(res, 401, { error: 'UNAUTHORIZED' });
    }
    const parsed = parseJsonBody(req?.body);
    if (!parsed.ok) {
      return json(res, 400, { error: 'INVALID_JSON' });
    }
    const id = normalizeId(parsed.data?.id || getQueryParam(req, 'id'));
    if (id) {
      if (!REPORT_ID_RE.test(id)) {
        return json(res, 400, { error: 'INVALID_REPORT_CODE' });
      }
      if (!reports.has(id)) {
        return json(res, 404, { error: 'REPORT_NOT_FOUND' });
      }
      reports.delete(id);
      return json(res, 200, { ok: true, deletedCount: 1, id });
    }

    let deletedCount = 0;
    for (const [key, report] of reports.entries()) {
      if (report.status === 'resuelto') {
        reports.delete(key);
        deletedCount += 1;
      }
    }
    return json(res, 200, { ok: true, deletedCount });
  }

  return json(res, 405, { error: 'METHOD_NOT_ALLOWED' });
}

export function __clearReportsForTests() {
  reports.clear();
}

export function getStoredReportsSnapshot() {
  return Array.from(reports.values());
}
