// The small server between Calendar Maker 9000 and Claude. The website asks here, and this asks Claude.
// Secrets live only in Netlify's environment variables, never in this file or in the website:
//   FAMILY_CODE        the words people type once in the website, so strangers can't use up the credits. Without it nothing works.
//   ANTHROPIC_API_KEY  only if you want to use your own Claude account. Otherwise Netlify's AI Gateway fills it in.
//   CLAUDE_MODEL       only if you want another Claude model.
import Anthropic from '@anthropic-ai/sdk';
import { createHash, timingSafeEqual } from 'node:crypto';

const MAX = 120_000;                                       // letters in one question
const reply = (status, body) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' } });
const clean = s => String(s ?? '').trim().toLowerCase().replace(/\s+/g, ' ');
const hash = s => createHash('sha256').update(s).digest();
const same = (a, b) => timingSafeEqual(hash(clean(a)), hash(clean(b)));

function readJson(text) {
  const from = text.indexOf('{'), to = text.lastIndexOf('}');
  if (from < 0 || to < from) return null;
  try { return JSON.parse(text.slice(from, to + 1)); } catch { return null; }
}

export default async req => {
  const code = process.env.FAMILY_CODE;
  if (req.method === 'GET') return reply(200, { claude: !!clean(code) });       // the website asks this first: is there a server here?
  if (req.method !== 'POST') return reply(405, { error: 'bad_request' });
  if (!clean(code)) return reply(503, { error: 'not_set_up' });

  let body;
  try { body = await req.json(); } catch { return reply(400, { error: 'bad_request' }); }
  if (!same(body?.code, code)) return reply(401, { error: 'wrong_code' });
  if (typeof body.prompt !== 'string' || !body.prompt) return reply(400, { error: 'bad_request' });
  if (body.prompt.length > MAX) return reply(413, { error: 'too_long' });

  try {
    const client = new Anthropic({ timeout: 50_000, maxRetries: 0 });          // Netlify stops a function after 60 seconds
    const answer = await client.messages.create({
      model: process.env.CLAUDE_MODEL || 'claude-haiku-5-5',
      max_tokens: 12_000,
      output_config: { effort: 'medium' },
      messages: [{ role: 'user', content: body.prompt }],
    });
    if (answer.stop_reason === 'refusal') return reply(200, { error: 'refused' });
    const json = answer.stop_reason === 'end_turn' ? readJson(answer.content.filter(b => b.type === 'text').map(b => b.text).join('')) : null;
    return json ? reply(200, { answer: json }) : reply(200, { error: 'invalid_json' });
  } catch (err) {
    console.error('Claude:', err?.status ?? '', err?.name, err?.message);       // shows in Netlify's function log, without the question
    if (err instanceof Anthropic.RateLimitError) return reply(429, { error: 'rate_limited' });
    if (err instanceof Anthropic.AuthenticationError || err instanceof Anthropic.PermissionDeniedError) return reply(502, { error: 'bad_key' });
    return reply(502, { error: 'no_answer' });
  }
};

export const config = { path: '/api/claude', rateLimit: { windowLimit: 20, windowSize: 60, aggregateBy: ['ip', 'domain'] } };
