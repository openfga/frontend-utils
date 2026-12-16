import {
  ParsedCondition,
  ParsedRelation,
  ParsedType,
  TypeBlock,
  conditionBlocks,
  parseConditionBlock,
  parseTypeBlock,
  stripComments,
  typeBlocks,
} from "./parse";
import type {
  DeclarationLookup,
  Span,
  SymbolDeclaration,
  SymbolLookupOptions,
  SymbolQuery,
  SymbolReference,
} from "./symbols.typings";

function contains(span: Span, offset: number, inclusiveEnd = false): boolean {
  return span.start <= offset && (inclusiveEnd ? offset <= span.end : offset < span.end);
}

// The last block also owns the end of the source, so a cursor placed after the final character still resolves.
function blockAt<T extends Span>(blocks: T[], offset: number, sourceLength: number): T | undefined {
  return blocks.find((block) => block.start <= offset && (offset < block.end || block.end === sourceLength));
}

/**
 * Returns the reference at `offset`: a type, relation or condition name used inside a type definition,
 * or the name in an `extend type` header, which refers to the base type.
 */
export function getReferenceAt(
  source: string,
  offset: number,
  options: SymbolLookupOptions = {},
): SymbolReference | undefined {
  const text = stripComments(source);
  const block = blockAt(typeBlocks(text), offset, text.length);
  if (!block) return;
  return parseTypeBlock(text, block).references.find(({ span }) => contains(span, offset, options.inclusiveEnd));
}

/** Returns the declaration whose name is at `offset`: a type, relation, condition, or condition parameter. */
export function getDeclarationAt(
  source: string,
  offset: number,
  options: SymbolLookupOptions = {},
): SymbolDeclaration | undefined {
  const text = stripComments(source);
  const isAtName = ({ nameSpan }: SymbolDeclaration) => contains(nameSpan, offset, options.inclusiveEnd);

  const block = blockAt(typeBlocks(text), offset, text.length);
  if (block) {
    const { type } = parseTypeBlock(text, block);
    return type && [type.declaration, ...type.relations.map(({ declaration }) => declaration)].find(isAtName);
  }

  const conditionBlock = blockAt(conditionBlocks(text), offset, text.length);
  const condition = conditionBlock && parseConditionBlock(text, conditionBlock);
  return condition && [condition.declaration, ...condition.parameters].find(isAtName);
}

type IndexedSource = { text: string; blocks: TypeBlock[] };

function findTypes(sources: IndexedSource[], names: ReadonlySet<string>): { sourceIndex: number; type: ParsedType }[] {
  return sources.flatMap(({ text, blocks }, sourceIndex) =>
    blocks
      .filter(({ typeName }) => names.has(typeName))
      .map((block) => parseTypeBlock(text, block).type)
      .filter((type): type is ParsedType => type !== undefined && names.has(type.declaration.name))
      .map((type) => ({ sourceIndex, type })),
  );
}

function findRelations(
  sources: IndexedSource[],
  typeNames: ReadonlySet<string>,
  relationName: string,
): { sourceIndex: number; relation: ParsedRelation }[] {
  return findTypes(sources, typeNames).flatMap(({ sourceIndex, type }) =>
    type.relations
      .filter(({ declaration }) => declaration.name === relationName)
      .map((relation) => ({ sourceIndex, relation })),
  );
}

function findConditions(
  sources: IndexedSource[],
  name: string | undefined,
): { sourceIndex: number; condition: ParsedCondition }[] {
  const isMatch = (conditionName: string) => name === undefined || conditionName === name;
  return sources.flatMap(({ text }, sourceIndex) =>
    conditionBlocks(text)
      .filter(({ conditionName }) => isMatch(conditionName))
      .map((block) => parseConditionBlock(text, block))
      .filter(
        (condition): condition is ParsedCondition => condition !== undefined && isMatch(condition.declaration.name),
      )
      .map((condition) => ({ sourceIndex, condition })),
  );
}

/**
 * Finds the declarations a query or reference resolves to, across one or more model sources
 * (e.g. the files of a modular model). Matches point back into `sources` by index.
 */
export function findDeclarations(sources: readonly string[], query: SymbolQuery): DeclarationLookup {
  const indexed = sources.map((source) => {
    const text = stripComments(source);
    return { text, blocks: typeBlocks(text) };
  });

  switch (query.kind) {
    case "type": {
      const all = findTypes(indexed, new Set([query.name])).map(({ sourceIndex, type }) => ({
        sourceIndex,
        declaration: type.declaration,
      }));
      const base = all.filter(({ declaration }) => !declaration.extension);
      // Fall back to `extend type` declarations while the base type is not among the sources.
      return { matches: base.length || query.excludeExtensions ? base : all, complete: base.length > 0 };
    }
    case "relation": {
      let typeNames = new Set([query.type]);
      let tuplesetFound = true;
      if (query.tupleset) {
        const tuplesets = findRelations(indexed, typeNames, query.tupleset);
        tuplesetFound = tuplesets.length > 0;
        typeNames = new Set(tuplesets.flatMap(({ relation }) => relation.directTypes));
      }
      const matches = findRelations(indexed, typeNames, query.name).map(({ sourceIndex, relation }) => ({
        sourceIndex,
        declaration: relation.declaration,
      }));
      const complete =
        tuplesetFound && [...typeNames].every((name) => matches.some(({ declaration }) => declaration.owner === name));
      return { matches, complete };
    }
    case "condition": {
      const matches = findConditions(indexed, query.name).map(({ sourceIndex, condition }) => ({
        sourceIndex,
        declaration: condition.declaration,
      }));
      return { matches, complete: matches.length > 0 };
    }
    case "conditionParam": {
      const matches = findConditions(indexed, query.condition).flatMap(({ sourceIndex, condition }) =>
        condition.parameters
          .filter(({ name }) => name === query.name)
          .map((declaration) => ({ sourceIndex, declaration })),
      );
      // Without a condition, any other source may declare a parameter with the same name.
      return { matches, complete: query.condition !== undefined && matches.length > 0 };
    }
  }
}
