import { transformer } from "@openfga/syntax-transformer";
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

/**
 * Returns the reference at `offset`: a type, relation or condition name used inside a type definition,
 * or the name in an `extend type` header, which refers to the base type.
 */
export function getReferenceAt(
  source: string,
  offset: number,
  options: SymbolLookupOptions = {},
): SymbolReference | undefined {
  return transformer.parseSymbols(source).references.find(({ span }) => contains(span, offset, options.inclusiveEnd));
}

/** Returns the declaration whose name is at `offset`: a type, relation, condition, or condition parameter. */
export function getDeclarationAt(
  source: string,
  offset: number,
  options: SymbolLookupOptions = {},
): SymbolDeclaration | undefined {
  const { types, conditions } = transformer.parseSymbols(source);
  return [
    ...types.flatMap(({ declaration, relations }) => [
      declaration,
      ...relations.map((relation) => relation.declaration),
    ]),
    ...conditions.flatMap(({ declaration, parameters }) => [declaration, ...parameters]),
  ].find(({ nameSpan }) => contains(nameSpan, offset, options.inclusiveEnd));
}

type Indexed<T> = { sourceIndex: number } & T;

function findTypes(
  sources: transformer.ModelSymbols[],
  names: ReadonlySet<string>,
): Indexed<{ type: transformer.TypeSymbol }>[] {
  return sources.flatMap(({ types }, sourceIndex) =>
    types.filter(({ declaration }) => names.has(declaration.name)).map((type) => ({ sourceIndex, type })),
  );
}

function findRelations(
  sources: transformer.ModelSymbols[],
  typeNames: ReadonlySet<string>,
  relationName: string,
): Indexed<{ relation: transformer.RelationSymbol }>[] {
  return findTypes(sources, typeNames).flatMap(({ sourceIndex, type }) =>
    type.relations
      .filter(({ declaration }) => declaration.name === relationName)
      .map((relation) => ({ sourceIndex, relation })),
  );
}

function findConditions(
  sources: transformer.ModelSymbols[],
  name: string | undefined,
): Indexed<{ condition: transformer.ConditionSymbol }>[] {
  return sources.flatMap(({ conditions }, sourceIndex) =>
    conditions
      .filter(({ declaration }) => name === undefined || declaration.name === name)
      .map((condition) => ({ sourceIndex, condition })),
  );
}

/**
 * Finds the declarations a query or reference resolves to, across one or more model sources
 * (e.g. the files of a modular model). Matches point back into `sources` by index.
 */
export function findDeclarations(sources: readonly string[], query: SymbolQuery): DeclarationLookup {
  const parsed = sources.map((source) => transformer.parseSymbols(source));

  switch (query.kind) {
    case "type": {
      const all = findTypes(parsed, new Set([query.name])).map(({ sourceIndex, type }) => ({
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
        const tuplesets = findRelations(parsed, typeNames, query.tupleset);
        tuplesetFound = tuplesets.length > 0;
        typeNames = new Set(tuplesets.flatMap(({ relation }) => relation.directTypes));
      }
      const matches = findRelations(parsed, typeNames, query.name).map(({ sourceIndex, relation }) => ({
        sourceIndex,
        declaration: relation.declaration,
      }));
      const complete =
        tuplesetFound && [...typeNames].every((name) => matches.some(({ declaration }) => declaration.owner === name));
      return { matches, complete };
    }
    case "condition": {
      const matches = findConditions(parsed, query.name).map(({ sourceIndex, condition }) => ({
        sourceIndex,
        declaration: condition.declaration,
      }));
      return { matches, complete: matches.length > 0 };
    }
    case "conditionParam": {
      const matches = findConditions(parsed, query.condition).flatMap(({ sourceIndex, condition }) =>
        condition.parameters
          .filter(({ name }) => name === query.name)
          .map((declaration) => ({ sourceIndex, declaration })),
      );
      // Without a condition, any other source may declare a parameter with the same name.
      return { matches, complete: query.condition !== undefined && matches.length > 0 };
    }
  }
}
