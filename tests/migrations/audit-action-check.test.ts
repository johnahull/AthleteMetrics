/**
 * The audit_logs CHECK must allow every action the API writes. CI builds its database with db:push, which has no such
 * CHECK, so without this test a missing action first fails in production: the row is lost, or the request answers 500.
 *
 * Reads the list of the newest migration that sets the constraint, and the actions from the calls in the source.
 */
import { describe, it, expect } from 'vitest';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import ts from 'typescript';
import { AUDIT_ACTION_LEGAL_ACCEPTED } from '@shared/legal-acceptance';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

/**
 * Written by the code but rejected by the CHECK. Do not add to this list: add a migration.
 * - org_sprint_fv_*: the Sprint F-V switch in the organization settings (routes/organization-routes.ts)
 * - waiver_submission_received: also needs resource_type 'waiver_submission' (see the 0173 test)
 */
const KNOWN_REJECTED = ['org_sprint_fv_disabled', 'org_sprint_fv_enabled', 'waiver_submission_received'];

/** Functions that only pass on a row their caller made; the callers are read instead */
const PASSED_ON = ['services/waiver-service.ts: data', 'storage.ts: auditLog', 'storage.ts: log'];

const CONSTANTS: Record<string, string> = { AUDIT_ACTION_LEGAL_ACCEPTED };

function newestAllowedActions(): string[] {
  const dir = path.join(root, 'migrations');
  const marker = 'ADD CONSTRAINT audit_logs_action_valid';
  const newest = fs
    .readdirSync(dir)
    .filter((f) => /^\d{4}_.*\.sql$/.test(f) && !f.endsWith('_down.sql'))
    .sort()
    .map((f) => fs.readFileSync(path.join(dir, f), 'utf-8').replace(/--.*$/gm, ''))
    .filter((sql) => sql.includes(marker))
    .pop()!;
  const list = newest.slice(newest.lastIndexOf(marker));
  return [...list.slice(0, list.indexOf('))')).matchAll(/'([a-z_]+)'/g)].map((m) => m[1]);
}

const sourceFiles = (dir: string): string[] =>
  fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const full = path.join(dir, e.name);
    if (e.isDirectory()) return ['__tests__', 'node_modules', 'dist'].includes(e.name) ? [] : sourceFiles(full);
    return e.name.endsWith('.ts') && !e.name.endsWith('.test.ts') ? [full] : [];
  });

/** The row given to createAuditLog(row), assignUnaffiliatedUser(..., row) or insert(auditLogs).values(row) */
function auditRow(call: ts.CallExpression, file: ts.SourceFile): ts.Expression | undefined {
  if (!ts.isPropertyAccessExpression(call.expression)) return undefined;
  const { name, expression } = call.expression;
  if (name.text === 'createAuditLog' || name.text === 'assignUnaffiliatedUser') return call.arguments.at(-1);
  if (name.text === 'values' && /\.insert\((\w+\.)?auditLogs\)$/.test(expression.getText(file))) return call.arguments[0];
  return undefined;
}

/** Every value an `action` can have, or undefined when it cannot be read from the source */
function actionValues(node: ts.Expression): string[] | undefined {
  if (ts.isStringLiteralLike(node)) return [node.text];
  if (ts.isConditionalExpression(node)) {
    const [a, b] = [actionValues(node.whenTrue), actionValues(node.whenFalse)];
    return a && b && [...a, ...b];
  }
  if (!ts.isIdentifier(node)) return undefined;
  if (CONSTANTS[node.text]) return [CONSTANTS[node.text]];
  // A parameter with a type like "a" | "b"
  for (let scope: ts.Node = node; scope; scope = scope.parent) {
    const type = ts.isFunctionLike(scope)
      ? scope.parameters.find((p) => ts.isIdentifier(p.name) && p.name.text === node.text)?.type
      : undefined;
    if (!type) continue;
    const members = ts.isUnionTypeNode(type) ? [...type.types] : [type];
    const texts = members.map((t) => (ts.isLiteralTypeNode(t) && ts.isStringLiteral(t.literal) ? t.literal.text : undefined));
    return texts.includes(undefined) ? undefined : (texts as string[]);
  }
  return undefined;
}

function writtenActions() {
  const api = path.join(root, 'packages/api');
  const actions = new Set<string>();
  const unread = new Set<string>();
  for (const full of sourceFiles(api)) {
    const file = ts.createSourceFile(full, fs.readFileSync(full, 'utf-8'), ts.ScriptTarget.Latest, true);
    const visit = (node: ts.Node) => {
      let row = ts.isCallExpression(node) ? auditRow(node, file) : undefined;
      if (row && ts.isAsExpression(row)) row = row.expression;
      if (row) {
        const property = ts.isObjectLiteralExpression(row)
          ? row.properties.find((p) => p.name?.getText(file) === 'action')
          : undefined;
        const value =
          property && ts.isPropertyAssignment(property) ? property.initializer
          : property && ts.isShorthandPropertyAssignment(property) ? property.name
          : undefined;
        const values = value && actionValues(value);
        if (values) values.forEach((v) => actions.add(v));
        else unread.add(`${path.relative(api, full)}: ${(value ?? row).getText(file)}`);
      }
      ts.forEachChild(node, visit);
    };
    visit(file);
  }
  return { actions: [...actions], unread: [...unread].sort() };
}

describe('audit_logs action CHECK', () => {
  const { actions, unread } = writtenActions();

  it('every action the API writes can be read from the source', () => {
    expect(unread).toEqual(PASSED_ON);
    expect(actions.length).toBeGreaterThan(80);
  });

  it('the newest list in migrations/ allows every action the API writes', () => {
    const allowed = new Set(newestAllowedActions());
    expect(allowed.size).toBeGreaterThan(100);
    expect(actions.filter((a) => !allowed.has(a)).sort()).toEqual(KNOWN_REJECTED);
  });
});
