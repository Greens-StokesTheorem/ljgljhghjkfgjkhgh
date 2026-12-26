// Optional AI layer for SyncedSpace.
//
// A single OpenAI-compatible cloud client. Config lives in
// backend/ai-config.json (gitignored) alongside the sync config. The same
// request shape works for OpenAI, OpenRouter, Groq, Together, a local
// llama.cpp/Ollama server, etc. — anything exposing /chat/completions.
import fs from "fs";
import path from "path";
import crypto from "crypto";
import { fileURLToPath } from "url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const CONFIG_PATH = path.join(__dirname, "ai-config.json");

// OpenCode Go requires a stable session id on every request (prompt-cache
// routing); other OpenAI-compatible providers ignore the extra header.
const SESSION_ID = crypto.randomUUID();

// Free-tier models stall sometimes — bound every upstream call so a hung
// provider surfaces as a clear 504 instead of hanging the UI forever.
const AI_TIMEOUT_MS = 90_000;

const DEFAULTS = {
  baseUrl: "https://api.openai.com/v1",
  apiKey: "",
  model: "gpt-4o-mini",
};

export function loadConfig() {
  try {
    const parsed = JSON.parse(fs.readFileSync(CONFIG_PATH, "utf8"));
    return {
      baseUrl: parsed.baseUrl || DEFAULTS.baseUrl,
      apiKey: parsed.apiKey || "",
      model: parsed.model || DEFAULTS.model,
    };
  } catch {
    return { ...DEFAULTS };
  }
}

export function saveConfig(cfg) {
  const next = {
    baseUrl: String(cfg?.baseUrl || DEFAULTS.baseUrl).replace(/\/+$/, ""),
    apiKey: String(cfg?.apiKey || ""),
    model: String(cfg?.model || DEFAULTS.model),
  };
  fs.writeFileSync(CONFIG_PATH, JSON.stringify(next, null, 2), { mode: 0o600 });
  try {
    fs.chmodSync(CONFIG_PATH, 0o600);
  } catch {}
  return next;
}

export function isConfigured(cfg = loadConfig()) {
  return !!(cfg && cfg.apiKey && cfg.baseUrl && cfg.model);
}

// POST /chat/completions and return the assistant message content (string).
export async function chat(messages, { json = false, temperature = 0.2 } = {}) {
  const cfg = loadConfig();
  if (!isConfigured(cfg)) {
    throw Object.assign(new Error("AI not configured"), { status: 400 });
  }

  const baseUrl = cfg.baseUrl.replace(/\/+$/, "");
  const body = {
    model: cfg.model,
    messages,
    temperature,
  };
  if (json) body.response_format = { type: "json_object" };

  // Free-tier providers can stall instead of answering — fail fast with a
  // clear error rather than hanging the request (and the UI) forever.
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), AI_TIMEOUT_MS);
  const headers = {
    "Content-Type": "application/json",
    Authorization: `Bearer ${cfg.apiKey}`,
    "User-Agent": "SyncedSpace/1.0",
    "x-opencode-session": SESSION_ID,
  };
  async function post(payload) {
    return fetch(`${baseUrl}/chat/completions`, {
      method: "POST",
      headers,
      body: JSON.stringify(payload),
      signal: ctrl.signal,
    });
  }
  let res;
  try {
    res = await post(body);
    let payload = body;
    if (!res.ok && json) {
      // Some providers reject response_format: json_object outright — retry
      // the same prompt without it and parse JSON out of the prose instead
      // (extractJson tolerates fences and surrounding text). 4xx responses
      // spend no completion tokens, so the extra attempt is free.
      const { response_format, ...plainBody } = body;
      const retry = await post(plainBody);
      if (retry.ok) res = retry;
      else payload = plainBody;
    }
    if (!res.ok && (res.status === 429 || res.status === 503)) {
      // Transient provider flake (common on free tiers — the same request
      // often succeeds seconds later). One delayed retry before giving up;
      // it shares the overall abort budget above, so a hung provider still
      // surfaces as a 504, never a hang.
      await new Promise((r) => setTimeout(r, 3000));
      const again = await post(payload);
      if (again.ok) res = again;
    }
  } catch (err) {
    if (err?.name === "AbortError") {
      throw Object.assign(
        new Error(
          "AI timed out — the model is not responding right now. Try again or pick a different model in Settings → AI.",
        ),
        { status: 504 },
      );
    }
    throw Object.assign(new Error(`AI request failed: ${err.message}`), {
      status: 502,
    });
  } finally {
    clearTimeout(timer);
  }

  if (!res.ok) {
    const txt = await res.text().catch(() => "");
    throw Object.assign(
      new Error(
        `AI error ${res.status}: ${res.statusText} ${txt.slice(0, 200)}`.trim(),
      ),
      { status: 502 },
    );
  }

  const data = await res.json();
  const content = data?.choices?.[0]?.message?.content;
  if (typeof content !== "string") {
    throw Object.assign(new Error("AI returned an empty response"), {
      status: 502,
    });
  }
  return content;
}

// Tolerant JSON parse: accepts ```json fences and stray prose around an object.
export function extractJson(text) {
  if (typeof text !== "string") {
    throw new Error("AI response was not a string");
  }
  let s = text.trim();
  const fence = s.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i);
  if (fence) s = fence[1].trim();
  try {
    return JSON.parse(s);
  } catch {
    const start = s.indexOf("{");
    const end = s.lastIndexOf("}");
    if (start !== -1 && end > start) {
      try {
        return JSON.parse(s.slice(start, end + 1));
      } catch {}
    }
    throw new Error("AI response was not valid JSON");
  }
}

// chat() + extractJson with retries. Providers without strict JSON mode
// (and plain sampling variance) sometimes answer in prose despite being
// told otherwise — rather than failing the whole request on the first
// non-JSON reply, ask again (up to `attempts` total), nudging harder for
// JSON-only output on retries. Only parse failures retry: a hung provider
// still throws out of chat() immediately, so stalls keep failing fast.
export async function chatJson(
  messages,
  { attempts = 3, temperature = 0.2 } = {},
) {
  let lastErr = null;
  for (let i = 0; i < Math.max(1, attempts); i++) {
    const attemptMessages =
      i === 0
        ? messages
        : [
            ...messages,
            {
              role: "user",
              content: "Return ONLY the JSON object and nothing else.",
            },
          ];
    const raw = await chat(attemptMessages, { json: true, temperature });
    try {
      return extractJson(raw);
    } catch (err) {
      lastErr = err;
    }
  }
  throw lastErr;
}
