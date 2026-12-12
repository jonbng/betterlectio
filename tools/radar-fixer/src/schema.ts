// Structured output contract for the model (output_config.format json_schema)
// plus a strict runtime validator: the schema constrains generation, the
// validator is what we actually trust.

export const OUTCOMES = ['patch', 'field_removed', 'needs_human', 'no_change_needed'] as const;
export type Outcome = (typeof OUTCOMES)[number];
export const CONFIDENCES = ['low', 'medium', 'high'] as const;
export type Confidence = (typeof CONFIDENCES)[number];

export interface FilePatch {
  path: string;
  diff: string;
}

export interface FixOutput {
  outcome: Outcome;
  summary: string;
  rationale: string;
  confidence: Confidence;
  files: FilePatch[];
  removed_fields: string[];
  risks: string[];
}

/**
 * JSON schema for one (page, platform). `path` is an enum of the files the
 * fixer may touch, so the model cannot even name another file.
 */
export function buildOutputSchema(editable: string[]): Record<string, unknown> {
  return {
    type: 'object',
    additionalProperties: false,
    required: ['outcome', 'summary', 'rationale', 'confidence', 'files', 'removed_fields', 'risks'],
    properties: {
      outcome: {
        type: 'string',
        enum: [...OUTCOMES],
        description:
          'patch = parser change proposed; field_removed = a field the model needs no longer exists on the page (never remap it); needs_human = a code change beyond the parser files or an unclear change; no_change_needed = the parser already copes.',
      },
      summary: { type: 'string', description: 'One line, at most 100 characters, imperative mood.' },
      rationale: {
        type: 'string',
        description: 'What changed in the Lectio markup, why the parser broke, and why this patch fixes it. Plain prose, at most ~250 words.',
      },
      confidence: { type: 'string', enum: [...CONFIDENCES] },
      files: {
        type: 'array',
        description: 'One unified diff per changed file. Empty unless outcome is patch.',
        items: {
          type: 'object',
          additionalProperties: false,
          required: ['path', 'diff'],
          properties: {
            path: { type: 'string', enum: editable },
            diff: {
              type: 'string',
              description: 'Unified diff with "--- a/<path>" and "+++ b/<path>" headers and @@ hunks whose context lines are copied exactly from the provided source.',
            },
          },
        },
      },
      removed_fields: {
        type: 'array',
        items: { type: 'string' },
        description: 'Model fields that no longer exist on the page (outcome field_removed). Empty otherwise.',
      },
      risks: { type: 'array', items: { type: 'string' }, description: 'What a reviewer should double-check.' },
    },
  };
}

const LIMITS = { summary: 160, rationale: 6000, risk: 400, risks: 12, diff: 80_000, removed: 40 };

export class OutputError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'OutputError';
  }
}

function str(v: unknown, name: string, max: number): string {
  if (typeof v !== 'string') throw new OutputError(`${name} must be a string`);
  const s = v.trim();
  return s.length > max ? s.slice(0, max - 1) + '…' : s;
}

/** Parse and validate the model's JSON text. Throws OutputError. */
export function parseFixOutput(text: string, editable: string[]): FixOutput {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new OutputError('response is not valid JSON');
  }
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) throw new OutputError('response is not an object');
  const o = raw as Record<string, unknown>;
  if (!OUTCOMES.includes(o.outcome as Outcome)) throw new OutputError('invalid outcome');
  if (!CONFIDENCES.includes(o.confidence as Confidence)) throw new OutputError('invalid confidence');
  if (!Array.isArray(o.files)) throw new OutputError('files must be an array');
  const files: FilePatch[] = o.files.map((f, i) => {
    if (typeof f !== 'object' || f === null) throw new OutputError(`files[${i}] must be an object`);
    const { path, diff } = f as Record<string, unknown>;
    if (typeof path !== 'string' || !editable.includes(path)) throw new OutputError(`files[${i}].path is not an editable file`);
    if (typeof diff !== 'string' || !diff.trim()) throw new OutputError(`files[${i}].diff is empty`);
    if (diff.length > LIMITS.diff) throw new OutputError(`files[${i}].diff is too large`);
    return { path, diff };
  });
  const paths = new Set(files.map((f) => f.path));
  if (paths.size !== files.length) throw new OutputError('a file appears more than once');
  const outcome = o.outcome as Outcome;
  if (outcome === 'patch' && files.length === 0) throw new OutputError('outcome patch without files');
  const risks = Array.isArray(o.risks) ? o.risks.slice(0, LIMITS.risks).map((r, i) => str(r, `risks[${i}]`, LIMITS.risk)) : [];
  const removed = Array.isArray(o.removed_fields)
    ? o.removed_fields.slice(0, LIMITS.removed).map((r, i) => str(r, `removed_fields[${i}]`, 120))
    : [];
  return {
    outcome,
    summary: str(o.summary, 'summary', LIMITS.summary).replace(/\s+/g, ' '),
    rationale: str(o.rationale, 'rationale', LIMITS.rationale),
    confidence: o.confidence as Confidence,
    files: outcome === 'patch' ? files : [],
    removed_fields: removed,
    risks,
  };
}
