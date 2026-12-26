import type { AppConfig } from '../config.js';

export type LlmProviderName = 'gemini' | 'groq' | 'mock' | 'unconfigured';

export type LlmErrorCode =
  | 'UNCONFIGURED'
  | 'TIMEOUT'
  | 'RATE_LIMITED'
  | 'PROVIDER_ERROR'
  | 'INVALID_RESPONSE';

export class LlmProviderError extends Error {
  public readonly code: LlmErrorCode;
  public readonly retryable: boolean;
  public readonly statusCode?: number;
  public readonly retryAfterMs?: number;

  constructor(
    code: LlmErrorCode,
    message: string,
    options?: { retryable?: boolean; statusCode?: number; retryAfterMs?: number },
  ) {
    super(message);
    this.name = 'LlmProviderError';
    this.code = code;
    this.retryable = options?.retryable ?? false;
    this.statusCode = options?.statusCode;
    this.retryAfterMs = options?.retryAfterMs;
  }
}

export interface LlmGenerateOptions {
  systemPrompt: string;
  userPrompt: string;
  temperature?: number;
  maxTokens?: number;
  jsonMode?: boolean;
  timeoutMs?: number;
  /** Non-critical background callers (e.g. commentary) respect short 429 cooldowns. */
  respectCooldown?: boolean;
}

export interface LlmGenerateResult {
  text: string;
  provider: LlmProviderName;
  model: string;
  latencyMs: number;
}

export interface LlmProvider {
  readonly name: LlmProviderName;
  readonly model: string;
  readonly isConfigured: boolean;
  generate(options: LlmGenerateOptions, signal: AbortSignal): Promise<LlmGenerateResult>;
}

const DEFAULT_GEMINI_MODEL = 'gemini-3.5-flash-lite';
const DEFAULT_GROQ_MODEL = 'llama-3.1-8b-instant';

function parseRetryAfterMs(headerVal: string | null): number | undefined {
  if (!headerVal) return undefined;
  const seconds = Number.parseFloat(headerVal);
  if (Number.isFinite(seconds) && seconds > 0) {
    return Math.min(30_000, Math.round(seconds * 1000));
  }
  return undefined;
}

export class GeminiLlmProvider implements LlmProvider {
  readonly name = 'gemini' as const;
  readonly isConfigured = true;
  readonly model: string;

  constructor(
    private readonly apiKey: string,
    model?: string,
  ) {
    this.model = model && model.length > 0 ? model : DEFAULT_GEMINI_MODEL;
  }

  async generate(options: LlmGenerateOptions, signal: AbortSignal): Promise<LlmGenerateResult> {
    const startMs = Date.now();
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(
      this.model,
    )}:generateContent`;

    const response = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-goog-api-key': this.apiKey,
      },
      body: JSON.stringify({
        systemInstruction: {
          parts: [{ text: options.systemPrompt }],
        },
        contents: [
          {
            role: 'user',
            parts: [{ text: options.userPrompt }],
          },
        ],
        generationConfig: {
          temperature: options.temperature ?? 0.2,
          maxOutputTokens: options.maxTokens ?? 256,
          ...(options.jsonMode ? { responseMimeType: 'application/json' } : {}),
        },
      }),
      signal,
    });

    if (response.status === 429) {
      let detail = '';
      try {
        const errBody = (await response.json()) as { error?: { message?: string } };
        if (errBody?.error?.message) {
          detail = `: ${errBody.error.message.slice(0, 180)}`;
        }
      } catch {
        // Ignore body parse errors
      }
      throw new LlmProviderError('RATE_LIMITED', `Gemini API rate limit exceeded${detail}`, {
        retryable: true,
        statusCode: 429,
        retryAfterMs: parseRetryAfterMs(response.headers.get('retry-after')),
      });
    }

    if (!response.ok) {
      const retryable = response.status >= 500 || response.status === 408;
      let detail = '';
      try {
        const errBody = (await response.json()) as { error?: { message?: string } };
        if (errBody?.error?.message) {
          detail = `: ${errBody.error.message.slice(0, 180)}`;
        }
      } catch {
        // Ignore body parse errors
      }
      throw new LlmProviderError(
        'PROVIDER_ERROR',
        `Gemini API request failed with status ${response.status}${detail}`,
        { retryable, statusCode: response.status },
      );
    }

    const body = (await response.json()) as {
      candidates?: Array<{
        content?: { parts?: Array<{ text?: string }> };
      }>;
    };

    const text = body.candidates?.[0]?.content?.parts
      ?.map((p) => p.text ?? '')
      .join('')
      .trim();

    if (!text) {
      throw new LlmProviderError('INVALID_RESPONSE', 'Gemini returned an empty response', {
        retryable: false,
      });
    }

    return {
      text,
      provider: this.name,
      model: this.model,
      latencyMs: Date.now() - startMs,
    };
  }
}

export class GroqLlmProvider implements LlmProvider {
  readonly name = 'groq' as const;
  readonly isConfigured = true;
  readonly model: string;

  constructor(
    private readonly apiKey: string,
    model?: string,
  ) {
    this.model = model && model.length > 0 ? model : DEFAULT_GROQ_MODEL;
  }

  async generate(options: LlmGenerateOptions, signal: AbortSignal): Promise<LlmGenerateResult> {
    const startMs = Date.now();
    const response = await fetch('https://api.groq.com/openai/v1/chat/completions', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${this.apiKey}`,
      },
      body: JSON.stringify({
        model: this.model,
        temperature: options.temperature ?? 0.2,
        max_tokens: options.maxTokens ?? 256,
        ...(options.jsonMode ? { response_format: { type: 'json_object' } } : {}),
        messages: [
          { role: 'system', content: options.systemPrompt },
          { role: 'user', content: options.userPrompt },
        ],
      }),
      signal,
    });

    if (response.status === 429) {
      let detail = '';
      try {
        const errBody = (await response.json()) as { error?: { message?: string } };
        if (errBody?.error?.message) {
          detail = `: ${errBody.error.message.slice(0, 180)}`;
        }
      } catch {
        // Ignore body parse errors
      }
      throw new LlmProviderError('RATE_LIMITED', `Groq API rate limit exceeded${detail}`, {
        retryable: true,
        statusCode: 429,
        retryAfterMs: parseRetryAfterMs(response.headers.get('retry-after')),
      });
    }

    if (!response.ok) {
      const retryable = response.status >= 500 || response.status === 408;
      let detail = '';
      try {
        const errBody = (await response.json()) as { error?: { message?: string } };
        if (errBody?.error?.message) {
          detail = `: ${errBody.error.message.slice(0, 180)}`;
        }
      } catch {
        // Ignore body parse errors
      }
      throw new LlmProviderError(
        'PROVIDER_ERROR',
        `Groq API request failed with status ${response.status}${detail}`,
        { retryable, statusCode: response.status },
      );
    }

    const body = (await response.json()) as {
      choices?: Array<{ message?: { content?: string | null } }>;
    };

    const text = body.choices?.[0]?.message?.content?.trim();
    if (!text) {
      throw new LlmProviderError('INVALID_RESPONSE', 'Groq returned an empty response', {
        retryable: false,
      });
    }

    return {
      text,
      provider: this.name,
      model: this.model,
      latencyMs: Date.now() - startMs,
    };
  }
}

export class UnconfiguredLlmProvider implements LlmProvider {
  readonly name = 'unconfigured' as const;
  readonly model = 'none';
  readonly isConfigured = false;

  async generate(): Promise<LlmGenerateResult> {
    throw new LlmProviderError(
      'UNCONFIGURED',
      'No LLM provider credentials configured. Set GEMINI_API_KEY or GROQ_API_KEY on the server.',
      { retryable: false },
    );
  }
}

export function createLlmProviderFromConfig(
  config: Pick<AppConfig, 'AI_PROVIDER' | 'AI_MODEL' | 'GEMINI_API_KEY' | 'GROQ_API_KEY'>,
): LlmProvider {
  const geminiKey = config.GEMINI_API_KEY?.trim();
  const groqKey = config.GROQ_API_KEY?.trim();
  const explicitModel = config.AI_MODEL?.trim() || undefined;

  if (config.AI_PROVIDER === 'gemini') {
    return geminiKey ? new GeminiLlmProvider(geminiKey, explicitModel) : new UnconfiguredLlmProvider();
  }

  if (config.AI_PROVIDER === 'groq') {
    return groqKey ? new GroqLlmProvider(groqKey, explicitModel) : new UnconfiguredLlmProvider();
  }

  // auto mode: prefer Gemini if key is set, else Groq, else Unconfigured
  if (geminiKey) {
    return new GeminiLlmProvider(geminiKey, explicitModel);
  }
  if (groqKey) {
    return new GroqLlmProvider(groqKey, explicitModel);
  }
  return new UnconfiguredLlmProvider();
}

export interface ResilientLlmClientOptions {
  provider: LlmProvider;
  defaultTimeoutMs?: number;
  maxRetries?: number;
  maxConcurrency?: number;
  baseRetryDelayMs?: number;
  rateLimitCooldownMs?: number;
}

/**
 * Resilient wrapper enforcing concurrency caps, per-request AbortController timeouts,
 * bounded retries with jitter, and short cooldowns after sustained 429 rate limits.
 */
export class ResilientLlmClient {
  private readonly provider: LlmProvider;
  private readonly defaultTimeoutMs: number;
  private readonly maxRetries: number;
  private readonly maxConcurrency: number;
  private readonly baseRetryDelayMs: number;
  private readonly rateLimitCooldownMs: number;

  private activeCount = 0;
  private readonly waiters: Array<() => void> = [];
  private cooldownUntilMs = 0;

  constructor(options: ResilientLlmClientOptions) {
    this.provider = options.provider;
    this.defaultTimeoutMs = options.defaultTimeoutMs ?? 8000;
    this.maxRetries = options.maxRetries ?? 2;
    this.maxConcurrency = options.maxConcurrency ?? 3;
    this.baseRetryDelayMs = options.baseRetryDelayMs ?? 300;
    this.rateLimitCooldownMs = options.rateLimitCooldownMs ?? 15_000;
  }

  get providerName(): LlmProviderName {
    return this.provider.name;
  }

  get model(): string {
    return this.provider.model;
  }

  get isConfigured(): boolean {
    return this.provider.isConfigured;
  }

  private async acquireSlot(): Promise<void> {
    if (this.activeCount < this.maxConcurrency) {
      this.activeCount += 1;
      return;
    }
    await new Promise<void>((resolve) => {
      this.waiters.push(resolve);
    });
    this.activeCount += 1;
  }

  private releaseSlot(): void {
    this.activeCount = Math.max(0, this.activeCount - 1);
    const next = this.waiters.shift();
    if (next) {
      next();
    }
  }

  async generate(options: LlmGenerateOptions): Promise<LlmGenerateResult> {
    if (!this.provider.isConfigured) {
      throw new LlmProviderError(
        'UNCONFIGURED',
        'No LLM provider credentials configured. Set GEMINI_API_KEY or GROQ_API_KEY on the server.',
        { retryable: false },
      );
    }

    if (options.respectCooldown && Date.now() < this.cooldownUntilMs) {
      throw new LlmProviderError(
        'RATE_LIMITED',
        'Provider temporarily in cooldown after rate limit.',
        { retryable: false, statusCode: 429 },
      );
    }

    await this.acquireSlot();
    try {
      const timeoutMs = options.timeoutMs ?? this.defaultTimeoutMs;
      let lastError: LlmProviderError | null = null;

      for (let attempt = 0; attempt <= this.maxRetries; attempt++) {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), timeoutMs);

        try {
          const result = await this.provider.generate(options, controller.signal);
          clearTimeout(timer);
          return result;
        } catch (err) {
          clearTimeout(timer);

          const normalized = this.normalizeError(err, timeoutMs);
          lastError = normalized;

          if (!normalized.retryable || attempt >= this.maxRetries) {
            if (normalized.code === 'RATE_LIMITED') {
              const cooldownMs = Math.max(this.rateLimitCooldownMs, normalized.retryAfterMs ?? 0);
              this.cooldownUntilMs = Date.now() + cooldownMs;
            }
            throw normalized;
          }

          const jitter = Math.floor(Math.random() * 120);
          const backoffMs =
            normalized.retryAfterMs ??
            Math.min(5000, this.baseRetryDelayMs * Math.pow(2, attempt) + jitter);
          await new Promise((resolve) => setTimeout(resolve, backoffMs));
        }
      }

      throw (
        lastError ??
        new LlmProviderError('PROVIDER_ERROR', 'LLM request failed after bounded retries', {
          retryable: false,
        })
      );
    } finally {
      this.releaseSlot();
    }
  }

  private normalizeError(err: unknown, timeoutMs: number): LlmProviderError {
    if (err instanceof LlmProviderError) {
      return err;
    }
    if (
      err instanceof Error &&
      (err.name === 'AbortError' || err.message.toLowerCase().includes('aborted'))
    ) {
      return new LlmProviderError('TIMEOUT', `LLM request timed out after ${timeoutMs}ms`, {
        retryable: true,
      });
    }
    return new LlmProviderError(
      'PROVIDER_ERROR',
      err instanceof Error ? err.message : 'Unexpected LLM provider error',
      { retryable: true },
    );
  }
}

export function extractJsonObject(raw: string): unknown {
  const trimmed = raw.trim();
  const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fenced?.[1]?.trim() ?? trimmed;

  try {
    return JSON.parse(candidate);
  } catch {
    const firstBrace = candidate.indexOf('{');
    const lastBrace = candidate.lastIndexOf('}');
    if (firstBrace !== -1 && lastBrace > firstBrace) {
      return JSON.parse(candidate.slice(firstBrace, lastBrace + 1));
    }
    throw new LlmProviderError('INVALID_RESPONSE', 'Failed to parse JSON from LLM output', {
      retryable: false,
    });
  }
}
