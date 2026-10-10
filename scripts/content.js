/**
 * Deezer Live Lyrics Translation - Content Script
 * Deezer DOM Scraping, MutationObserver & Subtitle Injection
 */

const browserAPI = typeof browser !== 'undefined' ? browser : chrome;

// State management
const state = {
  currentArtist: '',
  currentTitle: '',
  currentLyrics: [],
  currentTranslations: null,
  isTranslating: false,
  isCheckingCache: false,
  isCached: false,
  showSubtitles: true,
  autoTranslate: false,
  lastTranslatedTrackKey: '',
  lastCheckedCacheTrackKey: ''
};

// DOM Element Selectors
const SELECTORS = {
  // Deezer lyrics line containers
  lyricGroups: 'div[role="group"]',
  // Lyrics modal or main container
  lyricsContainer: '.player-lyrics-full, [class*="player-lyrics"], [data-testid="lyrics-container"], .lyrics-container, .css-1s20tkc',
  // Deezer player song and artist information (mediaSession fallback)
  playerTitle: '[data-testid="item_title"], a[data-testid="item_title"], .track-title',
  playerArtist: '[data-testid="item_subtitle"], a[data-testid="item_subtitle"], a[href*="/artist/"], .track-artist'
};

/**
 * Display toast notification
 */
function showToast(message, type = 'info', duration = 3000) {
  let toast = document.getElementById('dzr-translator-toast');
  if (!toast) {
    toast = document.createElement('div');
    toast.id = 'dzr-translator-toast';
    document.body.appendChild(toast);
  }

  const iconText = type === 'loading' ? '⟳' : type === 'success' ? '✓' : type === 'error' ? '✕' : '♫';
  toast.className = `dzr-toast-visible is-${type}`;
  toast.innerHTML = `<span class="dzr-toast-icon">${iconText}</span><span class="dzr-toast-msg">${message}</span>`;

  if (toast._timer) clearTimeout(toast._timer);
  if (duration > 0) {
    toast._timer = setTimeout(() => {
      toast.classList.remove('dzr-toast-visible');
    }, duration);
  }
}

/**
 * Retrieve active track and artist info
 */
function getCurrentTrackInfo() {
  let title = '';
  let artist = '';

  // 1. Primary source: navigator.mediaSession
  if (navigator.mediaSession && navigator.mediaSession.metadata) {
    title = navigator.mediaSession.metadata.title || '';
    artist = navigator.mediaSession.metadata.artist || '';
  }

  // 2. Fallback: Deezer DOM player bar
  if (!title || !artist) {
    const titleEl = document.querySelector(SELECTORS.playerTitle);
    const artistEl = document.querySelector(SELECTORS.playerArtist);
    if (titleEl && !title) title = titleEl.innerText.trim();
    if (artistEl && !artist) artist = artistEl.innerText.trim();
  }

  // 3. Fallback: document.title parse
  if (!title && document.title.includes(' - ')) {
    const parts = document.title.split(' - ');
    if (parts.length >= 2) {
      title = parts[0].trim();
      artist = parts[1].replace(/ - Deezer.*$/i, '').trim();
    }
  }

  return { title: title.trim(), artist: artist.trim() };
}

/**
 * Find lyrics line elements in DOM (Supports both Live/Karaoke and Static/Unsynced lyrics)
 */
function getLyricsLineItems() {
  // 1. Locate the main lyrics view/drawer
  const lyricsRoot = document.querySelector(
    '.player-lyrics-full, [class*="player-lyrics"], [data-testid="lyrics-container"], .lyrics-container, .css-1s20tkc'
  );
  if (!lyricsRoot) {
    return { mode: 'none', items: [] };
  }

  // 2. Synced (Karaoke) Mode: Look for div[role="group"] strictly inside the lyrics container
  const syncedGroups = Array.from(lyricsRoot.querySelectorAll('div[role="group"]')).filter(g => {
    const p = g.querySelector('p:not(.dzr-custom-sub)');
    return p !== null && p.innerText.trim().length > 0;
  });

  if (syncedGroups.length > 0) {
    return { mode: 'synced', items: syncedGroups };
  }

  // 3. Unsynced (Static) Mode: Look for the lines container (e.g. .css-ddoump or container of lyric <p> tags)
  let linesContainer = lyricsRoot.querySelector('[class*="ddoump"]');
  if (!linesContainer) {
    // Fallback: find parent of paragraph tags that is not the footer credits
    const allP = Array.from(lyricsRoot.querySelectorAll('p.chakra-text, p'));
    for (const p of allP) {
      if (p.closest('[role="complementary"]') || p.closest('.css-ic7h7z') || p.classList.contains('dzr-custom-sub')) {
        continue;
      }
      linesContainer = p.parentElement;
      break;
    }
  }

  if (!linesContainer) {
    return { mode: 'none', items: [] };
  }

  // Find all direct <p> tags in linesContainer
  const pTags = Array.from(linesContainer.children).filter(el => {
    return el.tagName === 'P' && !el.classList.contains('dzr-custom-sub');
  });

  // Filter out the 'not yet synced' notice banner if present at start
  const disclaimerPattern = /senkronize|synchroniz|synced|sincroniz/i;
  const cleanedItems = [];

  for (let i = 0; i < pTags.length; i++) {
    const p = pTags[i];
    const text = (p.innerText || '').trim();
    if (i === 0 && (disclaimerPattern.test(text) || p.className.includes('lmludo'))) {
      continue;
    }
    if (text.length > 0) {
      cleanedItems.push(p);
    }
  }

  return { mode: 'unsynced', items: cleanedItems };
}

/**
 * Scrape lyrics text from the DOM (Array of Strings)
 */
function scrapeLyricsFromDOM() {
  const { mode, items } = getLyricsLineItems();
  if (mode === 'none' || items.length === 0) return [];

  if (mode === 'synced') {
    return items.map(group => {
      const p = group.querySelector('p:not(.dzr-custom-sub)');
      const text = p ? p.innerText : group.innerText;
      return (text || '').trim();
    });
  } else {
    return items.map(p => {
      return (p.innerText || '').trim();
    });
  }
}

/**
 * Clean existing translations and attributes from the DOM
 */
function clearTranslationsFromDOM() {
  document.querySelectorAll('.dzr-custom-sub').forEach(el => el.remove());
  document.querySelectorAll('[data-dzr-translated]').forEach(el => {
    el.removeAttribute('data-dzr-translated');
    el.removeAttribute('data-dzr-line-idx');
  });
}

/**
 * Inject translation subtitles into Deezer lyric lines
 */
function injectTranslations() {
  if (!state.currentTranslations || !Array.isArray(state.currentTranslations)) {
    return;
  }

  const { mode, items } = getLyricsLineItems();
  if (mode === 'none' || items.length === 0) return;

  const translations = state.currentTranslations;

  for (let index = 0; index < items.length; index++) {
    const item = items[index];
    const transText = translations[index] !== undefined ? translations[index] : '';

    if (mode === 'synced') {
      // Synced mode: item is div[role="group"]
      let subEl = item.querySelector('.dzr-custom-sub');

      if (!subEl) {
        subEl = document.createElement('p');
        subEl.className = 'chakra-text dzr-custom-sub';

        const theme = item.getAttribute('data-theme') || 
                      item.closest('[data-theme]')?.getAttribute('data-theme') || 
                      document.querySelector('[data-theme]')?.getAttribute('data-theme') || '';
        if (theme) {
          subEl.setAttribute('data-theme', theme);
        }

        subEl.setAttribute('data-dzr-line-idx', String(index));
        subEl.textContent = transText;

        const origP = item.querySelector('p:not(.dzr-custom-sub)');
        if (origP && origP.nextSibling) {
          item.insertBefore(subEl, origP.nextSibling);
        } else {
          item.appendChild(subEl);
        }
        item.setAttribute('data-dzr-translated', 'true');
      } else {
        if (subEl.textContent !== transText) {
          subEl.textContent = transText;
        }
        const currentTheme = item.getAttribute('data-theme') || 
                             item.closest('[data-theme]')?.getAttribute('data-theme');
        if (currentTheme && subEl.getAttribute('data-theme') !== currentTheme) {
          subEl.setAttribute('data-theme', currentTheme);
        }
        if (item.getAttribute('data-dzr-translated') !== 'true') {
          item.setAttribute('data-dzr-translated', 'true');
        }
      }
    } else {
      // Unsynced mode: item is the original <p> element
      let subEl = (item.nextElementSibling && item.nextElementSibling.classList.contains('dzr-custom-sub')) 
        ? item.nextElementSibling 
        : null;

      if (!subEl) {
        subEl = document.createElement('p');
        subEl.className = 'chakra-text dzr-custom-sub';

        const theme = item.getAttribute('data-theme') || 
                      item.closest('[data-theme]')?.getAttribute('data-theme') || 
                      document.querySelector('[data-theme]')?.getAttribute('data-theme') || '';
        if (theme) {
          subEl.setAttribute('data-theme', theme);
        }

        subEl.setAttribute('data-dzr-line-idx', String(index));
        subEl.textContent = transText;

        item.after(subEl);
        item.setAttribute('data-dzr-translated', 'true');
      } else {
        if (subEl.textContent !== transText) {
          subEl.textContent = transText;
        }
        const currentTheme = item.getAttribute('data-theme') || 
                             item.closest('[data-theme]')?.getAttribute('data-theme');
        if (currentTheme && subEl.getAttribute('data-theme') !== currentTheme) {
          subEl.setAttribute('data-theme', currentTheme);
        }
        if (item.getAttribute('data-dzr-translated') !== 'true') {
          item.setAttribute('data-dzr-translated', 'true');
        }
      }
    }
  }
}

/**
 * Check if the active song has a cached translation and apply it immediately
 */
async function checkAndApplyCache(artist, title) {
  if (!artist || !title) return false;
  const trackKey = `${artist} - ${title}`;

  if (state.lastCheckedCacheTrackKey === trackKey && state.currentTranslations) {
    return true;
  }

  state.isCheckingCache = true;
  state.lastCheckedCacheTrackKey = trackKey;

  try {
    const res = await browserAPI.runtime.sendMessage({
      action: 'GET_CACHED_TRANSLATION',
      artist,
      title
    });

    state.isCheckingCache = false;

    if (res && res.success && res.hasCache && Array.isArray(res.translations) && res.translations.length > 0) {
      // Ensure the track is still active
      const current = getCurrentTrackInfo();
      if (`${current.artist} - ${current.title}` === trackKey) {
        state.currentArtist = artist;
        state.currentTitle = title;
        state.currentTranslations = res.translations;
        state.isCached = true;
        state.lastTranslatedTrackKey = trackKey;

        injectTranslations();
        console.log(`[Deezer Translation] Auto-loaded translation from cache for: ${trackKey}`);
        return true;
      }
    }
  } catch (err) {
    state.isCheckingCache = false;
    console.warn('[Deezer Translation] Error checking cache:', err);
  }

  return false;
}

/**
 * Trigger the translation process
 */
async function triggerTranslation(forceRefresh = false) {
  if (state.isTranslating) {
    console.log('[Deezer Translation] A translation request is already in progress.');
    return;
  }

  const { title, artist } = getCurrentTrackInfo();
  if (!title) {
    showToast('Track information could not be detected yet.', 'error');
    return;
  }

  const lyrics = scrapeLyricsFromDOM();
  if (lyrics.length === 0) {
    showToast('Lyrics are not open on screen. Please click the microphone icon.', 'info');
    return;
  }

  const trackKey = `${artist} - ${title}`;

  // If not a force refresh, check if we can fulfill immediately from cache
  if (!forceRefresh) {
    const loaded = await checkAndApplyCache(artist, title);
    if (loaded && state.currentTranslations) {
      injectTranslations();
      showToast('Loaded translation from cache ✓', 'success', 2000);
      return;
    }
  }

  state.currentArtist = artist;
  state.currentTitle = title;
  state.currentLyrics = lyrics;
  state.isTranslating = true;

  showToast(`Translating ${trackKey}...`, 'loading', 0);

  try {
    const response = await browserAPI.runtime.sendMessage({
      action: 'TRANSLATE_SONG',
      artist,
      title,
      lyrics,
      forceRefresh
    });

    state.isTranslating = false;

    if (response && response.success && Array.isArray(response.translations)) {
      state.currentTranslations = response.translations;
      state.isCached = Boolean(response.fromCache);
      state.lastTranslatedTrackKey = trackKey;
      state.lastCheckedCacheTrackKey = trackKey;

      injectTranslations();

      const sourceInfo = response.fromCache ? '(Cached)' : '';
      showToast(`Translation ready! ${sourceInfo} ✓`, 'success', 2500);
      console.log(`[Deezer Translation] Successfully completed: ${trackKey} (${response.translations.length} lines)`);
    } else {
      const errMsg = response?.error || 'An unknown error occurred.';
      showToast(`Translation error: ${errMsg}`, 'error', 4500);
      console.error('[Deezer Translation] Error:', errMsg);
    }
  } catch (err) {
    state.isTranslating = false;
    showToast(`Connection error: ${err.message}`, 'error', 4500);
    console.error('[Deezer Translation] Runtime sendMessage error:', err);
  }
}

/**
 * Track song changes
 */
async function checkTrackChange() {
  const { title, artist } = getCurrentTrackInfo();
  if (!title) return;

  const trackKey = `${artist} - ${title}`;
  if (trackKey !== `${state.currentArtist} - ${state.currentTitle}`) {
    console.log(`[Deezer Translation] Track changed: ${trackKey}`);
    state.currentArtist = artist;
    state.currentTitle = title;
    state.currentTranslations = null;
    state.isCached = false;
    state.lastCheckedCacheTrackKey = '';
    clearTranslationsFromDOM();

    // 1. Immediately check cache for this song
    const loadedFromCache = await checkAndApplyCache(artist, title);

    // 2. If not in cache and autoTranslate is enabled, trigger AI translation
    if (!loadedFromCache && state.autoTranslate) {
      setTimeout(() => {
        const lyrics = scrapeLyricsFromDOM();
        if (lyrics.length > 0) {
          triggerTranslation(false);
        }
      }, 800);
    }
  } else if (!state.currentTranslations && !state.isCheckingCache && !state.isTranslating) {
    // Same track, but translations not yet in memory (e.g. extension load / refresh)
    await checkAndApplyCache(artist, title);
  }
}

/**
 * DOM MutationObserver - detect when lyrics are opened or scrolled
 */
let domObserverTimer = null;
function setupMutationObserver() {
  const observer = new MutationObserver(() => {
    if (domObserverTimer) return;

    domObserverTimer = setTimeout(() => {
      domObserverTimer = null;

      // 1. Check track change
      checkTrackChange();

      // 2. If lyrics are open and translations exist, inject un-injected lines
      if (state.currentTranslations) {
        const { mode, items } = getLyricsLineItems();
        if (items.length > 0) {
          const hasUnInjected = items.some(item => item.getAttribute('data-dzr-translated') !== 'true');
          if (hasUnInjected) {
            injectTranslations();
          }
        }
      } else if (!state.isCheckingCache && !state.isTranslating) {
        // Lyrics appeared on screen but no translations in memory yet: check cache!
        const { title, artist } = getCurrentTrackInfo();
        if (title && artist) {
          checkAndApplyCache(artist, title).then(hasCache => {
            if (!hasCache && state.autoTranslate) {
              const lyrics = scrapeLyricsFromDOM();
              if (lyrics.length > 0) {
                triggerTranslation(false);
              }
            }
          });
        }
      }
    }, 150);
  });

  observer.observe(document.body, {
    childList: true,
    subtree: true
  });
}

/**
 * Load and apply settings
 */
async function loadSettings() {
  try {
    const res = await browserAPI.runtime.sendMessage({ action: 'GET_SETTINGS' });
    if (res && res.success && res.settings) {
      state.autoTranslate = Boolean(res.settings.autoTranslate);
      state.showSubtitles = res.settings.showSubtitles !== false;
      applySubtitleVisibility();
    }
  } catch (e) {
    console.warn('[Deezer Translation] Failed to load settings:', e);
  }
}

/**
 * Apply subtitle visibility class to body
 */
function applySubtitleVisibility() {
  if (state.showSubtitles) {
    document.body.classList.remove('dzr-subtitles-hidden');
  } else {
    document.body.classList.add('dzr-subtitles-hidden');
  }
}

/**
 * Popup / Background Message Listener
 */
browserAPI.runtime.onMessage.addListener((message, sender, sendResponse) => {
  const action = message.action;

  if (action === 'GET_STATUS') {
    const track = getCurrentTrackInfo();
    const lyrics = scrapeLyricsFromDOM();
    sendResponse({
      track,
      hasLyrics: lyrics.length > 0,
      lyricsCount: lyrics.length,
      isTranslating: state.isTranslating,
      isTranslated: state.currentTranslations !== null,
      isCached: state.isCached,
      showSubtitles: state.showSubtitles,
      autoTranslate: state.autoTranslate
    });
    return true;
  }

  if (action === 'TRIGGER_TRANSLATE') {
    triggerTranslation(message.forceRefresh || false);
    sendResponse({ success: true });
    return true;
  }

  if (action === 'TOGGLE_VISIBILITY') {
    state.showSubtitles = message.show !== undefined ? message.show : !state.showSubtitles;
    applySubtitleVisibility();
    browserAPI.runtime.sendMessage({
      action: 'SAVE_SETTINGS',
      settings: { showSubtitles: state.showSubtitles }
    });
    sendResponse({ success: true, showSubtitles: state.showSubtitles });
    return true;
  }

  if (action === 'UPDATE_SETTINGS') {
    if (message.autoTranslate !== undefined) {
      state.autoTranslate = message.autoTranslate;
    }
    sendResponse({ success: true });
    return true;
  }

  return false;
});

// Initialization
loadSettings();
setupMutationObserver();
setInterval(checkTrackChange, 1500);

console.log('[Deezer Live Lyrics] Content script loaded and active.');
