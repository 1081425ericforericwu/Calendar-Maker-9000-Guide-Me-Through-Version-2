// The small server between Calendar Maker 9000 and Claude. The website asks here, and this asks Claude.
// Secrets live only in Netlify's environment variables, never in this file or in the website:
//   FAMILY_CODE        only if you want to pick the family code yourself: the words people type once in the website, so strangers can't use up the credits.
//                      Without it, the code whose scrambled form is in SCRAMBLED below works. The words can't be read back from it.
//   ANTHROPIC_API_KEY  only if you want to use your own Claude account. Otherwise Netlify's AI Gateway fills it in.
//   CLAUDE_MODEL       only if you want another Claude model.
import Anthropic from '@anthropic-ai/sdk';
import { createHash, scryptSync, timingSafeEqual } from 'node:crypto';

const MAX = 120_000;                                       // letters in one question
const reply = (status, body) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' } });
const clean = s => String(s ?? '').toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');       // big letters, spaces and dots don't matter
const hash = s => createHash('sha256').update(s).digest();
const SCRAMBLED = { salt: '889120c72ea13b36390e1f40550f1394', key: 'b2341974d2fdab3ca79caac915bc09096101658d6ba555e36eb7ed2fcea90c9a' };
const rightCode = typed => {
  const own = clean(process.env.FAMILY_CODE), said = clean(typed).slice(0, 200);
  if (own) return timingSafeEqual(hash(said), hash(own));
  return timingSafeEqual(scryptSync(said, Buffer.from(SCRAMBLED.salt, 'hex'), 32, { N: 32768, r: 8, p: 1, maxmem: 128 * 1024 * 1024 }), Buffer.from(SCRAMBLED.key, 'hex'));
};

function readJson(text) {
  const from = text.indexOf('{'), to = text.lastIndexOf('}');
  if (from < 0 || to < from) return null;
  try { return JSON.parse(text.slice(from, to + 1)); } catch { return null; }
}

export default async req => {
  if (req.method === 'GET') return reply(200, { claude: true, key: !!process.env.ANTHROPIC_API_KEY });       // the website asks this first: is there a server here? (key: did Netlify give us one, only yes or no)
  if (req.method !== 'POST') return reply(405, { error: 'bad_request' });

  let body;
  try { body = await req.json(); } catch { return reply(400, { error: 'bad_request' }); }
  if (!rightCode(body?.code)) return reply(401, { error: 'wrong_code' });
  if (body.check === true) return reply(200, { ok: true });                    // the code page: is this code right?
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
