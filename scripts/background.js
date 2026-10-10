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
 * Safely parses the model output into a JSON array
 */
function parseModelJsonOutput(rawText, expectedLength) {
  if (!rawText) throw new Error('Received empty response from the model.');

  let text = rawText.trim();

  // Strip markdown code fences if present
  if (text.startsWith('```')) {
    text = text.replace(/^```[a-zA-Z]*\n?/, '').replace(/\n?```$/, '').trim();
  }

  // Find boundaries between the first '[' and last ']'
  const firstBracket = text.indexOf('[');
  const lastBracket = text.lastIndexOf(']');

  if (firstBracket !== -1 && lastBracket !== -1 && lastBracket > firstBracket) {
    const jsonSubstring = text.substring(firstBracket, lastBracket + 1);
    try {
      const parsed = JSON.parse(jsonSubstring);
      if (Array.isArray(parsed)) {
        return normalizeArrayLength(parsed, expectedLength);
      }
    } catch (e) {
      console.warn('[Deezer Translation] Substring JSON parse error:', e);
    }
  }

  // Fallback 1: Direct JSON parse
  try {
    const parsed = JSON.parse(text);
    if (Array.isArray(parsed)) {
      return normalizeArrayLength(parsed, expectedLength);
    }
  } catch (err) {
    // Fallback 2: Line by line cleanup
    const lines = text
      .split('\n')
      .map(l => l.replace(/^[\s*"\-\d.)\]]+/, '').replace(/[",]$/, '').trim())
      .filter(l => l.length > 0);

    if (lines.length > 0) {
      return normalizeArrayLength(lines, expectedLength);
    }
  }

  throw new Error('AI response could not be converted to a valid array.');
}

/**
 * Normalizes array length to match the expected lyric lines count
 */
function normalizeArrayLength(arr, targetLength) {
  const result = [...arr];
  if (result.length < targetLength) {
    while (result.length < targetLength) {
      result.push('');
    }
  } else if (result.length > targetLength) {
    return result.slice(0, targetLength);
  }
  return result.map(item => (typeof item === 'string' ? item : String(item || '')));
}

/**
 * OpenRouter API Call (OpenRouter v1 specification)
 * Starts with reasoning effort 'none' for maximum speed; falls back to 'minimal' if rejected.
 */
async function fetchOpenRouterTranslation(lyrics, settings) {
  validateSettings(settings);

  const { apiKey, model, targetLang, customPrompt } = settings;
  const systemInstruction = customPrompt.replace(/{TARGET_LANG}/g, targetLang);

  const basePayload = {
    model: model,
    messages: [
      {
        role: 'system',
        content: systemInstruction
      },
      {
        role: 'user',
        content: `Translate the following ${lyrics.length}-line lyrics array into ${targetLang}. Return strictly and only a JSON array string with the exact same length (${lyrics.length} elements):\n\n${JSON.stringify(lyrics)}`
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

  // Attempt 1: reasoning.effort = "none" (maximum speed, 0 reasoning latency)
  let response = await makeRequest('none');

  // If the model does not support 'none', OpenRouter may return 400
  if (!response.ok && response.status === 400) {
    let errClone;
    try {
      errClone = await response.clone().json();
    } catch (_) {}
    const errMsg = (errClone?.error?.message || '').toLowerCase();

    if (errMsg.includes('reasoning') || errMsg.includes('effort')) {
      console.warn(`[Deezer Translation] Model '${model}' does not support reasoning.effort='none', retrying with 'minimal'...`);
      // Attempt 2: reasoning.effort = "minimal" fallback
      response = await makeRequest('minimal');

      // If 'minimal' is also rejected, retry without reasoning parameter
      if (!response.ok && response.status === 400) {
        let errClone2;
        try { errClone2 = await response.clone().json(); } catch (_) {}
        const errMsg2 = (errClone2?.error?.message || '').toLowerCase();
        if (errMsg2.includes('reasoning') || errMsg2.includes('effort')) {
          console.warn(`[Deezer Translation] Model '${model}' does not support reasoning parameter, retrying without it...`);
          response = await makeRequest(null);
        }
      }
    }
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

  return parseModelJsonOutput(rawReply, lyrics.length);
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
  const translations = await fetchOpenRouterTranslation(lyrics, settings);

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
