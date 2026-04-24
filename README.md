# Indian Stock Research Agent - Chrome Extension

Agentic AI Chrome extension that performs multi-step research on Indian stocks (NSE/BSE) by linking news events to price movements. Powered by Google Gemini with function calling.

## What it does

Given a question like *"Find news about RELIANCE in the last 14 days and correlate with the price changes"*, the agent:

1. Calls Gemini → Gemini decides to call `fetch_stock_news`
2. Tool returns news → agent sends it back to Gemini
3. Gemini decides to call `fetch_stock_prices`
4. Tool returns prices → sent back
5. Gemini decides to call `find_significant_moves`
6. Tool returns big-move days → sent back
7. Gemini produces the final correlation answer

Full history is passed to Gemini on every call (Query1 → Response → Tool Result → Query2 → ...). The popup shows **every reasoning step, tool call, and tool result** — not just the final answer.

## 3 Custom Tools

| Tool | Purpose | Source |
|------|---------|--------|
| `fetch_stock_news(ticker, days)` | Recent headlines (India locale) | Google News RSS |
| `fetch_stock_prices(ticker, days)` | Daily OHLC + % change (INR) | Yahoo Finance |
| `find_significant_moves(prices, thresholdPct)` | Filter days with big moves | Local computation |

## Ticker formats

- **NSE equities** — append `.NS`: `RELIANCE.NS`, `TCS.NS`, `INFY.NS`, `HDFCBANK.NS`, `ICICIBANK.NS`, `SBIN.NS`, `ITC.NS`, `LT.NS`, `TATAMOTORS.NS`, `ADANIENT.NS`
- **BSE equities** — append `.BO` (e.g. `RELIANCE.BO`)
- **Indices** — `^NSEI` (Nifty 50), `^NSEBANK` (Bank Nifty), `^BSESN` (Sensex)

## Setup

1. Open `chrome://extensions`, enable **Developer mode**, click **Load unpacked** → select the `stock-agent-extension` folder.
2. Click the extension icon → click the gear → pick a backend (see below) → **Save Settings**.
3. Enter a query or click an example button → **Run Agent**.

### Backend: Gemini API (cloud)

- Get a free key at https://aistudio.google.com/apikey
- Paste into the settings panel. Done.

### Backend: Ollama (local model)

1. Install Ollama and pull a tool-capable model. Recommended:
   ```bash
   ollama pull llama3.1          # best tool calling
   ollama pull qwen2.5           # also good
   ollama pull mistral-nemo      # another good option
   # gemma3 works too but has weak tool-calling — may just answer in plain text
   ```
2. **Start Ollama with CORS allowed for Chrome extensions** (Chrome blocks localhost calls from an extension origin otherwise):
   ```bash
   OLLAMA_ORIGINS="chrome-extension://*" ollama serve
   ```
   If Ollama is already running as a system service, stop it first (`killall ollama` on macOS) then re-launch with the env var.
3. In the settings panel: choose **Ollama (local)**, keep the default URL `http://localhost:11434`, type the model name (e.g. `llama3.1`), hit **Save Settings**.

**Note on Gemma:** Gemma 2/3 doesn't have strong tool-calling fine-tuning, so it may answer from its own knowledge instead of calling tools. If that happens, switch to `llama3.1` or `qwen2.5` for the agentic loop.

## Example queries

- `Find news about Nifty 50 in the last 30 days and correlate it with the index's price moves. Use ^NSEI as the ticker.`
- `Research RELIANCE.NS: find major news in the last 14 days and which days had the biggest price moves`
- `Analyze TCS.NS: search news in the last 14 days, find significant price moves (>=1.5%), and link them together`
- `Analyze HDFCBANK.NS: find news in the last 7 days and correlate with the biggest price moves`

## Files

```
stock-agent-extension/
├── manifest.json       # MV3 extension config
├── popup.html          # UI shell
├── popup.css           # Styling for reasoning chain
├── popup.js            # Agent loop + tool implementations + Gemini API
├── icons/              # Extension icons
└── README.md           # This file
```
