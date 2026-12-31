import {
  AI_MAX_TWEET_CHARS,
  DEFAULT_SLOP_RUBRIC_PROMPT,
  type AiJudgment,
  type AiScanSettings,
} from "@xfilter/shared";

export interface AiPromptItem {
  restId: string;
  screenName: string;
  isBlueVerified: boolean;
  bio: string;
  text: string;
}

export interface AiClientOptions {
  fetchImpl?: typeof fetch;
}

const CUSTOM_PROMPT_SCHEMA_SUFFIX = `

Return ONLY valid JSON matching:
{"results":[{"restId":"<string>","label":"slop"|"normal","confidence":0.0..1.0,"reason":"<short <=40 chars>"}]}`;

export function truncateText(input: string, maxChars: number): string {
  const cleaned = input.replace(/\s+/g, " ").trim();
  if (cleaned.length <= maxChars) return cleaned;
  return `${cleaned.slice(0, maxChars - 1)}…`;
}

export function buildSystemPrompt(customPrompt: string): {
  prompt: string;
  isCustom: boolean;
} {
  const trimmed = customPrompt.trim();
  if (trimmed.length > 0) {
    return {
      prompt: `${trimmed}${CUSTOM_PROMPT_SCHEMA_SUFFIX}`,
      isCustom: true,
    };
  }
  return {
    prompt: DEFAULT_SLOP_RUBRIC_PROMPT,
    isCustom: false,
  };
}

export function stripMarkdownCodeFence(raw: string): string {
  const trimmed = raw.trim();
  const match = /^```(?:json)?\s*([\s\S]*?)\s*```$/i.exec(trimmed);
  return match?.[1]?.trim() ?? trimmed;
}

export function parseAiJudgments(rawContent: string): AiJudgment[] {
  const cleaned = stripMarkdownCodeFence(rawContent);
  let parsed: unknown;
  try {
    parsed = JSON.parse(cleaned);
  } catch (err) {
    throw new Error(
      `AI response is not valid JSON: ${err instanceof Error ? err.message : String(err)}`,
    );
  }

  const list = Array.isArray(parsed)
    ? parsed
    : typeof parsed === "object" &&
        parsed !== null &&
        Array.isArray((parsed as Record<string, unknown>).results)
      ? ((parsed as Record<string, unknown>).results as unknown[])
      : null;

  if (!list) {
    throw new Error('AI JSON response must contain a "results" array');
  }

  const judgments: AiJudgment[] = [];
  for (const item of list) {
    if (typeof item !== "object" || item === null) {
      throw new Error("AI result entry must be an object");
    }
    const obj = item as Record<string, unknown>;
    if (typeof obj.restId !== "string" || !obj.restId) {
      throw new Error("AI result entry missing restId");
    }
    if (obj.label !== "slop" && obj.label !== "normal") {
      throw new Error(`Invalid AI label "${String(obj.label)}" for ${obj.restId}`);
    }
    if (
      typeof obj.confidence !== "number" ||
      !Number.isFinite(obj.confidence) ||
      obj.confidence < 0 ||
      obj.confidence > 1
    ) {
      throw new Error(
        `Invalid AI confidence "${String(obj.confidence)}" for ${obj.restId}`,
      );
    }
    judgments.push({
      restId: obj.restId,
      label: obj.label,
      confidence: obj.confidence,
      reason: typeof obj.reason === "string" ? obj.reason.slice(0, 60) : "",
    });
  }

  return judgments;
}

/**
 * Calls any OpenAI-compatible /chat/completions endpoint from the extension
 * service worker. Never swallows HTTP/network/schema errors.
 */
export async function classifyBatchWithOpenAI(
  settings: AiScanSettings,
  items: readonly AiPromptItem[],
  options: AiClientOptions = {},
): Promise<{ judgments: AiJudgment[]; isCustomPrompt: boolean }> {
  if (items.length === 0) {
    return { judgments: [], isCustomPrompt: settings.customPrompt.trim().length > 0 };
  }

  const fetchImpl = options.fetchImpl ?? fetch;
  const baseUrl = settings.baseUrl.trim().replace(/\/+$/, "");
  if (!baseUrl) {
    throw new Error("AI Base URL is not configured");
  }
  if (!settings.model.trim()) {
    throw new Error("AI model is not configured");
  }

  const { prompt: systemPrompt, isCustom } = buildSystemPrompt(settings.customPrompt);
  const compactPayload = items.map((item) => ({
    restId: item.restId,
    handle: item.screenName,
    blue: item.isBlueVerified,
    bio: truncateText(item.bio, 120),
    text: truncateText(item.text, AI_MAX_TWEET_CHARS),
  }));

  const headers: Record<string, string> = {
    "Content-Type": "application/json",
  };
  if (settings.apiKey.trim()) {
    headers.Authorization = `Bearer ${settings.apiKey.trim()}`;
  }

  const endpoint = baseUrl.endsWith("/chat/completions")
    ? baseUrl
    : `${baseUrl}/chat/completions`;

  const response = await fetchImpl(endpoint, {
    method: "POST",
    headers,
    body: JSON.stringify({
      model: settings.model.trim(),
      temperature: 0,
      response_format: { type: "json_object" },
      messages: [
        { role: "system", content: systemPrompt },
        { role: "user", content: JSON.stringify({ items: compactPayload }) },
      ],
    }),
  });

  if (!response.ok) {
    const bodyText = await response.text().catch(() => "");
    throw new Error(
      `AI API error HTTP ${response.status}: ${bodyText.slice(0, 200)}`,
    );
  }

  const data = (await response.json()) as {
    choices?: Array<{ message?: { content?: string | null } }>;
  };
  const content = data.choices?.[0]?.message?.content;
  if (typeof content !== "string" || !content.trim()) {
    throw new Error("AI API returned empty completion content");
  }

  return {
    judgments: parseAiJudgments(content),
    isCustomPrompt: isCustom,
  };
}
