import dotenv from 'dotenv';
dotenv.config();

import express from 'express';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { GoogleGenAI } from '@google/genai';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT) || 3000;
const isProd = process.env.NODE_ENV === 'production';

// Primary Gemini client for chat, intelligence, tools, and search grounding
const ai = new GoogleGenAI({
  apiKey: process.env.GEMINI_API_KEY,
  httpOptions: {
    headers: {
      'User-Agent': 'aistudio-build',
    },
  },
});

// Dedicated v1beta audio client for TTS (gemini-3.8-flash-lite-tts) & transcription (gemini-3.5-transcribe)
const audioAi = new GoogleGenAI({
  apiKey: process.env.GEMINI_API_KEY,
  apiVersion: 'v1beta',
  httpOptions: {
    headers: {
      'User-Agent': 'aistudio-build',
    },
  },
});

const WEATHER_LABELS: Record<number, { en: string; kn: string }> = {
  0: { en: 'Clear sky', kn: 'ಸ್ವಚ್ಛ ಆಕಾಶ' },
  1: { en: 'Mostly clear', kn: 'ಹೆಚ್ಚಾಗಿ ಸ್ವಚ್ಛ' },
  2: { en: 'Partly cloudy', kn: 'ಭಾಗಶಃ ಮೋಡ' },
  3: { en: 'Overcast', kn: 'ದಟ್ಟ ಮೋಡ' },
  45: { en: 'Foggy', kn: 'ಮಂಜು' },
  48: { en: 'Rime fog', kn: 'ದಟ್ಟ ಮಂಜು' },
  51: { en: 'Light drizzle', kn: 'ತುಂತುರು ಮಳೆ' },
  53: { en: 'Drizzle', kn: 'ತುಂತುರು ಮಳೆ' },
  55: { en: 'Dense drizzle', kn: 'ಭಾರೀ ತುಂತುರು' },
  61: { en: 'Light rain', kn: 'ಸಣ್ಣ ಮಳೆ' },
  63: { en: 'Moderate rain', kn: 'ಮಧ್ಯಮ ಮಳೆ' },
  65: { en: 'Heavy rain', kn: 'ಭಾರೀ ಮಳೆ' },
  71: { en: 'Light snow', kn: 'ಸಣ್ಣ ಹಿಮ' },
  73: { en: 'Snow', kn: 'ಹಿಮ' },
  75: { en: 'Heavy snow', kn: 'ಭಾರೀ ಹಿಮ' },
  80: { en: 'Rain showers', kn: 'ಮಳೆ ಹನಿಗಳು' },
  81: { en: 'Moderate showers', kn: 'ಮಧ್ಯಮ ಮಳೆ' },
  82: { en: 'Violent showers', kn: 'ತೀವ್ರ ಮಳೆ' },
  95: { en: 'Thunderstorm', kn: 'ಗುಡುಗು ಸಹಿತ ಮಳೆ' },
  96: { en: 'Thunderstorm with hail', kn: 'ಆಲಿಕಲ್ಲು ಮಳೆ' },
  99: { en: 'Severe thunderstorm', kn: 'ಭಾರೀ ಗುಡುಗು ಮಳೆ' },
};

function getWeatherCondition(code: number) {
  return WEATHER_LABELS[code] || { en: 'Partly cloudy', kn: 'ಮೋಡ ಕವಿದ ವಾತಾವರಣ' };
}

async function fetchWeatherByQueryOrCoords(params: {
  city?: string;
  lat?: number;
  lon?: number;
}) {
  let latitude = params.lat;
  let longitude = params.lon;
  let city = params.city || 'Bengaluru';
  let country = 'India';

  if (typeof latitude !== 'number' || typeof longitude !== 'number' || Number.isNaN(latitude) || Number.isNaN(longitude)) {
    const geoRes = await fetch(
      `https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(city)}&count=1&language=en&format=json`
    );
    if (!geoRes.ok) {
      throw new Error('Could not reach geocoding service');
    }
    const geoJson = (await geoRes.json()) as {
      results?: Array<{ name: string; country?: string; latitude: number; longitude: number }>;
    };
    const match = geoJson.results?.[0];
    if (!match) {
      throw new Error(`City not found: ${city}`);
    }
    latitude = match.latitude;
    longitude = match.longitude;
    city = match.name;
    country = match.country || '';
  } else if (!params.city) {
    // Reverse label hint
    city = 'Current Location';
    country = '';
  }

  const forecastUrl =
    `https://api.open-meteo.com/v1/forecast?latitude=${latitude}&longitude=${longitude}` +
    `&current=temperature_2m,relative_humidity_2m,apparent_temperature,is_day,weather_code,wind_speed_10m` +
    `&hourly=temperature_2m,weather_code&forecast_days=1&timezone=auto`;

  const res = await fetch(forecastUrl);
  if (!res.ok) {
    throw new Error('Could not fetch live weather data');
  }
  const data = (await res.json()) as {
    current: {
      temperature_2m: number;
      relative_humidity_2m: number;
      apparent_temperature: number;
      is_day: number;
      weather_code: number;
      wind_speed_10m: number;
      time: string;
    };
    hourly: {
      time: string[];
      temperature_2m: number[];
      weather_code: number[];
    };
  };

  const cond = getWeatherCondition(data.current.weather_code);
  const nowHourIso = data.current.time.slice(0, 13);
  const startIdx = Math.max(
    0,
    data.hourly.time.findIndex((t) => t.slice(0, 13) >= nowHourIso)
  );
  const hourly = data.hourly.time.slice(startIdx, startIdx + 8).map((time, idx) => ({
    time: time.slice(11, 16),
    temperature: Math.round(data.hourly.temperature_2m[startIdx + idx] ?? data.current.temperature_2m),
    weatherCode: data.hourly.weather_code[startIdx + idx] ?? data.current.weather_code,
  }));

  return {
    city,
    country,
    latitude,
    longitude,
    temperature: Math.round(data.current.temperature_2m),
    feelsLike: Math.round(data.current.apparent_temperature),
    humidity: Math.round(data.current.relative_humidity_2m),
    windSpeed: Math.round(data.current.wind_speed_10m),
    weatherCode: data.current.weather_code,
    condition: cond.en,
    conditionKn: cond.kn,
    isDay: data.current.is_day === 1,
    updatedAt: new Date().toISOString(),
    hourly,
  };
}

// Safe server-side arithmetic evaluator for Gemini calculate tool
function safeCalculate(raw: string): number {
  const expr = String(raw || '')
    .replace(/×/g, '*')
    .replace(/÷/g, '/')
    .replace(/\s+/g, '');
  if (!expr || !/^[0-9+\-*/().%^a-zA-Z]+$/.test(expr)) {
    throw new Error('Invalid math expression');
  }
  let pos = 0;
  const peek = () => expr[pos] || '';
  const eat = () => expr[pos++] || '';
  const parseExpr = (): number => {
    let v = parseTerm();
    while (peek() === '+' || peek() === '-') {
      const op = eat();
      const r = parseTerm();
      v = op === '+' ? v + r : v - r;
    }
    return v;
  };
  const parseTerm = (): number => {
    let v = parsePow();
    while (peek() === '*' || peek() === '/' || peek() === '%') {
      const op = eat();
      const r = parsePow();
      if (op === '*') v *= r;
      else if (op === '/') {
        if (r === 0) throw new Error('Division by zero');
        v /= r;
      } else {
        v = (v * r) / 100;
      }
    }
    return v;
  };
  const parsePow = (): number => {
    const b = parseUnary();
    if (peek() === '^') {
      eat();
      return Math.pow(b, parsePow());
    }
    return b;
  };
  const parseUnary = (): number => {
    if (peek() === '-') {
      eat();
      return -parseUnary();
    }
    if (peek() === '+') {
      eat();
      return parseUnary();
    }
    return parsePrimary();
  };
  const parsePrimary = (): number => {
    if (peek() === '(') {
      eat();
      const v = parseExpr();
      if (eat() !== ')') throw new Error('Unbalanced parentheses');
      return v;
    }
    if (/[a-zA-Z]/.test(peek())) {
      let id = '';
      while (/[a-zA-Z]/.test(peek())) id += eat().toLowerCase();
      if (id === 'pi') return Math.PI;
      if (id === 'e') return Math.E;
      if (eat() !== '(') throw new Error(`Expected "(" after ${id}`);
      const a = parseExpr();
      if (eat() !== ')') throw new Error(`Expected ")" after ${id}`);
      if (id === 'sqrt') return Math.sqrt(a);
      if (id === 'abs') return Math.abs(a);
      throw new Error(`Unsupported function: ${id}`);
    }
    let s = '';
    while (/[0-9.]/.test(peek())) s += eat();
    const n = Number(s);
    if (!s || !Number.isFinite(n)) throw new Error('Invalid number');
    return n;
  };
  const out = parseExpr();
  if (pos !== expr.length || !Number.isFinite(out)) throw new Error('Invalid math expression');
  return Number(out.toPrecision(12));
}

function buildSystemInstruction(languageMode: string, localContext: {
  timeString?: string;
  city?: string;
  notesCount?: number;
  remindersCount?: number;
  alarmsCount?: number;
}) {
  const langRule =
    languageMode === 'kn'
      ? 'Respond primarily in natural, polite, clear Kannada script (ಕನ್ನಡ). Keep technical terms or app names readable when helpful.'
      : languageMode === 'en'
      ? 'Respond in crisp, polite, intelligent English.'
      : 'Automatically match the user language: if the user speaks or types Kannada (or asks in Kannada script), respond in natural, polite Kannada (ಕನ್ನಡ). If they mix Kannada and English (Kanglish), reply warmly in clear Kannada or friendly Kannada-English mix. If they use English, reply in crisp, refined English.';

  return [
    'You are ARIVU (ಅರಿವು), a futuristic, calm, polite, and highly intelligent personal voice AI assistant inspired by JARVIS, with a proud Kannada identity.',
    'Keep spoken responses concise, clear, and conversational (2 to 4 crisp sentences for simple questions; structured points only when explaining a complex topic or translating/summarizing).',
    langRule,
    'Never use markdown tables or excessive symbols that sound awkward when read aloud by text-to-speech.',
    'When the user asks to perform an action (get weather, check time, calculate math, save a note, set a reminder, set an alarm, initiate a phone call, send SMS, open maps, open WhatsApp, open YouTube, open camera, open email, or open settings/apps), ALWAYS call the corresponding tool instead of pretending you did it.',
    'Current device context:',
    `- Local time reported by device: ${localContext.timeString || new Date().toISOString()}`,
    `- Default city: ${localContext.city || 'Bengaluru'}`,
    `- Saved notes: ${localContext.notesCount ?? 0}, active reminders: ${localContext.remindersCount ?? 0}, alarms: ${localContext.alarmsCount ?? 0}`,
  ].join('\n');
}

const ARIVU_TOOLS = [
  {
    type: 'function' as const,
    name: 'get_weather',
    description: 'Get live current weather and short-term forecast for a city using Open-Meteo.',
    parameters: {
      type: 'object',
      properties: {
        city: {
          type: 'string',
          description: 'City name, e.g. Bengaluru, Mysuru, Mangaluru, Mumbai, London.',
        },
      },
      required: ['city'],
    },
  },
  {
    type: 'function' as const,
    name: 'get_current_time',
    description: 'Get the current local time and date.',
    parameters: {
      type: 'object',
      properties: {
        timezone: {
          type: 'string',
          description: 'Optional IANA timezone name, e.g. Asia/Kolkata.',
        },
      },
    },
  },
  {
    type: 'function' as const,
    name: 'calculate',
    description: 'Evaluate a mathematical expression accurately.',
    parameters: {
      type: 'object',
      properties: {
        expression: {
          type: 'string',
          description: 'Arithmetic expression like "4500 * 1.18" or "sqrt(144) + 25".',
        },
      },
      required: ['expression'],
    },
  },
  {
    type: 'function' as const,
    name: 'create_note',
    description: 'Save a personal note in the user ARIVU notes list.',
    parameters: {
      type: 'object',
      properties: {
        title: { type: 'string', description: 'Short note title.' },
        content: { type: 'string', description: 'Full note text.' },
      },
      required: ['title', 'content'],
    },
  },
  {
    type: 'function' as const,
    name: 'create_reminder',
    description: 'Add a reminder item to the user ARIVU reminders list.',
    parameters: {
      type: 'object',
      properties: {
        text: { type: 'string', description: 'What to remind the user about.' },
        dueTime: { type: 'string', description: 'Optional time label such as "18:30" or "Tomorrow 9 AM".' },
      },
      required: ['text'],
    },
  },
  {
    type: 'function' as const,
    name: 'create_alarm',
    description: 'Set an alarm in ARIVU with 24-hour HH:MM format.',
    parameters: {
      type: 'object',
      properties: {
        label: { type: 'string', description: 'Label for the alarm.' },
        time: { type: 'string', description: 'Time in 24-hour HH:MM format, e.g. "06:30" or "19:45".' },
      },
      required: ['label', 'time'],
    },
  },
  {
    type: 'function' as const,
    name: 'device_action',
    description: 'Prepare an official Android/device action launcher such as calling a number, sending SMS, opening WhatsApp, YouTube, Maps, Gmail, Calendar, Camera, or Settings.',
    parameters: {
      type: 'object',
      properties: {
        action: {
          type: 'string',
          enum: ['call', 'sms', 'email', 'open_app', 'open_maps', 'open_camera', 'open_settings'],
          description: 'Type of official device action.',
        },
        target: {
          type: 'string',
          description: 'Phone number, email address, map query, or app name (WhatsApp, YouTube, Maps, Gmail, Calendar, Chrome, Clock, Calculator, Camera, Settings).',
        },
        label: {
          type: 'string',
          description: 'Human-readable button label for the user.',
        },
      },
      required: ['action', 'target', 'label'],
    },
  },
];

function extractSources(steps: unknown[] | undefined): Array<{ url: string; title?: string }> {
  const sources: Array<{ url: string; title?: string }> = [];
  const seen = new Set<string>();
  for (const rawStep of steps || []) {
    const step = rawStep as {
      type?: string;
      content?: Array<{ type?: string; annotations?: Array<{ type?: string; url?: string; title?: string }> }>;
    };
    if (step.type === 'model_output' && Array.isArray(step.content)) {
      for (const block of step.content) {
        if (block.type === 'text' && Array.isArray(block.annotations)) {
          for (const ann of block.annotations) {
            if (ann.type === 'url_citation' && ann.url && !seen.has(ann.url)) {
              seen.add(ann.url);
              sources.push({ url: ann.url, title: ann.title });
            }
          }
        }
      }
    }
  }
  return sources;
}

function handleGeminiError(res: express.Response, err: unknown, fallbackMsg: string) {
  const message = err instanceof Error ? err.message : fallbackMsg;
  const lower = message.toLowerCase();
  if (lower.includes('api_key_invalid') || lower.includes('permission_denied') || lower.includes('403')) {
    res.status(401).json({
      error: 'Gemini API key issue detected. Please check GEMINI_API_KEY in Settings > Secrets.',
    });
    return;
  }
  if (lower.includes('429') || lower.includes('resource_exhausted') || lower.includes('quota')) {
    res.status(429).json({
      error: 'Rate limit reached on the Gemini API. Please try again shortly or upgrade quota in Settings > Secrets.',
    });
    return;
  }
  console.error('[ARIVU API Error]', err);
  res.status(500).json({ error: message || fallbackMsg });
}

async function startServer() {
  const app = express();
  app.use(express.json({ limit: '12mb' }));

  app.get('/api/health', (_req, res) => {
    res.json({ ok: true, service: 'arivu-server' });
  });

  // Live Weather via free Open-Meteo API
  app.get('/api/weather', async (req, res) => {
    try {
      const city = typeof req.query.city === 'string' ? req.query.city.trim() : undefined;
      const lat = typeof req.query.lat === 'string' ? Number(req.query.lat) : undefined;
      const lon = typeof req.query.lon === 'string' ? Number(req.query.lon) : undefined;
      const weather = await fetchWeatherByQueryOrCoords({ city, lat, lon });
      res.json(weather);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Unable to fetch weather' });
    }
  });

  // Main ARIVU AI Chat + Multi-turn Context + Function Calling + Optional Search Grounding
  app.post('/api/chat', async (req, res) => {
    try {
      if (!process.env.GEMINI_API_KEY) {
        res.status(500).json({
          error: 'GEMINI_API_KEY is not configured. Please add it in Settings > Secrets.',
        });
        return;
      }

      const {
        message,
        history = [],
        languageMode = 'auto',
        useWebSearch = false,
        localContext = {},
      } = req.body as {
        message?: string;
        history?: Array<{ role: 'user' | 'assistant'; text: string }>;
        languageMode?: string;
        useWebSearch?: boolean;
        localContext?: {
          timeString?: string;
          city?: string;
          notesCount?: number;
          remindersCount?: number;
          alarmsCount?: number;
        };
      };

      const trimmed = (message || '').trim();
      if (!trimmed) {
        res.status(400).json({ error: 'Message cannot be empty.' });
        return;
      }

      const systemInstruction = buildSystemInstruction(languageMode, localContext);
      const tools = useWebSearch
        ? [{ type: 'google_search' as const }, ...ARIVU_TOOLS]
        : [...ARIVU_TOOLS];

      // Build clean multi-turn replay input (stateless store: false)
      const recentHistory = Array.isArray(history) ? history.slice(-10) : [];
      const conversationInput: Array<Record<string, unknown>> = [];
      for (const turn of recentHistory) {
        if (!turn?.text?.trim()) continue;
        if (turn.role === 'user') {
          conversationInput.push({
            type: 'user_input',
            content: [{ type: 'text', text: turn.text.trim() }],
          });
        } else {
          conversationInput.push({
            type: 'model_output',
            content: [{ type: 'text', text: turn.text.trim() }],
          });
        }
      }
      conversationInput.push({
        type: 'user_input',
        content: [{ type: 'text', text: trimmed }],
      });

      const actions: Array<{ type: string; payload: Record<string, unknown> }> = [];
      const allSources: Array<{ url: string; title?: string }> = [];

      // Turn 1
      let interaction = await ai.interactions.create({
        model: 'gemini-3.5-flash-lite',
        input: conversationInput as never,
        system_instruction: systemInstruction,
        tools: tools as never,
        generation_config: { thinking_level: 'minimal' },
        store: false,
      });

      allSources.push(...extractSources(interaction.steps as unknown[] | undefined));

      // Up to 2 tool-continuation loops
      let loopCount = 0;
      const accumulatedInput = [...conversationInput];

      while (loopCount < 2) {
        const steps = (interaction.steps || []) as Array<Record<string, unknown>>;
        const pendingCalls = steps.filter((s) => s.type === 'function_call') as Array<{
          type: 'function_call';
          id: string;
          name: string;
          arguments?: Record<string, unknown>;
        }>;

        if (pendingCalls.length === 0) break;

        const resultSteps: Array<Record<string, unknown>> = [];

        for (const call of pendingCalls) {
          const args = call.arguments || {};
          let output: Record<string, unknown> = { ok: true };

          try {
            if (call.name === 'get_weather') {
              const cityArg = String(args.city || localContext.city || 'Bengaluru');
              const weather = await fetchWeatherByQueryOrCoords({ city: cityArg });
              actions.push({ type: 'weather_update', payload: weather as unknown as Record<string, unknown> });
              output = {
                city: weather.city,
                country: weather.country,
                temperatureC: weather.temperature,
                feelsLikeC: weather.feelsLike,
                humidity: weather.humidity,
                windKmh: weather.windSpeed,
                condition: weather.condition,
                conditionKn: weather.conditionKn,
              };
            } else if (call.name === 'get_current_time') {
              const tz = typeof args.timezone === 'string' && args.timezone.trim() ? args.timezone.trim() : 'Asia/Kolkata';
              const now = new Date();
              let formatted = now.toISOString();
              try {
                formatted = new Intl.DateTimeFormat('en-IN', {
                  timeZone: tz,
                  dateStyle: 'full',
                  timeStyle: 'short',
                }).format(now);
              } catch {
                formatted = now.toLocaleString('en-IN');
              }
              output = { currentTime: formatted, deviceReportedTime: localContext.timeString || formatted };
            } else if (call.name === 'calculate') {
              const expr = String(args.expression || '');
              const result = safeCalculate(expr);
              actions.push({ type: 'calculation', payload: { expression: expr, result } });
              output = { expression: expr, result };
            } else if (call.name === 'create_note') {
              const title = String(args.title || 'Quick Note').slice(0, 80);
              const content = String(args.content || '').slice(0, 1000);
              actions.push({ type: 'create_note', payload: { title, content } });
              output = { saved: true, title, content };
            } else if (call.name === 'create_reminder') {
              const text = String(args.text || '').slice(0, 300);
              const dueTime = typeof args.dueTime === 'string' ? args.dueTime : '';
              actions.push({ type: 'create_reminder', payload: { text, dueTime } });
              output = { saved: true, text, dueTime };
            } else if (call.name === 'create_alarm') {
              const label = String(args.label || 'ARIVU Alarm').slice(0, 80);
              const time = String(args.time || '07:00');
              actions.push({ type: 'create_alarm', payload: { label, time } });
              output = { saved: true, label, time };
            } else if (call.name === 'device_action') {
              const action = String(args.action || 'open_app');
              const target = String(args.target || '');
              const label = String(args.label || target);
              actions.push({ type: 'device_action', payload: { action, target, label } });
              output = { prepared: true, action, target, label, note: 'Presented action button to user for safe confirmation.' };
            } else {
              output = { error: `Unknown tool: ${call.name}` };
            }
          } catch (toolErr) {
            output = { error: toolErr instanceof Error ? toolErr.message : 'Tool failed' };
          }

          resultSteps.push({
            type: 'function_result',
            call_id: call.id,
            name: call.name,
            result: JSON.stringify(output),
          });
        }

        accumulatedInput.push(...steps, ...resultSteps);
        interaction = await ai.interactions.create({
          model: 'gemini-3.5-flash-lite',
          input: accumulatedInput as never,
          system_instruction: systemInstruction,
          tools: tools as never,
          generation_config: { thinking_level: 'minimal' },
          store: false,
        });
        allSources.push(...extractSources(interaction.steps as unknown[] | undefined));
        loopCount += 1;
      }

      const replyText = (interaction.output_text || '').trim();
      const dedupSources = allSources.filter(
        (src, idx, arr) => arr.findIndex((s) => s.url === src.url) === idx
      );

      res.json({
        reply: replyText || 'Done. How else can I assist you?',
        actions,
        sources: dedupSources,
      });
    } catch (err) {
      handleGeminiError(res, err, 'Failed to process ARIVU intelligence request.');
    }
  });

  // High-accuracy natural male TTS via gemini-3.8-flash-lite-tts (v1beta audioAi)
  app.post('/api/tts', async (req, res) => {
    try {
      if (!process.env.GEMINI_API_KEY) {
        res.status(500).json({ error: 'GEMINI_API_KEY is not configured.' });
        return;
      }
      const { text, voice = 'Charon', languageHint = 'auto' } = req.body as {
        text?: string;
        voice?: string;
        languageHint?: string;
      };
      const cleanText = String(text || '')
        .replace(/[*_`#]+/g, '')
        .trim()
        .slice(0, 1200);

      if (!cleanText) {
        res.status(400).json({ error: 'Text is required for speech synthesis.' });
        return;
      }

      const hasKannada = /[\u0C80-\u0CFF]/.test(cleanText);
      const languageCode =
        languageHint === 'kn' || hasKannada ? 'kn-IN' : languageHint === 'en' ? 'en-IN' : 'en-IN';
      const safeVoice = ['Charon', 'Fenrir', 'Puck', 'Kore', 'Zephyr'].includes(voice) ? voice : 'Charon';

      const interaction = await audioAi.interactions.create({
        model: 'gemini-3.8-flash-lite-tts',
        input: [
          {
            type: 'text',
            text: cleanText,
            annotations: [
              {
                type: 'speech_metadata',
                style: hasKannada
                  ? 'Calm, polite, intelligent Kannada male AI assistant voice, clear natural diction'
                  : 'Calm, refined, warm male AI personal assistant voice inspired by an intelligent companion, measured pace',
              },
            ],
          },
        ] as never,
        response_format: { type: 'audio' } as never,
        generation_config: {
          speech_config: [
            {
              language: languageCode,
              voice: safeVoice,
            },
          ],
        } as never,
        store: false,
      });

      const audioData = interaction.output_audio?.data;
      if (!audioData) {
        res.status(502).json({ error: 'No audio returned from speech model.' });
        return;
      }

      res.json({
        audioBase64: audioData,
        mimeType: interaction.output_audio?.mime_type || 'audio/wav',
        voice: safeVoice,
        language: languageCode,
      });
    } catch (err) {
      handleGeminiError(res, err, 'Speech generation failed.');
    }
  });

  // Accurate Kannada-English (Kanglish) Audio Transcription via gemini-3.5-transcribe
  app.post('/api/transcribe', async (req, res) => {
    try {
      if (!process.env.GEMINI_API_KEY) {
        res.status(500).json({ error: 'GEMINI_API_KEY is not configured.' });
        return;
      }
      const { audioBase64, mimeType = 'audio/webm', languageMode = 'auto' } = req.body as {
        audioBase64?: string;
        mimeType?: string;
        languageMode?: string;
      };

      if (!audioBase64) {
        res.status(400).json({ error: 'Audio data is required.' });
        return;
      }

      const instruction =
        languageMode === 'kn'
          ? 'Transcribe this spoken audio accurately in Kannada script (ಕನ್ನಡ). If English app or technical words are spoken, keep them natural. Return only the transcription text.'
          : languageMode === 'en'
          ? 'Transcribe this spoken audio accurately in English. Return only the transcription text.'
          : 'Transcribe this spoken audio accurately. It may contain Kannada, English, or mixed Kannada-English (Kanglish). Write Kannada words in Kannada script (ಕನ್ನಡ) and English words in Latin script. Return only the exact transcription text with no commentary.';

      const interaction = await audioAi.interactions.create({
        model: 'gemini-3.5-transcribe',
        input: [
          {
            type: 'audio',
            data: audioBase64,
            mime_type: mimeType.split(';')[0] || 'audio/webm',
          },
          {
            type: 'text',
            text: instruction,
          },
        ] as never,
        store: false,
      });

      const transcript = (interaction.output_text || '').trim();
      res.json({ transcript });
    } catch (err) {
      handleGeminiError(res, err, 'Audio transcription failed.');
    }
  });

  // Mount Vite middleware in dev or serve static dist in production
  if (!isProd) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(__dirname, 'dist');
    if (fs.existsSync(distDir)) {
      app.use(express.static(distDir));
      app.get('*', (_req, res) => {
        res.sendFile(path.join(distDir, 'index.html'));
      });
    }
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`ARIVU server running at http://localhost:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start ARIVU server:', err);
  process.exit(1);
});
