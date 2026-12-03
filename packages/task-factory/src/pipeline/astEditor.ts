import { createHash } from 'node:crypto'
import ts from 'typescript'

export type AstAnchorKind =
  | 'switch_case'
  | 'function'
  | 'method'
  | 'interface'
  | 'type_alias'
  | 'variable'

export interface SourceAnchor {
  readonly anchorId: string
  readonly kind: AstAnchorKind
  readonly label: string
  readonly startOffset: number
  readonly endOffset: number
  readonly startLine: number
  readonly endLine: number
  readonly contentHash: string
  readonly preview: string
}

export type AstEditOperation = 'insert_before' | 'insert_after' | 'replace_span' | 'remove_span'

export interface AstAnchorEdit {
  readonly anchorId: string
  readonly operation: AstEditOperation
  readonly expectedContentHash?: string | undefined
  readonly code?: string | undefined
}

function sha256(text: string): string {
  return createHash('sha256').update(text.replace(/\r\n/g, '\n'), 'utf8').digest('hex')
}

function getLineNumber(sourceFile: ts.SourceFile, pos: number): number {
  return sourceFile.getLineAndCharacterOfPosition(pos).line + 1
}

/**
 * Deterministically discovers structural TypeScript/JavaScript source anchors
 * with exact byte spans, line ranges, and content hashes.
 */
export function discoverSourceAnchors(filePath: string, sourceText: string): SourceAnchor[] {
  const normalized = sourceText.replace(/\r\n/g, '\n')
  const scriptKind = filePath.endsWith('.tsx')
    ? ts.ScriptKind.TSX
    : filePath.endsWith('.jsx')
      ? ts.ScriptKind.JSX
      : filePath.endsWith('.js') || filePath.endsWith('.mjs') || filePath.endsWith('.cjs')
        ? ts.ScriptKind.JS
        : ts.ScriptKind.TS

  const sf = ts.createSourceFile(filePath, normalized, ts.ScriptTarget.Latest, true, scriptKind)
  const anchors: SourceAnchor[] = []
  const seenIds = new Map<string, number>()

  const pushAnchor = (kind: AstAnchorKind, label: string, node: ts.Node): void => {
    const startOffset = node.getStart(sf)
    const endOffset = node.getEnd()
    const spanText = normalized.slice(startOffset, endOffset)
    const baseId = `${kind}:${label}`
    const count = (seenIds.get(baseId) ?? 0) + 1
    seenIds.set(baseId, count)
    const anchorId = count === 1 ? baseId : `${baseId}#${count}`
    anchors.push({
      anchorId,
      kind,
      label,
      startOffset,
      endOffset,
      startLine: getLineNumber(sf, startOffset),
      endLine: getLineNumber(sf, endOffset),
      contentHash: sha256(spanText),
      preview: spanText.slice(0, 120).replace(/\s+/g, ' '),
    })
  }

  const visit = (node: ts.Node): void => {
    if (ts.isCaseClause(node)) {
      pushAnchor('switch_case', node.expression.getText(sf), node)
    } else if (ts.isFunctionDeclaration(node) && node.name) {
      pushAnchor('function', node.name.getText(sf), node)
    } else if (ts.isMethodDeclaration(node) && node.name) {
      pushAnchor('method', node.name.getText(sf), node)
    } else if (ts.isInterfaceDeclaration(node)) {
      pushAnchor('interface', node.name.getText(sf), node)
    } else if (ts.isTypeAliasDeclaration(node)) {
      pushAnchor('type_alias', node.name.getText(sf), node)
    } else if (ts.isVariableStatement(node)) {
      for (const decl of node.declarationList.declarations) {
        if (ts.isIdentifier(decl.name)) {
          pushAnchor('variable', decl.name.getText(sf), node)
          break
        }
      }
    }
    ts.forEachChild(node, visit)
  }

  visit(sf)
  return anchors
}

/**
 * Validates that TypeScript/JavaScript source parses without syntax diagnostics.
 */
export function validateTypeScriptSyntax(filePath: string, sourceText: string): readonly string[] {
  const sf = ts.createSourceFile(filePath, sourceText, ts.ScriptTarget.Latest, true)
  const diagnostics = (sf as unknown as { parseDiagnostics?: readonly ts.Diagnostic[] }).parseDiagnostics ?? []
  return diagnostics.map((d) => ts.flattenDiagnosticMessageText(d.messageText, '\n'))
}

/**
 * Applies deterministic AST-anchored edits with baseline hash verification,
 * overlap/ambiguity detection, and post-edit syntax validation.
 */
export function applyAstAnchorEdits(params: {
  readonly filePath: string
  readonly originalContent: string
  readonly edits: readonly AstAnchorEdit[]
}): string {
  const normalized = params.originalContent.replace(/\r\n/g, '\n')
  if (params.edits.length === 0) {
    throw new Error(`No AST edits provided for "${params.filePath}".`)
  }

  const anchors = discoverSourceAnchors(params.filePath, normalized)
  const byId = new Map(anchors.map((a) => [a.anchorId, a]))

  interface ResolvedPatch {
    readonly start: number
    readonly end: number
    readonly replacement: string
    readonly anchorId: string
  }

  const resolved: ResolvedPatch[] = []
  for (const edit of params.edits) {
    const anchor = byId.get(edit.anchorId)
    if (!anchor) {
      throw new Error(`AST anchor "${edit.anchorId}" not found in "${params.filePath}".`)
    }
    if (edit.expectedContentHash && edit.expectedContentHash !== anchor.contentHash) {
      throw new Error(
        `AST anchor "${edit.anchorId}" baseline hash mismatch in "${params.filePath}": expected ${edit.expectedContentHash}, got ${anchor.contentHash}.`,
      )
    }

    const code = (edit.code ?? '').replace(/\r\n/g, '\n')
    switch (edit.operation) {
      case 'insert_before':
        if (!code.trim()) throw new Error(`insert_before for "${edit.anchorId}" requires non-empty code.`)
        resolved.push({
          start: anchor.startOffset,
          end: anchor.startOffset,
          replacement: code.endsWith('\n') ? code : `${code}\n`,
          anchorId: edit.anchorId,
        })
        break
      case 'insert_after':
        if (!code.trim()) throw new Error(`insert_after for "${edit.anchorId}" requires non-empty code.`)
        resolved.push({
          start: anchor.endOffset,
          end: anchor.endOffset,
          replacement: code.startsWith('\n') ? code : `\n${code}`,
          anchorId: edit.anchorId,
        })
        break
      case 'replace_span': {
        if (!code.trim()) throw new Error(`replace_span for "${edit.anchorId}" requires non-empty code.`)
        const existing = normalized.slice(anchor.startOffset, anchor.endOffset)
        if (existing.trim() === code.trim()) {
          throw new Error(`No-op replace_span on AST anchor "${edit.anchorId}" in "${params.filePath}".`)
        }
        resolved.push({
          start: anchor.startOffset,
          end: anchor.endOffset,
          replacement: code,
          anchorId: edit.anchorId,
        })
        break
      }
      case 'remove_span':
        resolved.push({
          start: anchor.startOffset,
          end: anchor.endOffset,
          replacement: '',
          anchorId: edit.anchorId,
        })
        break
    }
  }

  // Sort descending by start offset and detect overlaps
  const sorted = [...resolved].sort((a, b) => b.start - a.start || b.end - a.end)
  for (let i = 0; i < sorted.length - 1; i++) {
    const curr = sorted[i]!
    const prev = sorted[i + 1]!
    if (curr.start < prev.end) {
      throw new Error(
        `Overlapping AST edits detected between "${prev.anchorId}" and "${curr.anchorId}" in "${params.filePath}".`,
      )
    }
  }

  let updated = normalized
  for (const p of sorted) {
    updated = updated.slice(0, p.start) + p.replacement + updated.slice(p.end)
  }

  const syntaxErrors = validateTypeScriptSyntax(params.filePath, updated)
  if (syntaxErrors.length > 0) {
    throw new Error(
      `AST edit produced TypeScript syntax error(s) in "${params.filePath}": ${syntaxErrors.join('; ')}`,
    )
  }

  return updated
}
