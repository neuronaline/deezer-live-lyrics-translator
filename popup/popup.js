/**
 * Deezer Live Lyrics Translation - Minimal Popup Logic
 * Displays the currently playing track and triggers translation on click.
 */

const browserAPI = typeof browser !== 'undefined' ? browser : chrome;

const el = {
  trackTitle: document.getElementById('track-title'),
  trackArtist: document.getElementById('track-artist'),
  btnTranslate: document.getElementById('btn-translate'),
  btnText: document.querySelector('#btn-translate .btn-text'),
  statusText: document.getElementById('status-text')
};

let activeDeezerTabId = null;

function setStatus(text, isError = false) {
  el.statusText.textContent = text;
  el.statusText.style.color = isError ? '#ef4444' : '#8e8e98';
}

/**
 * Find the active Deezer tab and check its state
 */
async function checkActiveDeezerTab() {
  try {
    const tabs = await browserAPI.tabs.query({ active: true, currentWindow: true });
    const currentTab = tabs[0];

    if (!currentTab || !currentTab.url || !currentTab.url.includes('deezer.com')) {
      const allDeezerTabs = await browserAPI.tabs.query({ url: '*://*.deezer.com/*' });
      if (allDeezerTabs.length === 0) {
        el.trackTitle.textContent = 'Deezer not found';
        el.trackArtist.textContent = 'deezer.com is not open';
        el.btnTranslate.disabled = true;
        setStatus('Open Deezer in a tab');
        return;
      }
      activeDeezerTabId = allDeezerTabs[0].id;
    } else {
      activeDeezerTabId = currentTab.id;
    }

    queryTabStatus();
  } catch (err) {
    console.error('Tab check error:', err);
  }
}

/**
 * Update the song and lyrics status from the Deezer tab
 */
async function queryTabStatus() {
  if (!activeDeezerTabId) return;

  try {
    const status = await browserAPI.tabs.sendMessage(activeDeezerTabId, { action: 'GET_STATUS' });
    if (!status) return;

    if (status.track && status.track.title) {
      el.trackTitle.textContent = status.track.title;
      el.trackArtist.textContent = status.track.artist || 'Unknown Artist';
    } else {
      el.trackTitle.textContent = 'No track playing';
      el.trackArtist.textContent = 'Deezer ready';
    }

    if (status.isTranslating) {
      el.btnTranslate.disabled = true;
      el.btnText.textContent = 'Translating... ⚡';
      setStatus('Translating with AI...');
    } else if (status.isTranslated) {
      el.btnTranslate.disabled = false;
      el.btnText.textContent = 'Re-translate ⟳';
      const cacheNote = status.isCached ? ' (From cache)' : '';
      setStatus(`Lyrics translated ✓${cacheNote} (${status.lyricsCount} lines)`);
    } else if (status.hasLyrics) {
      el.btnTranslate.disabled = false;
      el.btnText.textContent = 'Translate Lyrics';
      setStatus(`Lyrics detected (${status.lyricsCount} lines)`);
    } else {
      el.btnTranslate.disabled = false;
      el.btnText.textContent = 'Translate Lyrics';
      setStatus("Click the microphone icon in Deezer for lyrics");
    }
  } catch (err) {
    setStatus('Scanning page...');
  }
}

/**
 * Trigger lyrics translation
 */
async function triggerTranslate() {
  if (!activeDeezerTabId) {
    setStatus('Active Deezer tab not found', true);
    return;
  }

  const isRetranslate = el.btnText.textContent.includes('Re-translate');
  const forceRefresh = isRetranslate;

  el.btnTranslate.disabled = true;
  el.btnText.textContent = isRetranslate ? 'Refreshing... ⚡' : 'Translating... ⚡';
  setStatus(isRetranslate ? 'Requesting fresh translation...' : 'Preparing translation...');

  try {
    const res = await browserAPI.tabs.sendMessage(activeDeezerTabId, {
      action: 'TRIGGER_TRANSLATE',
      forceRefresh: forceRefresh
    });

    if (res && res.error) {
      setStatus(res.error, true);
      el.btnTranslate.disabled = false;
      el.btnText.textContent = isRetranslate ? 'Re-translate ⟳' : 'Translate Lyrics';
    } else {
      setTimeout(queryTabStatus, 1500);
    }
  } catch (err) {
    setStatus(err.message, true);
    el.btnTranslate.disabled = false;
    el.btnText.textContent = isRetranslate ? 'Re-translate ⟳' : 'Translate Lyrics';
  }
}

document.addEventListener('DOMContentLoaded', () => {
  el.btnTranslate.addEventListener('click', triggerTranslate);
  checkActiveDeezerTab();
  setInterval(queryTabStatus, 2000);
});
