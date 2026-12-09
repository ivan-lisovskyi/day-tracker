/**
 * The one call to the Claude API. The response is constrained to the Plan schema
 * (structured outputs), so a complete reply parses; the app still validates every proposal.
 */
import Anthropic from '@anthropic-ai/sdk';
import { zodOutputFormat } from '@anthropic-ai/sdk/helpers/zod';
import { z } from 'zod';
import { PlanError } from './errors.js';
import { buildUserMessage, SYSTEM_PROMPT, TARGETS } from './prompt.js';

export const MODEL = 'claude-haiku-5-5';

// Thinking is on by default on this model and counts towards max_tokens: leave room for it.
const MAX_TOKENS = 8000;

const Proposal = z.object({
  target: z.enum(TARGETS),
  blockId: z.string().nullable(),
  value: z.string().nullable(),
  start: z.string().nullable(),
  end: z.string().nullable(),
  reason: z.string(),
});

const Plan = z.object({
  review: z.string(),
  proposals: z.array(Proposal),
});

export async function askClaude({ stats, plan }, env) {
  const client = new Anthropic({ apiKey: env.ANTHROPIC_API_KEY });

  // create(), not parse(): parse() throws on a cut-off or refused reply before stop_reason can be
  // read, and its error quotes the reply. The reply is parsed below, after stop_reason is checked.
  let response;
  try {
    response = await client.messages.create({
      model: MODEL,
      max_tokens: MAX_TOKENS,
      system: SYSTEM_PROMPT,
      messages: [{ role: 'user', content: buildUserMessage(stats, plan) }],
      output_config: { effort: 'medium', format: zodOutputFormat(Plan) },
    });
  } catch (error) {
    throw toPlanError(error);
  }

  if (response.stop_reason === 'refusal') {
    throw new PlanError(502, 'refused', 'Модель отказалась разбирать эту неделю. Попробуй ещё раз позже.');
  }
  if (response.stop_reason === 'max_tokens') {
    throw new PlanError(502, 'incomplete', 'Ответ модели оборвался. Попробуй ещё раз.');
  }
  const output = readPlan(response);

  return {
    review: output.review,
    proposals: output.proposals,
    model: response.model,
    usage: { inputTokens: response.usage.input_tokens, outputTokens: response.usage.output_tokens },
  };
}

/** The plan from the reply text. Errors never include the text: it may quote the user's notes. */
function readPlan(response) {
  const text = response.content.find((block) => block.type === 'text')?.text;
  let parsed = null;
  try {
    parsed = Plan.safeParse(JSON.parse(text ?? ''));
  } catch {
    /* not JSON */
  }
  if (!parsed?.success) {
    throw new PlanError(502, 'bad_output', 'Ответ модели не удалось прочитать. Попробуй ещё раз.');
  }
  return parsed.data;
}

/** Most specific first: what the user can act on differs between these cases. */
function toPlanError(error) {
  if (error instanceof Anthropic.AuthenticationError || error instanceof Anthropic.PermissionDeniedError) {
    return new PlanError(500, 'server_key', 'На сервере неверный ключ Claude API. Проверь секрет ANTHROPIC_API_KEY.');
  }
  if (error instanceof Anthropic.RateLimitError) {
    return new PlanError(503, 'busy', 'Claude API сейчас ограничивает запросы. Попробуй через минуту.');
  }
  if (error instanceof Anthropic.BadRequestError) {
    // Includes "credit balance is too low": the message from the API says which it is.
    return new PlanError(502, 'rejected', `Claude API не принял запрос: ${error.message}`);
  }
  if (error instanceof Anthropic.APIConnectionError) {
    return new PlanError(502, 'unreachable', 'Сервер не смог связаться с Claude API. Попробуй ещё раз.');
  }
  if (error instanceof Anthropic.APIError) {
    const status = error.status ? ` ${error.status}` : '';
    return new PlanError(502, 'upstream', `Claude API ответил ошибкой${status}. Попробуй позже.`);
  }
  if (error instanceof Anthropic.AnthropicError) {
    return new PlanError(502, 'upstream', 'Не получилось получить ответ Claude API. Попробуй позже.');
  }
  return error;
}
