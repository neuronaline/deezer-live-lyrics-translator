# Deezer Live Lyrics Translator (Firefox MV3)

A lightweight Firefox extension that translates lyrics in real time on Deezer's web player using AI (via OpenRouter) and displays them as synchronized subtitles right under the original lines.

Works with both synchronized (karaoke) and unsynchronized lyrics view on [deezer.com](https://www.deezer.com).

---

## Features

- **Inline Subtitles:** Injects translated lyrics directly into Deezer's lyrics drawer, styled to match the player's dynamic dark theme.
- **Synced & Static Support:** Detects whether lyrics are live karaoke lines or plain text blocks and adapts automatically.
- **Smart Local Caching:** Translated songs are saved to local extension storage (`browser.storage.local`), so you never waste API tokens re-translating a track you've already listened to.
- **Any OpenRouter Model:** Use lightweight and fast models like `google/gemini-2.5-flash` or any other model supported by OpenRouter.
- **Customizable Prompt & Target Language:** Translate into Turkish, English, Spanish, German, or any language you prefer, with full control over the translation instructions.

---

## Installation & Setup

Since this is a personal / hobby project, you can load it as a temporary add-on in Firefox:

### 1. Clone or Download the Repository

```bash
git clone https://github.com/neuronaline/deezer-live-lyrics-translator.git
cd deezer-live-lyrics-translator
```

### 2. Configure Your Settings

Make a copy of `config.example.json` and name it `config.json`:

```bash
cp config.example.json config.json
```

Open `config.json` in any text editor and fill in your details:

```json
{
  "apiKey": "sk-or-v1-your-openrouter-key-here",
  "model": "google/gemini-2.5-flash",
  "targetLang": "Turkish",
  "autoTranslate": false,
  "reasoningEffort": "medium",
  "customPrompt": "... keep the prompt from config.example.json, or write your own ..."
}
```

> **Note:** `config.json` is listed in `.gitignore` so your API key will never be tracked or committed to git.

### 3. Load into Firefox

1. Open Firefox and enter `about:debugging#/runtime/this-firefox` in the address bar.
2. Click **Load Temporary Add-on...**
3. Browse to the extension folder and choose `manifest.json`.

---

## How to Use

1. Go to [deezer.com](https://www.deezer.com) and start playing any song.
2. Click the microphone icon in Deezer's bottom player bar to open the lyrics drawer.
3. Click the extension icon in your browser toolbar and hit **Translate Lyrics**.
4. The translated lines will appear directly below the original lines as the song plays.
5. If `autoTranslate` is set to `true` in your `config.json`, the extension will automatically look for cached translations or translate new songs as soon as lyrics open.

---

## Configuration Reference

| Option | Type | Description |
| :--- | :--- | :--- |
| `apiKey` | String | Your OpenRouter API key (`sk-or-v1-...`). |
| `model` | String | Model identifier on OpenRouter (e.g. `google/gemini-2.5-flash`). |
| `targetLang` | String | Language to translate into (e.g. `Turkish`, `Spanish`, `French`). |
| `autoTranslate` | Boolean | If `true`, attempts translation automatically, once per song, when lyrics open. |
| `reasoningEffort` | String | How much the model thinks before translating: `none`, `minimal`, `low`, `medium` or `high`. Higher values follow the context better but are slower and cost more. Defaults to `none` when omitted; unsupported values fall back automatically. |
| `customPrompt` | String | System prompt passed to the model. Use `{TARGET_LANG}` as a placeholder for the target language. |

The default prompt makes the model work out the meaning of each line in context before translating it, and adds short explanations in parentheses to lines that are hard to understand. The lyrics are sent as a numbered JSON array: `[{"n": 1, "text": "..."}]`. A custom prompt can return either a plain JSON array of strings, or `{"lines": [{"n": 1, "text": "...", "note": "..."}]}`, where `note` is optional and shown in parentheses.

---

## License

This project is licensed under the [MIT License](LICENSE).

