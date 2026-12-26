/** The zone plan for Codex: the site's own schema, prompt and checker. build-kit.mjs bundles this into app/zone.mjs. */
import {buildMagicBasis, magicInputSchema, verifyMagicAnswer} from '../../src/lib/magic-plan.ts';
import {magicMessages} from '../magic-plan.ts';

const text = {type: 'string'}, choice = {type: ['string', 'null']};
export const zoneSchema = {type: 'object', additionalProperties: false, required: ['main', 'alt', 'stance', 'headline', 'story', 'why', 'caution'],
  properties: {main: choice, alt: choice, stance: {type: 'string', enum: ['ready', 'wait', 'avoid']}, headline: text, story: text,
    why: {type: 'array', items: text}, caution: text}};

/** Chart data only. The one free text field is replaced, so the page cannot put words into the prompt. */
export function readZone(raw: unknown) {
  const parsed = magicInputSchema.safeParse(raw);
  if (!parsed.success) return null;
  const input = {...parsed.data, label: parsed.data.symbol};
  const basis = buildMagicBasis(input);
  if (!basis?.setups.length) return null;
  const [system, user] = magicMessages(input, basis);
  return {instructions: system.content, message: user.content, first: basis.setups[0].id,
    verify(answer: string, model: string) {
      try { return verifyMagicAnswer(JSON.parse(answer.slice(answer.indexOf('{'), answer.lastIndexOf('}') + 1)), basis, model); }
      catch { return null; }
    }};
}
