import { getAccessToken } from './openAiAuth';
import { apiFetch } from './apiFetch';

export interface ChatMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

export async function chatComplete(
  messages: ChatMessage[],
  opts: { model?: string; maxTokens?: number } = {},
): Promise<string> {
  if (!getAccessToken()) throw new Error('No OpenAI key set. Add one in Settings → OpenAI.');

  // The server adds the stored key; it never passes through the renderer
  const res = await apiFetch('/api/ai/completions', {
    method: 'POST',
    body: JSON.stringify({
      messages,
      model: opts.model ?? 'gpt-4o-mini',
      maxTokens: opts.maxTokens ?? 400,
    }),
  });

  if (!res.ok) {
    const err = await res.json().catch(() => ({})) as { error?: { message?: string } };
    throw new Error(err.error?.message ?? `OpenAI error ${res.status}`);
  }

  const data = await res.json() as { choices: Array<{ message: { content: string } }> };
  return data.choices[0]?.message.content?.trim() ?? '';
}
