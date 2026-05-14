import 'dotenv/config';
import { Client, Events, GatewayIntentBits } from 'discord.js';

const OLLAMA_URL = 'http://localhost:11434/api/generate';
const MODEL = 'llama3.2:3b';

const client = new Client({
  intents: [
    GatewayIntentBits.Guilds,
    GatewayIntentBits.GuildMessages,
    GatewayIntentBits.MessageContent
  ]
});

client.once(Events.ClientReady, (readyClient) => {
  console.log(`Ready! Logged in as ${readyClient.user.tag}`);
});

client.on('messageCreate', async (message) => {
  if (message.author.bot || !client.user) return;
  if (!message.mentions.has(client.user.id)) return;

  const content = message.content
    .replace(new RegExp(`<@!?${client.user.id}>`, 'g'), '')
    .trim();

  if (!content) return;
  console.log('[incoming]', content);

  try {
    const parsed = await parseDateTime(content);

    if (!parsed) {
      const reply = await regularResponse(content);
      await message.reply({ content: reply });
      return;
    }

    console.log('[parsed date range]', parsed);
    const busySlots = await fetchFreeBusy(parsed.timeMin, parsed.timeMax);
    const label = typeof parsed.readableRange === 'string'
      ? parsed.readableRange
      : formatRange(parsed.timeMin, parsed.timeMax);
    const reply = formatAvailability(busySlots, label);
    await message.reply({ content: reply });
  } catch (error) {
    console.error('[messageCreate]', error);
    await message.reply({ content: "Something went wrong. Try again." });
  }
});

/**
 * Ask the LLM whether the user's message contains a date/time query.
 * Returns { timeMin, timeMax, readableRange } if a date is found, or null otherwise.
 */
async function parseDateTime(content) {
  const now = new Date();
  const tzOffset = now.toLocaleString('en-US', { timeZoneName: 'longOffset' }).split(' ').pop();
  const tzName = Intl.DateTimeFormat().resolvedOptions().timeZone;

  const response = await fetch(OLLAMA_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      model: MODEL,
      stream: false,
      prompt: [
        'You are a strict JSON-only parser.',
        `Current date/time: ${now.toISOString()} (local timezone: ${tzName}, offset: ${tzOffset}).`,
        'All times in the user message are in their LOCAL timezone.',
        `Use the offset ${tzOffset} in the ISO 8601 timestamps — do NOT use "Z" (UTC).`,
        'Rules for interpreting the message:',
        '- "free in the next hour means timeMin is the current time and timeMax is one hour from now.',
        '- "after X" or "from X" means timeMin = X, timeMax = 11:59 PM that day.',
        '- "before X" or "until X" means timeMin = 12:00 AM that day, timeMax = X.',
        '- A bare number like "5" defaults to PM if between 1–6, AM if between 7–11.',
        '- Seconds must be 00–59. Never use 60.',
        'If the message asks about a specific date or time, respond with a JSON object containing:',
        `  "timeMin" (ISO 8601 with offset ${tzOffset}), "timeMax" (ISO 8601 with offset ${tzOffset}), "readableRange" (short human-friendly string like "tomorrow 5–11:59 PM").`,
        'If the message does NOT mention a date or time, respond with exactly: {}',
        'OUTPUT ONLY RAW JSON. No markdown, no explanation.',
        '',
        `Message: ${content}`
      ].join('\n')
    })
  });

  const data = await response.json();
  const raw = data.response?.trim();
  if (!raw) return null;

  const json = extractJSON(raw);
  if (!json || !json.timeMin || !json.timeMax) return null;

  json.timeMin = sanitizeISO(json.timeMin);
  json.timeMax = sanitizeISO(json.timeMax);
  if (!json.timeMin || !json.timeMax) return null;

  return json;
}

/**
 * Generate a conversational response for non-scheduling messages.
 */
async function regularResponse(content) {
  const response = await fetch(OLLAMA_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      model: MODEL,
      stream: false,
      prompt: `Reply to the following in a teenager tiktok non-challant accent: ${content}`
    })
  });

  const data = await response.json();
  return data.response?.trim() || "I don't have a response for that.";
}

/**
 * Query Andrew's calendar API for busy slots in the given range.
 * Returns an array of { start, end } objects.
 */
async function fetchFreeBusy(timeMin, timeMax) {
  const url = `https://andrew-api.vercel.app/freebusy?timeMin=${encodeURIComponent(timeMin)}&timeMax=${encodeURIComponent(timeMax)}`;
  const response = await fetch(url);

  if (!response.ok) {
    throw new Error(`Calendar API error: ${response.status} ${response.statusText}`);
  }

  const data = await response.json();
  const calendars = data.calendars;
  if (!calendars) return [];

  const first = Object.values(calendars)[0];
  return first?.busy ?? [];
}

/**
 * Turn raw busy slots into a human-readable availability message.
 */
function formatAvailability(busySlots, readableRange) {
  if (!busySlots.length) {
    return `Andrew is **free** during ${readableRange}.`;
  }

  const formatted = busySlots.map((slot) => {
    const start = new Date(slot.start).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });
    const end = new Date(slot.end).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });
    return `• ${start} – ${end}`;
  }).join('\n');

  return `Andrew is **busy** during ${readableRange}:\n${formatted}`;
}

/**
 * Fix common LLM timestamp mistakes (e.g. seconds=60) and validate.
 * Returns a valid ISO string or null.
 */
function sanitizeISO(iso) {
  if (typeof iso !== 'string') return null;
  const fixed = iso.replace(/(\d{2}:\d{2}):60/, '$1:59');
  const d = new Date(fixed);
  return isNaN(d.getTime()) ? null : fixed;
}

/**
 * Build a human-readable time range from two ISO timestamps.
 */
function formatRange(timeMin, timeMax) {
  const opts = { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' };
  const start = new Date(timeMin).toLocaleString('en-US', opts);
  const end = new Date(timeMax).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });
  return `${start} – ${end}`;
}

/**
 * Extract the first balanced JSON object from a string.
 * Handles LLM responses that append extra tokens after the closing brace.
 */
function extractJSON(text) {
  const start = text.indexOf('{');
  if (start === -1) return null;

  let depth = 0;
  for (let i = start; i < text.length; i++) {
    if (text[i] === '{') depth++;
    else if (text[i] === '}') depth--;
    if (depth === 0) {
      try {
        return JSON.parse(text.slice(start, i + 1));
      } catch {
        return null;
      }
    }
  }
  return null;
}

client.login(process.env.DISCORD_TOKEN);
