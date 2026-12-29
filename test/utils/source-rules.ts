// Reads a source file's named imports, the names of what it calls and with what, and what it assigns to with TypeScript's parser, for the guards on who may import, call or set what.
import { readFileSync } from 'node:fs'
import ts from 'typescript'

function parse(file: string) {
  return ts.createSourceFile(file, readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true)
}

function nameOf(node: ts.Expression, source: ts.SourceFile): string {
  if (ts.isIdentifier(node)) {
    return node.text
  }
  if (ts.isPropertyAccessExpression(node)) {
    return `${nameOf(node.expression, source)}.${node.name.text}`
  }
  if (ts.isParenthesizedExpression(node) || ts.isNonNullExpression(node) || ts.isAsExpression(node)) {
    return nameOf(node.expression, source)
  }
  return node.getText(source)
}

export function importsOf(file: string) {
  return parse(file).statements.filter(ts.isImportDeclaration).flatMap(({ importClause, moduleSpecifier }) => {
    const bindings = importClause?.namedBindings
    const from = (moduleSpecifier as ts.StringLiteral).text
    return bindings && ts.isNamedImports(bindings) ? bindings.elements.map(element => ({ name: (element.propertyName ?? element.name).text, from })) : []
  })
}

export function callsOf(file: string) {
  const source = parse(file)
  const calls: string[] = []
  const visit = (node: ts.Node) => {
    if (ts.isCallExpression(node)) {
      calls.push(nameOf(node.expression, source))
    }
    else if (ts.isNewExpression(node)) {
      calls.push(`new ${nameOf(node.expression, source)}`)
    }
    ts.forEachChild(node, visit)
  }
  visit(source)
  return calls
}

export function callArgumentsOf(file: string) {
  const source = parse(file)
  const calls: { callee: string, args: string[] }[] = []
  const visit = (node: ts.Node) => {
    ts.isCallExpression(node) && calls.push({ callee: nameOf(node.expression, source), args: node.arguments.map(argument => nameOf(argument, source)) })
    ts.forEachChild(node, visit)
  }
  visit(source)
  return calls
}

export function assignmentsOf(file: string) {
  const source = parse(file)
  const targets: string[] = []
  const visit = (node: ts.Node) => {
    if (ts.isBinaryExpression(node) && node.operatorToken.kind >= ts.SyntaxKind.FirstAssignment && node.operatorToken.kind <= ts.SyntaxKind.LastAssignment) {
      targets.push(nameOf(node.left, source))
    }
    ts.forEachChild(node, visit)
  }
  visit(source)
  return targets
}
