// ============================================================
// Stock Research Agent - Agentic Loop with Gemini + 3 Tools
// ============================================================

const GEMINI_MODEL = "gemini-2.0-flash";
const MAX_ITERATIONS = 8;

// ------------------ Tool Definitions (for Gemini) -----------
const toolDeclarations = [
  {
    name: "fetch_stock_news",
    description: "Fetches recent news headlines about an Indian stock from Google News RSS (India locale). Use this first to gather news events.",
    parameters: {
      type: "object",
      properties: {
        ticker: { type: "string", description: "Indian NSE ticker (use the .NS suffix), e.g. RELIANCE.NS, TCS.NS, INFY.NS, HDFCBANK.NS, or index symbol ^NSEI (Nifty 50), ^NSEBANK (Bank Nifty)" },
        days: { type: "number", description: "Number of days back to search (1-30)" }
      },
      required: ["ticker", "days"]
    }
  },
  {
    name: "fetch_stock_prices",
    description: "Fetches daily historical prices for an Indian stock or index from Yahoo Finance. Returns date, open, close, and percent change (in INR).",
    parameters: {
      type: "object",
      properties: {
        ticker: { type: "string", description: "Indian NSE ticker with .NS suffix (e.g. RELIANCE.NS) or index (e.g. ^NSEI for Nifty 50, ^NSEBANK for Bank Nifty)" },
        days: { type: "number", description: "Number of days of history (1-60)" }
      },
      required: ["ticker", "days"]
    }
  },
  {
    name: "find_significant_moves",
    description: "Finds days with price moves above a threshold. Preferred: pass the exact prices array returned by fetch_stock_prices. Fallback: pass ticker+days and the tool will re-fetch internally.",
    parameters: {
      type: "object",
      properties: {
        prices: {
          type: "array",
          description: "The full prices array from a previous fetch_stock_prices result. Each item has {date, open, close, pctChange}.",
          items: {
            type: "object",
            properties: {
              date: { type: "string" },
              pctChange: { type: "number" },
              close: { type: "number" }
            }
          }
        },
        ticker: { type: "string", description: "Fallback: NSE ticker with .NS suffix, used only if 'prices' is omitted." },
        days: { type: "number", description: "Fallback: days of history to re-fetch, used only if 'prices' is omitted." },
        thresholdPct: { type: "number", description: "Absolute percent threshold, e.g. 2 for moves >= 2%. Default 2." }
      },
      required: ["thresholdPct"]
    }
  }
];

// ------------------ Tool Implementations --------------------
function coerceInt(v, fallback) {
  const n = typeof v === "string" ? parseInt(v, 10) : Number(v);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : fallback;
}
function coerceNum(v, fallback) {
  const n = typeof v === "string" ? parseFloat(v) : Number(v);
  return Number.isFinite(n) ? n : fallback;
}
function cleanTicker(t) {
  if (typeof t !== "string") throw new Error("ticker must be a string (e.g. RELIANCE.NS)");
  return t.trim();
}

async function fetch_stock_news({ ticker, days }) {
  ticker = cleanTicker(ticker);
  days = coerceInt(days, 14);
  const indexMap = { "^NSEI": "Nifty 50", "^NSEBANK": "Bank Nifty", "^BSESN": "Sensex" };
  const cleanName = indexMap[ticker] || ticker.replace(/\.(NS|BO)$/i, "").replace(/^\^/, "");
  const query = `${cleanName} stock NSE India`;
  const url = `https://news.google.com/rss/search?q=${encodeURIComponent(query)}+when:${days}d&hl=en-IN&gl=IN&ceid=IN:en`;
  const res = await fetch(url);
  if (!res.ok) throw new Error(`News fetch failed: ${res.status}`);
  const text = await res.text();
  const items = [];
  const itemRegex = /<item>([\s\S]*?)<\/item>/g;
  let m;
  while ((m = itemRegex.exec(text)) !== null && items.length < 15) {
    const block = m[1];
    const title = (block.match(/<title>(?:<!\[CDATA\[)?([\s\S]*?)(?:\]\]>)?<\/title>/) || [])[1] || "";
    const pubDate = (block.match(/<pubDate>([\s\S]*?)<\/pubDate>/) || [])[1] || "";
    const source = (block.match(/<source[^>]*>([\s\S]*?)<\/source>/) || [])[1] || "";
    const date = pubDate ? new Date(pubDate).toISOString().slice(0, 10) : "";
    items.push({ title: title.trim(), date, source: source.trim() });
  }
  return { ticker, days, count: items.length, news: items };
}

async function fetch_stock_prices({ ticker, days }) {
  ticker = cleanTicker(ticker);
  days = coerceInt(days, 14);
  const period2 = Math.floor(Date.now() / 1000);
  const period1 = period2 - (days + 3) * 86400;
  const url = `https://query1.finance.yahoo.com/v7/finance/chart/${encodeURIComponent(ticker)}?period1=${period1}&period2=${period2}&interval=1d`;
  const res = await fetch(url);
  if (!res.ok) throw new Error(`Price fetch failed: ${res.status} (check ticker — NSE stocks need .NS suffix, e.g. RELIANCE.NS)`);
  const data = await res.json();
  const result = data?.chart?.result?.[0];
  if (!result) throw new Error("No price data returned");
  const timestamps = result.timestamp || [];
  const quote = result.indicators?.quote?.[0] || {};
  const opens = quote.open || [];
  const closes = quote.close || [];
  const prices = [];
  for (let i = 0; i < timestamps.length; i++) {
    if (closes[i] == null || opens[i] == null) continue;
    const date = new Date(timestamps[i] * 1000).toISOString().slice(0, 10);
    const open = opens[i];
    const close = closes[i];
    const pctChange = ((close - open) / open) * 100;
    prices.push({
      date,
      open: +open.toFixed(2),
      close: +close.toFixed(2),
      pctChange: +pctChange.toFixed(2)
    });
  }
  return { ticker, days, count: prices.length, prices };
}

async function find_significant_moves({ prices, ticker, days, thresholdPct }) {
  const threshold = Math.abs(coerceNum(thresholdPct, 2));

  // Some small models pass `prices` as a JSON string instead of an array
  if (typeof prices === "string") {
    try { prices = JSON.parse(prices); } catch { /* leave as string — will fail validation below */ }
  }

  const looksValid = Array.isArray(prices)
    && prices.length > 0
    && typeof prices[0] === "object"
    && prices[0] !== null
    && "pctChange" in prices[0];

  // If the prices array is missing or malformed, re-fetch using ticker+days
  if (!looksValid) {
    if (!ticker) {
      throw new Error("find_significant_moves: 'prices' array was missing or malformed (expected [{date, pctChange, close}, ...]). Pass the full prices array from fetch_stock_prices, OR provide ticker + days so we can re-fetch.");
    }
    const result = await fetch_stock_prices({ ticker, days });
    prices = result.prices;
  }

  const significant = prices
    .filter(p => p && typeof p === "object" && Math.abs(coerceNum(p.pctChange, 0)) >= threshold)
    .map(p => ({
      date: p.date,
      pctChange: coerceNum(p.pctChange, 0),
      direction: coerceNum(p.pctChange, 0) >= 0 ? "UP" : "DOWN",
      close: p.close
    }));

  return { threshold, inputCount: prices.length, significantCount: significant.length, significant };
}

const toolRegistry = {
  fetch_stock_news,
  fetch_stock_prices,
  find_significant_moves
};

// ------------------ System Prompt ---------------------------
const SYSTEM_PROMPT =
`You are an Indian stock market research agent (NSE/BSE focused). You answer questions by invoking the available tools.

CRITICAL RULES:
- You MUST invoke tools via the tool-calling mechanism. Do NOT describe tool calls in plain text or JSON code-blocks. If you want to call a tool, emit a real tool_call.
- Call EXACTLY ONE tool per turn. Wait for the actual tool result before deciding the next call.
- NEVER invent, guess, or use placeholder data. Only use data returned by previous tool calls.
- After all needed tools have been called, produce the final answer in plain text (no more tool calls).

Ticker conventions (use exactly these formats):
- NSE equities: append .NS → RELIANCE.NS, TCS.NS, INFY.NS, HDFCBANK.NS, ICICIBANK.NS, SBIN.NS, ITC.NS, LT.NS, TATAMOTORS.NS, ADANIENT.NS
- Indices: ^NSEI (Nifty 50), ^NSEBANK (Bank Nifty), ^BSESN (Sensex)
- Prices are in INR.

Strategy (one tool per turn):
Turn 1: Call fetch_stock_news with {ticker, days}.
Turn 2: Call fetch_stock_prices with {ticker, days}.
Turn 3: Call find_significant_moves. Easiest: pass {ticker, days, thresholdPct: 2} and the tool will re-analyse internally. (Passing the full prices array works too, but do not invent or truncate it.)
Turn 4: Final answer in plain text — correlate ONLY the headlines about the EXACT company whose ticker you queried (e.g. for RELIANCE.NS, ignore headlines about Reliance Power, Reliance Infra, Jio Financial, etc. — those are different companies). Cite specific dates and INR close prices for the big-move days.

Always pass "days" as an integer (e.g. 14, not "14"). Always include ticker in calls that need it.`;

// ------------------ Agent Loop Dispatcher -------------------
async function runAgent(userQuery, config) {
  if (config.backend === "ollama") {
    return runAgentOllama(userQuery, config.ollamaUrl, config.ollamaModel);
  }
  return runAgentGemini(userQuery, config.geminiKey);
}

async function executeTool(name, args) {
  const fn = toolRegistry[name];
  if (!fn) throw new Error(`Unknown tool: ${name}`);
  return fn(args || {});
}

// Fallback: some models describe tool calls as inline JSON in text
// instead of using the tool-call API. Extract them manually.
function extractToolCallsFromText(text) {
  if (!text) return [];
  const validNames = Object.keys(toolRegistry);
  const results = [];
  for (let i = 0; i < text.length; i++) {
    if (text[i] !== "{") continue;
    let depth = 0, inStr = false, esc = false;
    for (let j = i; j < text.length; j++) {
      const c = text[j];
      if (esc) { esc = false; continue; }
      if (c === "\\") { esc = true; continue; }
      if (c === '"') { inStr = !inStr; continue; }
      if (inStr) continue;
      if (c === "{") depth++;
      else if (c === "}") {
        depth--;
        if (depth === 0) {
          const candidate = text.slice(i, j + 1);
          try {
            const obj = JSON.parse(candidate);
            const name = obj?.name || obj?.tool || obj?.function;
            const args = obj?.parameters || obj?.arguments || obj?.args || obj?.input;
            if (typeof name === "string" && validNames.includes(name) && args && typeof args === "object") {
              results.push({ name, arguments: args });
            }
          } catch { /* not JSON */ }
          i = j; // skip past this block
          break;
        }
      }
    }
  }
  return results;
}

// ------------------ Gemini Backend --------------------------
async function runAgentGemini(userQuery, apiKey) {
  const history = [
    {
      role: "user",
      parts: [{ text: `${SYSTEM_PROMPT}\n\nUser question: ${userQuery}` }]
    }
  ];

  for (let iter = 0; iter < MAX_ITERATIONS; iter++) {
    renderStep("thought", `Iteration ${iter + 1}: calling Gemini...`, true);
    const response = await callGemini(history, apiKey);
    removeLoadingStep();

    const candidate = response?.candidates?.[0];
    if (!candidate) throw new Error("No candidate in response: " + JSON.stringify(response));

    const parts = candidate.content?.parts || [];
    history.push({ role: "model", parts });

    let textParts = [];
    let functionCall = null;
    for (const p of parts) {
      if (p.text) textParts.push(p.text);
      if (p.functionCall) functionCall = p.functionCall;
    }

    if (textParts.length) renderStep("thought", textParts.join("\n"));

    if (!functionCall) {
      renderStep("final", textParts.join("\n") || "(No final answer produced)");
      return;
    }

    const { name, args } = functionCall;
    renderStep("tool-call", `${name}(${JSON.stringify(args || {}, null, 2)})`);

    let toolResult;
    try {
      toolResult = await executeTool(name, args);
    } catch (err) {
      toolResult = { error: String(err.message || err) };
    }
    renderStep("tool-result", `${name} returned:`, false, toolResult);

    history.push({
      role: "user",
      parts: [{ functionResponse: { name, response: { result: toolResult } } }]
    });
  }

  renderStep("error", `Agent stopped after ${MAX_ITERATIONS} iterations without a final answer.`);
}

async function callGemini(history, apiKey) {
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${GEMINI_MODEL}:generateContent?key=${apiKey}`;
  const body = {
    contents: history,
    tools: [{ functionDeclarations: toolDeclarations }],
    toolConfig: { functionCallingConfig: { mode: "AUTO" } }
  };
  const res = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body)
  });
  if (!res.ok) {
    const errText = await res.text();
    throw new Error(`Gemini API error ${res.status}: ${errText}`);
  }
  return res.json();
}

// ------------------ Ollama Backend --------------------------
// Ollama /api/chat accepts OpenAI-style `tools`. Convert our declarations.
const ollamaTools = toolDeclarations.map(t => ({
  type: "function",
  function: { name: t.name, description: t.description, parameters: t.parameters }
}));

async function runAgentOllama(userQuery, ollamaUrl, model) {
  if (!model) throw new Error("Ollama model name is not set. Open settings and enter a model (e.g. llama3.1).");
  const baseUrl = (ollamaUrl || "http://localhost:11434").replace(/\/+$/, "");

  const messages = [
    { role: "system", content: SYSTEM_PROMPT },
    { role: "user", content: userQuery }
  ];

  for (let iter = 0; iter < MAX_ITERATIONS; iter++) {
    renderStep("thought", `Iteration ${iter + 1}: calling Ollama (${model})...`, true);
    const response = await callOllama(baseUrl, model, messages);
    removeLoadingStep();

    const msg = response?.message;
    if (!msg) throw new Error("No message in Ollama response: " + JSON.stringify(response));

    const text = (msg.content || "").trim();
    let toolCalls = msg.tool_calls || [];
    let usedFallback = false;

    // Fallback: if the model described tools in text instead of emitting tool_calls,
    // parse the JSON out and run the FIRST one (ignore speculative placeholders).
    if (!toolCalls.length && text) {
      const parsed = extractToolCallsFromText(text);
      if (parsed.length) {
        toolCalls = [{ function: parsed[0] }];
        usedFallback = true;
      }
    }

    // Push the assistant turn back onto history so the model has full context.
    // If we synthesised a tool_call from text, still include it so the next
    // tool-result message has something to match against.
    messages.push({
      role: "assistant",
      content: usedFallback ? "" : (msg.content || ""),
      ...(toolCalls.length ? { tool_calls: toolCalls } : {})
    });

    if (text) renderStep("thought", text + (usedFallback ? "\n\n[Note: extracted tool call from text — model did not emit a proper tool_call.]" : ""));

    if (!toolCalls.length) {
      renderStep("final", text || "(No final answer produced — the model may not support tool calling. Try llama3.1 or qwen2.5.)");
      return;
    }

    // Execute tool calls in order (usually just one per turn)
    for (const tc of toolCalls) {
      const name = tc.function?.name;
      let args = tc.function?.arguments || {};
      // Some models return arguments as a JSON string; normalise to object
      if (typeof args === "string") {
        try { args = JSON.parse(args); } catch { /* keep string */ }
      }
      renderStep("tool-call", `${name}(${JSON.stringify(args, null, 2)})`);

      let toolResult;
      try {
        toolResult = await executeTool(name, args);
      } catch (err) {
        toolResult = { error: String(err.message || err) };
      }
      renderStep("tool-result", `${name} returned:`, false, toolResult);

      messages.push({
        role: "tool",
        content: JSON.stringify(toolResult)
      });
    }
  }

  renderStep("error", `Agent stopped after ${MAX_ITERATIONS} iterations without a final answer.`);
}

async function callOllama(baseUrl, model, messages) {
  const res = await fetch(`${baseUrl}/api/chat`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      model,
      messages,
      tools: ollamaTools,
      stream: false,
      options: { temperature: 0.2 }
    })
  });
  if (!res.ok) {
    const errText = await res.text();
    throw new Error(`Ollama error ${res.status}: ${errText}. If CORS: start ollama with OLLAMA_ORIGINS="chrome-extension://*" ollama serve`);
  }
  return res.json();
}

// ------------------ UI Rendering ----------------------------
const chainEl = () => document.getElementById("chain");

// Persistent log of every step so we can copy it to clipboard.
let sessionLog = [];

function renderStep(kind, body, loading = false, data = null) {
  if (!loading && kind !== "error") {
    sessionLog.push({
      kind,
      body: String(body || ""),
      data: data || null,
      ts: new Date().toISOString()
    });
  } else if (kind === "error") {
    sessionLog.push({ kind, body: String(body || ""), ts: new Date().toISOString() });
  }

  const step = document.createElement("div");
  step.className = `step ${kind}`;
  if (loading) step.dataset.loading = "true";

  const labels = {
    "thought": "Reasoning",
    "tool-call": "Tool Call",
    "tool-result": "Tool Result",
    "final": "Final Answer",
    "error": "Error"
  };

  const label = document.createElement("div");
  label.className = "step-label";
  label.textContent = labels[kind] || kind;
  if (loading) {
    const spinner = document.createElement("span");
    spinner.className = "loading";
    label.appendChild(spinner);
  }

  const bodyEl = document.createElement("div");
  bodyEl.className = "step-body";

  if (kind === "tool-call") {
    const pre = document.createElement("pre");
    pre.textContent = body;
    bodyEl.appendChild(pre);
  } else if (kind === "tool-result" && data) {
    bodyEl.textContent = body;
    const pre = document.createElement("pre");
    pre.textContent = JSON.stringify(data, null, 2);
    bodyEl.appendChild(pre);
  } else {
    bodyEl.textContent = body;
  }

  step.appendChild(label);
  step.appendChild(bodyEl);
  chainEl().appendChild(step);
  step.scrollIntoView({ behavior: "smooth", block: "end" });
}

function removeLoadingStep() {
  const loading = chainEl().querySelector('.step[data-loading="true"]');
  if (loading) loading.remove();
}

function clearChain() {
  chainEl().innerHTML = "";
  sessionLog = [];
}

function formatLogForClipboard(userQuery, backendLabel) {
  const header = [
    "=== Stock Research Agent — Run Log ===",
    `Timestamp: ${new Date().toISOString()}`,
    `Backend:   ${backendLabel}`,
    `Query:     ${userQuery}`,
    "",
    "--- Reasoning chain (Query → LLM Response → Tool Call → Tool Result → ... → Final) ---",
    ""
  ].join("\n");

  const labels = {
    "thought":     "[LLM REASONING]",
    "tool-call":   "[TOOL CALL]",
    "tool-result": "[TOOL RESULT]",
    "final":       "[FINAL ANSWER]",
    "error":       "[ERROR]"
  };

  const body = sessionLog.map((s, i) => {
    const lines = [`--- Step ${i + 1} ${labels[s.kind] || s.kind} (${s.ts}) ---`, s.body];
    if (s.data) lines.push(JSON.stringify(s.data, null, 2));
    return lines.join("\n");
  }).join("\n\n");

  return header + body + "\n\n=== End of log ===\n";
}

// ------------------ UI Wiring -------------------------------
document.addEventListener("DOMContentLoaded", async () => {
  const runBtn = document.getElementById("runBtn");
  const queryEl = document.getElementById("query");
  const apiKeyEl = document.getElementById("apiKey");
  const ollamaUrlEl = document.getElementById("ollamaUrl");
  const ollamaModelEl = document.getElementById("ollamaModel");
  const settingsBtn = document.getElementById("settingsBtn");
  const settingsPanel = document.getElementById("settingsPanel");
  const saveKeyBtn = document.getElementById("saveKey");
  const geminiFields = document.getElementById("geminiFields");
  const ollamaFields = document.getElementById("ollamaFields");
  const backendRadios = document.querySelectorAll('input[name="backend"]');

  function applyBackendChoice(backend) {
    if (backend === "ollama") {
      geminiFields.classList.add("hidden");
      ollamaFields.classList.remove("hidden");
    } else {
      geminiFields.classList.remove("hidden");
      ollamaFields.classList.add("hidden");
    }
  }

  // Load saved settings
  const stored = await chrome.storage.local.get(["backend", "geminiKey", "ollamaUrl", "ollamaModel"]);
  const backend = stored.backend || "gemini";
  document.querySelector(`input[name="backend"][value="${backend}"]`).checked = true;
  applyBackendChoice(backend);
  if (stored.geminiKey) apiKeyEl.value = stored.geminiKey;
  if (stored.ollamaUrl) ollamaUrlEl.value = stored.ollamaUrl;
  if (stored.ollamaModel) ollamaModelEl.value = stored.ollamaModel;

  const needsSetup = (backend === "gemini" && !stored.geminiKey)
                  || (backend === "ollama" && !stored.ollamaModel);
  if (needsSetup) settingsPanel.classList.remove("hidden");

  backendRadios.forEach(r => {
    r.addEventListener("change", () => applyBackendChoice(r.value));
  });

  settingsBtn.addEventListener("click", () => {
    settingsPanel.classList.toggle("hidden");
  });

  saveKeyBtn.addEventListener("click", async () => {
    const chosen = document.querySelector('input[name="backend"]:checked').value;
    const payload = {
      backend: chosen,
      geminiKey: apiKeyEl.value.trim(),
      ollamaUrl: ollamaUrlEl.value.trim() || "http://localhost:11434",
      ollamaModel: ollamaModelEl.value.trim()
    };
    await chrome.storage.local.set(payload);
    settingsPanel.classList.add("hidden");
  });

  document.querySelectorAll(".example-btn").forEach(btn => {
    btn.addEventListener("click", () => {
      queryEl.value = btn.dataset.q;
    });
  });

  const chainHeader = document.getElementById("chainHeader");
  const copyLogsBtn = document.getElementById("copyLogsBtn");
  let lastQuery = "";
  let lastBackendLabel = "";

  copyLogsBtn.addEventListener("click", async () => {
    if (!sessionLog.length) return;
    const text = formatLogForClipboard(lastQuery, lastBackendLabel);
    try {
      await navigator.clipboard.writeText(text);
      copyLogsBtn.textContent = "Copied!";
      copyLogsBtn.classList.add("copied");
      setTimeout(() => {
        copyLogsBtn.textContent = "Copy Logs";
        copyLogsBtn.classList.remove("copied");
      }, 1500);
    } catch (err) {
      renderStep("error", "Clipboard write failed: " + err.message);
    }
  });

  runBtn.addEventListener("click", async () => {
    const query = queryEl.value.trim();
    const config = await chrome.storage.local.get(["backend", "geminiKey", "ollamaUrl", "ollamaModel"]);
    config.backend = config.backend || "gemini";

    if (config.backend === "gemini" && !config.geminiKey) {
      settingsPanel.classList.remove("hidden");
      renderStep("error", "Please set your Gemini API key first (gear icon).");
      return;
    }
    if (config.backend === "ollama" && !config.ollamaModel) {
      settingsPanel.classList.remove("hidden");
      renderStep("error", "Please set your Ollama model name first (gear icon).");
      return;
    }
    if (!query) {
      renderStep("error", "Please enter a research question.");
      return;
    }

    clearChain();
    chainHeader.classList.remove("hidden");
    lastQuery = query;
    lastBackendLabel = config.backend === "ollama"
      ? `Ollama (${config.ollamaModel} @ ${config.ollamaUrl || "http://localhost:11434"})`
      : `Gemini API (${GEMINI_MODEL})`;

    runBtn.disabled = true;
    runBtn.textContent = "Running...";

    try {
      await runAgent(query, config);
    } catch (err) {
      removeLoadingStep();
      renderStep("error", String(err.message || err));
    } finally {
      runBtn.disabled = false;
      runBtn.textContent = "Run Agent";
    }
  });
});
