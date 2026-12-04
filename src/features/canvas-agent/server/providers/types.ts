import type { allCanvasAITools } from '../../tools/skillRegistry.js';

export type LlmUsageSnapshot = {
  prompt_tokens?: number;
  completion_tokens?: number;
  total_tokens?: number;
  input_tokens?: number;
  output_tokens?: number;
  cache_creation_input_tokens?: number;
  cache_read_input_tokens?: number;
  prompt_tokens_details?: {
    cached_tokens?: number;
    cache_creation_input_tokens?: number;
    [key: string]: unknown;
  };
  input_tokens_details?: {
    cached_tokens?: number;
    [key: string]: unknown;
  };
  [key: string]: unknown;
};

export type LlmFinishReason =
  | 'stop'
  | 'tool_calls'
  | 'length'
  | 'refusal'
  | 'incomplete'
  | 'error'
  | (string & {});

export type LlmStreamEvent =
  | { type: 'thinking_delta'; text: string }
  | { type: 'text_delta'; text: string }
  | {
      type: 'tool_call_delta';
      index: number;
      id?: string;
      name?: string;
      argumentsDelta?: string;
      argumentsFull?: string;
    }
  | { type: 'usage'; usage: LlmUsageSnapshot }
  | { type: 'done'; finishReason: LlmFinishReason; rawResponse?: Record<string, unknown> };

export type LlmStreamCallbacks = {
  onChunk?: () => void;
  onTextDelta?: (text: string) => void;
  onThinkingDelta?: (text: string) => void;
  onEvent?: (event: LlmStreamEvent) => void;
};

export type NormalizedLlmRequest = {
  model: string;
  messages: Array<Record<string, unknown>>;
  tools?: typeof allCanvasAITools;
  forceAsk?: boolean;
  includeThinking?: boolean;
  maxTokens?: number;
  stream?: boolean;
  stage?: string;
};

export interface LlmProviderAdapter {
  readonly id: string;
  supports(model: string, opts?: { hasTools?: boolean }): boolean;
  stream(req: NormalizedLlmRequest, signal: AbortSignal): AsyncIterable<LlmStreamEvent>;
}
