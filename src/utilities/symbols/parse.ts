import * as antlr from "antlr4";
import OpenFGALexer from "@openfga/syntax-transformer/dist/gen/OpenFGALexer";
import OpenFGAParser from "@openfga/syntax-transformer/dist/gen/OpenFGAParser";
import OpenFGAParserListener from "@openfga/syntax-transformer/dist/gen/OpenFGAParserListener";
import type { Span, SymbolDeclaration, SymbolReference } from "./symbols.typings";

export interface ParsedRelation {
  declaration: SymbolDeclaration;
  /** Types assignable without a relation or wildcard, e.g. `user` in `[user, team#member, group:*]`. */
  directTypes: string[];
}

export interface ParsedType {
  declaration: SymbolDeclaration;
  relations: ParsedRelation[];
}

export interface ParsedCondition {
  declaration: SymbolDeclaration;
  parameters: SymbolDeclaration[];
}

export type TypeBlock = Span & { typeName: string; extension: boolean; module?: string };
export type ConditionBlock = Span & { conditionName: string; module?: string };

type NamedSpan = Span & { name: string };

// `//` comments and CEL string literals are matched so they are skipped over; `#` comments are captured in group 1.
const commentOrStringPattern = new RegExp(
  [
    String.raw`\/\/[^\r\n]*`,
    // Raw (and raw bytes) strings: triple-quoted, then single-line.
    String.raw`\b[bB]?[rR]"""[\s\S]*?"""`,
    String.raw`\b[bB]?[rR]'''[\s\S]*?'''`,
    String.raw`\b[bB]?[rR]"[^"\r\n]*"`,
    String.raw`\b[bB]?[rR]'[^'\r\n]*'`,
    // Strings with escapes: triple-quoted, then single-line.
    String.raw`"""(?:\\[\s\S]|[^\\])*?"""`,
    String.raw`'''(?:\\[\s\S]|[^\\])*?'''`,
    String.raw`"(?:\\[^\r\n]|[^"\\\r\n])*"`,
    String.raw`'(?:\\[^\r\n]|[^'\\\r\n])*'`,
    String.raw`((?:^|[ \t])#[^\r\n]*)`,
  ].join("|"),
  "gm",
);

/** Blanks out `#` comments, keeping offsets and leaving CEL strings and `//` comments intact. */
export function stripComments(source: string): string {
  return source.replace(commentOrStringPattern, (match, comment: string | undefined) =>
    comment ? " ".repeat(comment.length) : match,
  );
}

/** Blanks out strings and comments, keeping offsets and line breaks. */
function maskStringsAndComments(source: string): string {
  return source.replace(commentOrStringPattern, (match) => match.replace(/[^\r\n]/g, " "));
}

const identifierPattern = "[A-Za-z_][A-Za-z0-9_-]*(?:[./][A-Za-z0-9_-]+)*";
const typeHeaderPattern = new RegExp(`^\\s*(extend\\s+)?type\\s+(${identifierPattern})(?:\\s*//.*)?$`);
const moduleHeaderPattern = new RegExp(`^\\s*module\\s+(${identifierPattern})(?:\\s*//.*)?$`);
const conditionHeaderPattern = /^\s*condition(?:\s|$)/;
const conditionDeclarationPattern = new RegExp(`^\\s*condition\\s+(${identifierPattern})(?:\\s*\\(|\\s*$)`);

function splitLines(source: string): string[] {
  return source.match(/[^\r\n]*(?:\r\n|\r|\n|$)/g) ?? [];
}

/**
 * Splits the type definitions into one slice per type, so that an unfinished `define` in one type
 * does not make the parser consume the `type` keyword of the next one.
 */
export function typeBlocks(source: string): TypeBlock[] {
  const blocks: TypeBlock[] = [];
  let current: Omit<TypeBlock, "end"> | undefined;
  let module: string | undefined;
  let offset = 0;

  for (const line of splitLines(source)) {
    if (!line) break;
    const trimmed = line.trimEnd();
    if (conditionHeaderPattern.test(trimmed)) break;

    const typeMatch = typeHeaderPattern.exec(trimmed);
    const moduleMatch = typeMatch ? null : moduleHeaderPattern.exec(trimmed);
    if (typeMatch || moduleMatch) {
      if (current) blocks.push({ ...current, end: offset });
      current = undefined;
    }
    if (typeMatch) {
      current = { start: offset, typeName: typeMatch[2], extension: Boolean(typeMatch[1]), module };
    } else if (moduleMatch) {
      module = moduleMatch[1];
    }
    offset += line.length;
  }
  if (current) blocks.push({ ...current, end: offset });
  return blocks;
}

/** Splits the conditions into one slice per condition. Headers are matched with strings masked out of CEL bodies. */
export function conditionBlocks(source: string): ConditionBlock[] {
  const blocks: ConditionBlock[] = [];
  let current: Omit<ConditionBlock, "end"> | undefined;
  let module: string | undefined;
  let offset = 0;

  for (const line of splitLines(maskStringsAndComments(source))) {
    if (!line) break;
    const trimmed = line.trimEnd();

    const conditionMatch = conditionDeclarationPattern.exec(trimmed);
    const moduleMatch = conditionMatch ? null : moduleHeaderPattern.exec(trimmed);
    if (conditionMatch || moduleMatch || typeHeaderPattern.test(trimmed)) {
      if (current) blocks.push({ ...current, end: offset });
      current = undefined;
    }
    if (conditionMatch) {
      current = { start: offset, conditionName: conditionMatch[1], module };
    } else if (moduleMatch) {
      module = moduleMatch[1];
    }
    offset += line.length;
  }
  if (current) blocks.push({ ...current, end: offset });
  return blocks;
}

// Rules for `type` and `condition` start with a newline, so one is prepended to parse a slice on its own.
// Offsets reported by the parser are shifted back by `offsetDelta` to point into the full source.
function createParser(source: string, block: Span): { parser: OpenFGAParser; offsetDelta: number } {
  const lexer = new OpenFGALexer(
    new antlr.InputStream(`\n${source.slice(block.start, block.end)}`) as antlr.CharStream,
  );
  lexer.removeErrorListeners();
  const parser = new OpenFGAParser(new antlr.CommonTokenStream(lexer));
  parser.removeErrorListeners();
  return { parser, offsetDelta: block.start - 1 };
}

function identifierSpan(
  context: antlr.ParserRuleContext | undefined | null,
  offsetDelta: number,
): NamedSpan | undefined {
  const start = context?.start?.start;
  const stop = context?.stop?.stop;
  if (!context || start === undefined || stop === undefined || start < 1 || stop < start) return;
  return { name: context.getText(), start: start + offsetDelta, end: stop + 1 + offsetDelta };
}

function declarationSpan(
  source: string,
  startToken: antlr.Token | undefined,
  stopToken: antlr.Token | undefined,
  nameSpan: Span,
  offsetDelta: number,
): Span {
  const tokenStart = startToken && startToken.start >= 1 ? startToken.start + offsetDelta : nameSpan.start;
  const tokenEnd = stopToken && stopToken.stop >= 1 ? stopToken.stop + 1 + offsetDelta : nameSpan.end;
  const start = Math.min(tokenStart, nameSpan.start);
  let end = Math.max(tokenEnd, nameSpan.end);
  while (end > nameSpan.end && /\s/.test(source[end - 1])) end--;
  return { start, end };
}

/** Parses one type block into its declarations and the references it makes to other symbols. */
export function parseTypeBlock(source: string, block: TypeBlock): { type?: ParsedType; references: SymbolReference[] } {
  const { parser, offsetDelta } = createParser(source, block);
  const { module } = block;
  const references: SymbolReference[] = [];
  let type: ParsedType | undefined;
  let relation: ParsedRelation | undefined;
  const listener = new OpenFGAParserListener();

  listener.enterTypeDef = (context) => {
    const name = identifierSpan(context._typeName, offsetDelta);
    if (!name) return;
    const nameSpan = { start: name.start, end: name.end };
    const headerToken = (context.EXTEND() ?? context.TYPE())?.symbol;
    type = {
      declaration: {
        kind: "type",
        name: name.name,
        module,
        extension: block.extension,
        nameSpan,
        span: declarationSpan(source, headerToken, context.stop ?? undefined, nameSpan, offsetDelta),
      },
      relations: [],
    };
    if (block.extension) {
      references.push({
        kind: "type",
        name: name.name,
        excludeExtensions: true,
        span: nameSpan,
        enclosingType: name.name,
        module,
      });
    }
  };
  listener.enterRelationDeclaration = (context) => {
    relation = undefined;
    const name = identifierSpan(context.relationName(), offsetDelta);
    if (!name || !type) return;
    const nameSpan = { start: name.start, end: name.end };
    relation = {
      declaration: {
        kind: "relation",
        name: name.name,
        owner: type.declaration.name,
        module,
        nameSpan,
        span: declarationSpan(source, context.DEFINE()?.symbol, context.stop ?? undefined, nameSpan, offsetDelta),
      },
      directTypes: [],
    };
    type.relations.push(relation);
  };
  listener.exitRelationDeclaration = () => {
    relation = undefined;
  };
  listener.enterRelationDefTypeRestriction = (context) => {
    const condition = identifierSpan(context.conditionName(), offsetDelta);
    if (!condition || !type) return;
    references.push({
      kind: "condition",
      name: condition.name,
      span: { start: condition.start, end: condition.end },
      enclosingType: type.declaration.name,
      module,
    });
  };
  listener.enterRelationDefTypeRestrictionBase = (context) => {
    const restrictedType = identifierSpan(context._relationDefTypeRestrictionType, offsetDelta);
    const restrictedRelation = identifierSpan(context._relationDefTypeRestrictionRelation, offsetDelta);
    if (!restrictedType || !type) return;
    const enclosingType = type.declaration.name;
    references.push({
      kind: "type",
      name: restrictedType.name,
      span: { start: restrictedType.start, end: restrictedType.end },
      enclosingType,
      module,
    });
    if (restrictedRelation) {
      references.push({
        kind: "relation",
        name: restrictedRelation.name,
        type: restrictedType.name,
        span: { start: restrictedRelation.start, end: restrictedRelation.end },
        enclosingType,
        module,
      });
    } else if (!context._relationDefTypeRestrictionWildcard && !context.COLON() && !context.HASH()) {
      relation?.directTypes.push(restrictedType.name);
    }
  };
  listener.enterRelationDefRewrite = (context) => {
    if (!type) return;
    const enclosingType = type.declaration.name;
    const computed = identifierSpan(context._rewriteComputedusersetName, offsetDelta);
    const tupleset = identifierSpan(context._rewriteTuplesetName, offsetDelta);
    // Skip `x from` while the tupleset is still being typed.
    if (computed && (!context.FROM() || tupleset)) {
      references.push({
        kind: "relation",
        name: computed.name,
        type: enclosingType,
        tupleset: tupleset?.name,
        span: { start: computed.start, end: computed.end },
        enclosingType,
        module,
      });
    }
    if (tupleset) {
      references.push({
        kind: "relation",
        name: tupleset.name,
        type: enclosingType,
        span: { start: tupleset.start, end: tupleset.end },
        enclosingType,
        module,
      });
    }
  };

  new antlr.ParseTreeWalker().walk(listener, parser.typeDef());
  return { type, references };
}

/** Parses one condition block into its declaration and parameters. */
export function parseConditionBlock(source: string, block: ConditionBlock): ParsedCondition | undefined {
  const { parser, offsetDelta } = createParser(source, block);
  const { module } = block;
  let condition: ParsedCondition | undefined;
  const listener = new OpenFGAParserListener();

  listener.enterCondition = (context) => {
    const name = identifierSpan(context.conditionName(), offsetDelta);
    if (!name) return;
    const nameSpan = { start: name.start, end: name.end };
    condition = {
      declaration: {
        kind: "condition",
        name: name.name,
        module,
        nameSpan,
        span: declarationSpan(source, context.CONDITION()?.symbol, context.stop ?? undefined, nameSpan, offsetDelta),
      },
      parameters: [],
    };
  };
  listener.enterConditionParameter = (context) => {
    const name = identifierSpan(context.parameterName(), offsetDelta);
    if (!name || !condition) return;
    const nameSpan = { start: name.start, end: name.end };
    condition.parameters.push({
      kind: "conditionParam",
      name: name.name,
      owner: condition.declaration.name,
      module,
      nameSpan,
      span: declarationSpan(source, undefined, context.stop ?? undefined, nameSpan, offsetDelta),
    });
  };

  new antlr.ParseTreeWalker().walk(listener, parser.condition());
  return condition;
}
