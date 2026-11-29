import {
  VALID_LANGS,
  detectCrisis,
  detectSuggestedPlace,
  getCrisisReply,
} from './_lib/chat-engine.js';

const MAX_TEXT_LENGTH = 1200;
const DEFAULT_MODEL = 'gemini-2.5-flash';

const LANG_NAMES = {
  es: 'Spanish (Español)',
  ca: 'Catalan (Català)',
  en: 'English',
  fr: 'French (Français)',
  de: 'German (Deutsch)',
  pt: 'Portuguese (Português)',
  ar: 'Arabic (العربية)',
};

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

function parseGeminiJson(rawText) {
  const trimmed = String(rawText || '').trim();
  if (!trimmed) return null;
  const cleaned = trimmed
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim();
  try {
    const parsed = JSON.parse(cleaned);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : null;
  } catch {
    const start = cleaned.indexOf('{');
    const end = cleaned.lastIndexOf('}');
    if (start >= 0 && end > start) {
      try {
        const parsed = JSON.parse(cleaned.slice(start, end + 1));
        return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : null;
      } catch {
        return null;
      }
    }
    return null;
  }
}

function buildStoryPrompt(lang, text) {
  const langName = LANG_NAMES[lang] || LANG_NAMES.es;
  return [
    `Analyze the student daily story in ${langName} using Easy Read (Lectura Fácil): very short sentences, simple words, never judge or blame, never ask questions.`,
    'Return ONLY a valid JSON object matching this exact schema:',
    '{',
    '  "causes": [',
    '    {',
    '      "id": "cause-<category>-1",',
    '      "category": "social" | "exclusion" | "physical" | "digital" | "noise" | "internal" | "other",',
    '      "title": "short Easy Read title",',
    '      "easyReadText": "1-2 short clear sentences without questions",',
    '      "icon": "single representative emoji"',
    '    }',
    '  ],',
    '  "emotion": "calm" | "sad" | "scared" | "angry",',
    '  "place": "patio" | "hallways" | "class" | "entrance" | "digital",',
    '  "moment": "recreo" | "clase" | "pasillo" | "entrada" | "comedor" | "otro",',
    '  "alertLevel": "low" | "medium" | "high",',
    '  "supportMessage": "brief warm Easy Read message without questions"',
    '}',
    `Student story: ${text}`,
  ].join('\n');
}

export default async function handler(req, res) {
  setSecurityHeaders(res);
  if (String(req?.method || 'GET').toUpperCase() !== 'POST') {
    return json(res, 405, { error: 'METHOD_NOT_ALLOWED' });
  }

  const parsedBody = parseJsonBody(req?.body);
  if (!parsedBody.ok) {
    return json(res, 400, { error: 'INVALID_JSON', fallback: true });
  }

  const body = parsedBody.data;
  const text = typeof body.text === 'string' ? body.text.trim() : '';
  if (!text || text.length > MAX_TEXT_LENGTH) {
    return json(res, 400, { error: 'INVALID_TEXT', fallback: true });
  }

  const lang = VALID_LANGS.includes(body.lang) ? body.lang : 'es';

  if (detectCrisis(text)) {
    const crisisReply = getCrisisReply(lang);
    return json(res, 200, {
      ok: true,
      crisis: true,
      source: 'safety',
      analysis: {
        causes: [
          {
            id: 'cause-safety-1',
            category: 'internal',
            title: crisisReply,
            easyReadText: crisisReply,
            icon: '🆘',
          },
        ],
        emotion: 'scared',
        place: detectSuggestedPlace(text) || 'patio',
        moment: 'otro',
        alertLevel: 'high',
        supportMessage: crisisReply,
      },
    });
  }

  const apiKey = typeof process.env.GEMINI_API_KEY === 'string' ? process.env.GEMINI_API_KEY.trim() : '';
  if (!apiKey) {
    return json(res, 503, { error: 'AI_UNAVAILABLE', fallback: true });
  }

  const model =
    typeof process.env.GEMINI_MODEL === 'string' && process.env.GEMINI_MODEL.trim()
      ? process.env.GEMINI_MODEL.trim()
      : DEFAULT_MODEL;

  const prompt = buildStoryPrompt(lang, text);

  try {
    const response = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-goog-api-key': apiKey,
        },
        body: JSON.stringify({
          systemInstruction: {
            parts: [
              {
                text: 'Eres un asistente de protección infantil. No interrogues ni culpes. Devuelve únicamente JSON válido.',
              },
            ],
          },
          contents: [{ role: 'user', parts: [{ text: prompt }] }],
          generationConfig: { responseMimeType: 'application/json', temperature: 0.2 },
        }),
      }
    );

    if (!response.ok) {
      return json(res, 503, { error: 'AI_UNAVAILABLE', fallback: true });
    }

    const data = await response.json();
    const raw = data?.candidates?.[0]?.content?.parts?.map((part) => part.text || '').join('').trim();
    const analysis = parseGeminiJson(raw);

    if (!analysis || !Array.isArray(analysis.causes) || analysis.causes.length === 0) {
      return json(res, 503, { error: 'AI_INVALID_RESPONSE', fallback: true });
    }

    return json(res, 200, { ok: true, crisis: false, source: 'server', analysis });
  } catch {
    return json(res, 503, { error: 'AI_UNAVAILABLE', fallback: true });
  }
}
