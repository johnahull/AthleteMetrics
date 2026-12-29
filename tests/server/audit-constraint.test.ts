/**
 * Every audit action and resource type the API writes must be in the newest audit_logs CHECK list, or the insert
 * fails with 23514. A migration that redefines a list is picked up automatically.
 */
import { describe, it, expect } from 'vitest';
import fs from 'fs';
import path from 'path';
import ts from 'typescript';

const root = path.resolve(__dirname, '../..');

/**
 * Writes the database rejects today. Remove an entry when it is fixed.
 * - org_sprint_fv_*: PATCH of an organization's Sprint F-V switch saves the change, then answers 500 on the audit row.
 * - waiver_submission*: neither value is allowed, and the write passes a null user_id to a NOT NULL column.
 */
const KNOWN_UNCOVERED = {
  action: ['org_sprint_fv_disabled', 'org_sprint_fv_enabled', 'waiver_submission_received'],
  resourceType: ['waiver_submission'],
};

/** Writes that hand on an object built elsewhere; that caller is what gets checked */
const PASS_THROUGHS = [
  'packages/api/storage.ts: auditLog',
  'packages/api/storage.ts: log',
  'packages/api/services/waiver-service.ts: data',
];

/** The list of the last forward migration that adds the constraint */
function latestList(constraint: string): string[] {
  const dir = path.join(root, 'migrations');
  let list: string[] = [];
  for (const file of fs.readdirSync(dir).sort()) {
    if (!file.endsWith('.sql') || /_down(_preflight)?\.sql$/.test(file)) continue;
    const sql = fs.readFileSync(path.join(dir, file), 'utf-8').replace(/--.*$/gm, '');
    const start = sql.lastIndexOf(`ADD CONSTRAINT ${constraint}`);
    if (start < 0) continue;
    list = [...sql.slice(start, sql.indexOf('))', start)).matchAll(/'([a-z_]+)'/g)].map((m) => m[1]);
  }
  return list;
}

const sourceFiles = (dir: string): string[] =>
  fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const full = path.join(dir, e.name);
    if (e.isDirectory()) return ['__tests__', 'node_modules', 'dist'].includes(e.name) ? [] : sourceFiles(full);
    return e.name.endsWith('.ts') && !e.name.endsWith('.test.ts') ? [full] : [];
  });

/** Every value written as `action` / `resourceType` to audit_logs, and the writes whose value cannot be read */
function scan() {
  const parse = (file: string) => ts.createSourceFile(file, fs.readFileSync(file, 'utf-8'), ts.ScriptTarget.Latest, true);
  const files = [...sourceFiles(path.join(root, 'packages/api')), path.join(root, 'packages/shared/legal-acceptance.ts')].map(parse);

  const constants = new Map<string, string>();
  const collectConstants = (n: ts.Node) => {
    if (ts.isVariableDeclaration(n) && n.initializer) {
      const value = ts.isAsExpression(n.initializer) ? n.initializer.expression : n.initializer;
      if (ts.isStringLiteral(value)) constants.set(n.name.getText(), value.text);
    }
    ts.forEachChild(n, collectConstants);
  };
  files.forEach(collectConstants);

  /** The strings a type annotation such as "a" | "b" allows */
  const typeValues = (type: ts.TypeNode | undefined): string[] | null => {
    if (!type) return null;
    const members = ts.isUnionTypeNode(type) ? [...type.types] : [type];
    const values = members.map((t) => (ts.isLiteralTypeNode(t) && ts.isStringLiteral(t.literal) ? t.literal.text : null));
    return values.every((v) => v !== null) ? (values as string[]) : null;
  };
  const valuesOf = (e: ts.Expression): string[] | null => {
    if (ts.isStringLiteralLike(e)) return [e.text];
    if (ts.isAsExpression(e) || ts.isParenthesizedExpression(e)) return valuesOf(e.expression);
    if (ts.isConditionalExpression(e)) {
      const a = valuesOf(e.whenTrue);
      const b = valuesOf(e.whenFalse);
      return a && b ? [...a, ...b] : null;
    }
    if (!ts.isIdentifier(e)) return null;
    for (let n: ts.Node = e; n.parent; n = n.parent) {
      const param = ts.isFunctionLike(n) && n.parameters.find((p) => p.name.getText() === e.text);
      if (param) return typeValues(param.type);
    }
    const constant = constants.get(e.text);
    return constant === undefined ? null : [constant];
  };

  const used = { action: new Set<string>(), resourceType: new Set<string>() };
  const unreadable: string[] = [];
  const visit = (n: ts.Node) => {
    if (ts.isCallExpression(n) && /(createAuditLog|assignUnaffiliatedUser|insert\(auditLogs\)\s*\.values)$/.test(n.expression.getText())) {
      for (const arg of n.arguments) {
        const object = ts.isAsExpression(arg) ? arg.expression : arg;
        if (!ts.isObjectLiteralExpression(object)) {
          // assignUnaffiliatedUser also takes positional ids; only its object argument carries audit values
          const site = `${path.relative(root, n.getSourceFile().fileName)}: ${object.getText()}`;
          if (!n.expression.getText().endsWith('assignUnaffiliatedUser') && !PASS_THROUGHS.includes(site)) unreadable.push(site);
          continue;
        }
        for (const p of object.properties) {
          const key = p.name?.getText();
          if (key !== 'action' && key !== 'resourceType') continue;
          const values = ts.isPropertyAssignment(p) ? valuesOf(p.initializer)
            : ts.isShorthandPropertyAssignment(p) ? valuesOf(p.name) : null;
          if (values) values.forEach((v) => used[key].add(v));
          else unreadable.push(`${path.relative(root, n.getSourceFile().fileName)}: ${p.getText()}`);
        }
      }
    }
    ts.forEachChild(n, visit);
  };
  files.forEach(visit);
  return { used, unreadable };
}

describe('audit_logs CHECK constraints', () => {
  const { used, unreadable } = scan();

  it('can read every audit write (use a literal, a ternary, a constant or a literal-union parameter)', () => {
    expect(unreadable).toEqual([]);
  });

  it.each([
    ['action', 'audit_logs_action_valid', 50],
    ['resourceType', 'audit_logs_resource_type_valid', 10],
  ] as const)('allows every %s the code writes', (key, constraint, atLeast) => {
    const allowed = new Set(latestList(constraint));
    expect(used[key].size).toBeGreaterThan(atLeast); // the scan is really finding the calls
    expect([...used[key]].filter((v) => !allowed.has(v)).sort()).toEqual(KNOWN_UNCOVERED[key]);
  });
});
