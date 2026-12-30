import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import * as schema from '@shared/schema';

/**
 * Pins which input fields every zod schema exported by @shared/schema accepts, so
 * moving a schema (e.g. off schema-original.ts onto ./tables, which has more
 * columns) cannot silently start accepting coachNotes, importSource, etc.
 * A diff here means the API's accepted input changed: update the snapshot only
 * when that is intended.
 *
 * One line per object: `path [mode] keys`. Other lines are the non-object leaves
 * a whole schema resolves to. Keys of record/any/custom values are open and not listed.
 */
function describeSchema(node: any, path: string, out: string[]): void {
  const def = node._zod.def;
  switch (def.type) {
    case 'object': {
      const mode = !def.catchall ? 'strip'
        : def.catchall._zod.def.type === 'never' ? 'strict'
        : def.catchall._zod.def.type === 'unknown' ? 'passthrough'
        : 'catchall';
      const keys = Object.keys(def.shape).sort();
      out.push(`${path} [${mode}] ${keys.join(',')}`);
      for (const key of keys) walkChild(def.shape[key], `${path}.${key}`, out);
      if (mode === 'catchall') describeSchema(def.catchall, `${path}.*`, out);
      return;
    }
    case 'optional': case 'nullable': case 'default': case 'prefault':
    case 'readonly': case 'catch': case 'nonoptional':
      return describeSchema(def.innerType, path, out);
    // input side; z.preprocess puts the transform first and the real schema second
    case 'pipe':
      return describeSchema(def.in._zod.def.type === 'transform' ? def.out : def.in, path, out);
    case 'record':
      out.push(`${path} <record>`);
      return walkChild(def.valueType, `${path}.*`, out);
    case 'lazy':
      return describeSchema(def.getter(), path, out);
    case 'array':
      return describeSchema(def.element, `${path}[]`, out);
    case 'union':
      return def.options.forEach((o: any, i: number) => describeSchema(o, `${path}|${i}`, out));
    case 'intersection':
      describeSchema(def.left, `${path}&0`, out);
      return describeSchema(def.right, `${path}&1`, out);
    default:
      out.push(`${path} <${def.type}>`);
  }
}

/** Below the top level, scalar leaves are noise: keep only objects and open values. */
function walkChild(node: any, path: string, out: string[]): void {
  const lines: string[] = [];
  describeSchema(node, path, lines);
  out.push(...lines.filter((l) => !/<(string|number|boolean|date|enum|literal|null|undefined|bigint)>$/.test(l)));
}

describe('@shared/schema accepted input keys', () => {
  const schemas = Object.entries(schema)
    .filter(([, value]) => value instanceof z.ZodType)
    .sort(([a], [b]) => a.localeCompare(b));

  it('matches the recorded keys and object modes of every exported zod schema', () => {
    const out: string[] = [];
    for (const [name, value] of schemas) describeSchema(value, name, out);
    expect(out.join('\n')).toMatchSnapshot();
  });
});
