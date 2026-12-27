/**
 * Deezer Live Lyrics Translation - Background Service Script
 * Fully compatible with Firefox MV3 & OpenRouter API v1
 * Configuration is read directly from the local 'config.json' file.
 */

const browserAPI = typeof browser !== 'undefined' ? browser : chrome;

/**
 * Reads the 'config.json' file.
 * Appends a timestamp query on each call to prevent caching (instantly reflects user file edits).
 */
async function getSettings() {
  try {
    const configUrl = browserAPI.runtime.getURL('config.json');
    const resp = await fetch(`${configUrl}?_t=${Date.now()}`);
    if (!resp.ok) {
      throw new Error(`Failed to load config.json (HTTP ${resp.status})`);
    }
    const config = await resp.json();
    return {
      apiKey: (config.apiKey || '').trim(),
      model: (config.model || '').trim(),
      targetLang: (config.targetLang || '').trim(),
      autoTranslate: Boolean(config.autoTranslate),
      customPrompt: (config.customPrompt || '').trim(),
      reasoningEffort: (config.reasoningEffort || 'none').trim().toLowerCase(),
      showSubtitles: true
    };
  } catch (err) {
    throw new Error(`Failed to read configuration file (config.json): ${err.message}`);
  }
}

/**
 * Validates configuration settings
 */
function validateSettings(settings) {
  if (!settings.apiKey) {
    throw new Error("Please open 'config.json' and enter your OpenRouter API key in the 'apiKey' field.");
  }
  if (!settings.model) {
    throw new Error("Please specify the 'model' field in 'config.json' (e.g., google/gemini-2.5-flash).");
  }
  if (!settings.targetLang) {
    throw new Error("Please specify the 'targetLang' field in 'config.json' (e.g., Turkish).");
  }
  if (!settings.customPrompt) {
    throw new Error("Please specify the 'customPrompt' field in 'config.json'.");
  }
}

/**
 * Generates a storage cache key for track, artist and target language
 */
function generateCacheKey(artist, title, targetLang) {
  const clean = (str) => (str || '')
    .toLowerCase()
    .normalize('NFC')
    .replace(/[^\p{L}\p{N}]+/gu, '_')
    .replace(/^_+|_+$/g, '');
  return `cache_${clean(artist)}_${clean(title)}_${clean(targetLang)}`;
}

/**
 * Converts one translated line into subtitle text. Lines are either plain strings
 * or { text, note } objects; a note is appended in parentheses.
 */
function formatLine(item) {
  if (item === null || typeof item !== 'object') return String(item ?? '').trim();
  const text = String(item.text ?? '').trim();
  const note = String(item.note ?? '').trim()
    .replace(/^\(([^()]*)\)\.?$/, '$1')
    .replace(/(?<!\.)\.$/, '');
  return text && note ? `${text} (${note})` : text;
}

/**
 * Parses the model output into exactly `expectedLength` subtitle lines.
 * Accepts a JSON array, or an object holding one (normally under "lines").
 * Anything else throws, so refusals and truncated replies are never shown or cached.
 */
function parseModelOutput(rawText, expectedLength) {
  let parsed;
  try {
    // Skip markdown fences or stray text around the JSON
    const start = rawText.search(/[[{]/);
    const end = rawText.lastIndexOf(rawText[start] === '{' ? '}' : ']');
    parsed = JSON.parse(rawText.slice(start, end + 1));
  } catch (_) {
    throw new Error('The model returned an incomplete or invalid translation. Please try again.');
  }

  const lines = Array.isArray(parsed) ? parsed : parsed.lines ?? Object.values(parsed).find(Array.isArray);
  if (!Array.isArray(lines)) throw new Error('The model returned no translated lines. Please try again.');

  // Numbered lines are placed by number, so a skipped line does not shift the ones after it
  const numbered = lines.every(line => Number.isInteger(line?.n));
  const result = new Array(expectedLength).fill('');
  lines.forEach((line, i) => {
    const index = numbered ? line.n - 1 : i;
    if (index >= 0 && index < expectedLength) result[index] = formatLine(line);
  });

  if (!result.some(Boolean)) throw new Error('The model returned no translated lines. Please try again.');
  return result;
}

/**
 * OpenRouter API Call (OpenRouter v1 specification)
 * Starts with the configured reasoning effort; falls back to 'minimal', then to no reasoning parameter, if rejected.
 */
async function fetchOpenRouterTranslation(lyrics, settings, { artist, title }) {
  validateSettings(settings);

  const { apiKey, model, targetLang, customPrompt, reasoningEffort } = settings;
  const systemInstruction = customPrompt.replace(/{TARGET_LANG}/g, targetLang);
  const numberedLyrics = lyrics.map((text, i) => ({ n: i + 1, text }));

  const basePayload = {
    model: model,
    messages: [
      {
        role: 'system',
        content: systemInstruction
      },
      {
        role: 'user',
        content: `Song: ${JSON.stringify(title || 'Unknown')} by ${JSON.stringify(artist || 'Unknown')}\n\nTranslate this ${lyrics.length}-line lyrics array (n = line number) into ${targetLang}. Use the output format from the system instructions, with exactly ${lyrics.length} translated lines:\n\n${JSON.stringify(numberedLyrics)}`
      }
    ],
    temperature: 0.3
  };

  const makeRequest = async (reasoningEffort) => {
    const payload = { ...basePayload };
    if (reasoningEffort) {
      payload.reasoning = { effort: reasoningEffort };
    }

    return await fetch('https://openrouter.ai/api/v1/chat/completions', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${apiKey}`,
        'HTTP-Referer': 'https://deezer.com',
        'X-Title': 'Deezer Live Lyrics Translator'
      },
      body: JSON.stringify(payload)
    });
  };

  // Try the configured effort first; models that reject it get 'minimal', then no parameter at all
  let response;
  for (const effort of new Set([reasoningEffort, 'minimal', null])) {
    response = await makeRequest(effort);
    if (response.status !== 400) break;

    // Search the whole body: provider errors keep the real reason in error.metadata, not error.message
    const errorBody = await response.clone().text();
    if (!/reasoning|effort/i.test(errorBody)) break;
    console.warn(`[Deezer Translation] Model '${model}' rejected reasoning effort '${effort}'.`);
  }

  if (!response.ok) {
    let errorDetail = '';
    try {
      const errJson = await response.json();
      errorDetail = errJson.error?.message || JSON.stringify(errJson.error || errJson);
    } catch (_) {
      errorDetail = `HTTP ${response.status} ${response.statusText}`;
    }

    if (response.status === 401) {
      throw new Error(`OpenRouter Authentication Error (401): Your API key is invalid. Please check 'config.json'.`);
    } else if (response.status === 402) {
      throw new Error(`OpenRouter Insufficient Credits Error (402): Your account does not have sufficient credits.`);
    } else if (response.status === 404) {
      throw new Error(`OpenRouter Model Not Found (404): Model '${model}' was not found on OpenRouter.`);
    } else if (response.status === 429) {
      throw new Error(`OpenRouter Rate Limit (429): Rate limit exceeded, please wait a moment.`);
    }

    throw new Error(`OpenRouter API Error (${response.status}): ${errorDetail}`);
  }

  const data = await response.json();
  const rawReply = data.choices?.[0]?.message?.content;

  if (!rawReply) {
    throw new Error('Failed to receive a valid response from the OpenRouter model.');
  }

  return parseModelOutput(rawReply, lyrics.length);
}

/**
 * Keeps the background script alive while a task runs. Firefox suspends it after
 * 30 seconds without extension API calls, which would abort a slow translation.
 */
async function withKeepAlive(task) {
  const timer = setInterval(() => browserAPI.runtime.getPlatformInfo(), 10000);
  try {
    return await task();
  } finally {
    clearInterval(timer);
  }
}

/**
 * Main Song Translation Handler
 */
async function handleTranslateSong(request) {
  const { artist, title, lyrics, forceRefresh } = request;

  if (!lyrics || !Array.isArray(lyrics) || lyrics.length === 0) {
    throw new Error('No lyrics found to translate.');
  }

  const settings = await getSettings();
  validateSettings(settings);

  const cacheKey = generateCacheKey(artist, title, settings.targetLang);

  // Check cache
  if (!forceRefresh) {
    const cachedData = await browserAPI.storage.local.get(cacheKey);
    if (cachedData[cacheKey] && Array.isArray(cachedData[cacheKey].translations)) {
      console.log(`[Deezer Translation] Cache hit: ${cacheKey}`);
      return {
        success: true,
        fromCache: true,
        translations: cachedData[cacheKey].translations,
        artist,
        title,
        targetLang: settings.targetLang
      };
    }
  }

  // OpenRouter API call
  console.log(`[Deezer Translation] Sending OpenRouter request: ${artist} - ${title} (Model: ${settings.model})`);
  const translations = await withKeepAlive(() => fetchOpenRouterTranslation(lyrics, settings, { artist, title }));

  // Save to cache
  try {
    await browserAPI.storage.local.set({
      [cacheKey]: {
        artist,
        title,
        targetLang: settings.targetLang,
        translations,
        timestamp: Date.now()
      }
    });
  } catch (storageErr) {
    console.warn('[Deezer Translation] Cache save warning:', storageErr);
  }

  return {
    success: true,
    fromCache: false,
    translations,
    artist,
    title,
    targetLang: settings.targetLang
  };
}

/**
 * Check and retrieve cached translation for a song
 */
async function handleGetCachedTranslation(request) {
  const { artist, title } = request;
  if (!artist || !title) {
    return { success: false, error: 'Artist and title required.' };
  }

  const settings = await getSettings();
  const cacheKey = generateCacheKey(artist, title, settings.targetLang);
  const cachedData = await browserAPI.storage.local.get(cacheKey);

  if (cachedData[cacheKey] && Array.isArray(cachedData[cacheKey].translations)) {
    console.log(`[Deezer Translation] Found cached translation: ${cacheKey}`);
    return {
      success: true,
      hasCache: true,
      translations: cachedData[cacheKey].translations,
      targetLang: settings.targetLang,
      timestamp: cachedData[cacheKey].timestamp
    };
  }

  return {
    success: true,
    hasCache: false
  };
}

/**
 * Clears all cached translations
 */
async function clearAllCache() {
  const allData = await browserAPI.storage.local.get(null);
  const cacheKeys = Object.keys(allData).filter(key => key.startsWith('cache_'));
  if (cacheKeys.length > 0) {
    await browserAPI.storage.local.remove(cacheKeys);
  }
  return { success: true, count: cacheKeys.length };
}

// Message listener
browserAPI.runtime.onMessage.addListener((message, sender, sendResponse) => {
  const action = message.action;

  if (action === 'GET_CACHED_TRANSLATION') {
    handleGetCachedTranslation(message)
      .then(res => sendResponse(res))
      .catch(err => sendResponse({ success: false, error: err.message }));
    return true;
  }

  if (action === 'TRANSLATE_SONG') {
    handleTranslateSong(message)
      .then(res => sendResponse(res))
      .catch(err => sendResponse({ success: false, error: err.message }));
    return true;
  }

  if (action === 'GET_SETTINGS') {
    getSettings()
      .then(settings => sendResponse({ success: true, settings }))
      .catch(err => sendResponse({ success: false, error: err.message }));
    return true;
  }

  if (action === 'CLEAR_CACHE') {
    clearAllCache()
      .then(res => sendResponse(res))
      .catch(err => sendResponse({ success: false, error: err.message }));
    return true;
  }

  return false;
});

console.log('[Deezer Live Lyrics] Background script ready (Data source: config.json).');
