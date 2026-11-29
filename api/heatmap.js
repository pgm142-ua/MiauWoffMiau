import crypto from 'node:crypto';
import { getStoredReportsSnapshot } from './reports.js';
import {
  computeHeatmapModel,
  toAnonymizedApiPayload,
} from '../src/js/modules/heatmap-engine.js';

function setSecurityHeaders(res) {
  res.setHeader?.('Content-Type', 'application/json; charset=utf-8');
  res.setHeader?.('Cache-Control', 'no-store');
  res.setHeader?.('X-Content-Type-Options', 'nosniff');
}

function json(res, status, payload) {
  setSecurityHeaders(res);
  if (typeof res.status === 'function' && typeof res.json === 'function') {
    return res.status(status).json(payload);
  }
  res.statusCode = status;
  res.end(JSON.stringify(payload));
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
    return String(req.query[key]).trim();
  }
  if (typeof req?.url === 'string' && req.url.includes('?')) {
    try {
      const url = new URL(req.url, 'http://localhost');
      return (url.searchParams.get(key) || '').trim();
    } catch {
      return '';
    }
  }
  return '';
}

export default function handler(req, res) {
  setSecurityHeaders(res);
  const method = String(req?.method || 'GET').toUpperCase();

  if (method !== 'GET') {
    return json(res, 405, { error: 'METHOD_NOT_ALLOWED' });
  }

  if (!isAuthorizedStaff(req)) {
    return json(res, 401, { error: 'UNAUTHORIZED' });
  }

  const options = {
    period: getQueryParam(req, 'period') || undefined,
    layer: getQueryParam(req, 'layer') || undefined,
    status: getQueryParam(req, 'status') || undefined,
    severity: getQueryParam(req, 'severity') || undefined,
    recipient: getQueryParam(req, 'recipient') || undefined,
    metric: getQueryParam(req, 'metric') || undefined,
    scaleMode: getQueryParam(req, 'scaleMode') || undefined,
  };

  const reports = getStoredReportsSnapshot();
  const model = computeHeatmapModel(reports, options);
  return json(res, 200, { ok: true, heatmap: toAnonymizedApiPayload(model) });
}
