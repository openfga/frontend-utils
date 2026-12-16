import type { transformer } from "@openfga/syntax-transformer";

/** Character offsets into a model source. `end` is exclusive. */
export type Span = transformer.SymbolSpan;

export type DeclarationKind = transformer.SymbolKind;

export type SymbolDeclaration = transformer.SymbolDeclaration;

/** A name in the model that refers to a declaration. Can be passed to `findDeclarations` as a query. */
export type SymbolReference = transformer.SymbolReference;

export type SymbolQuery =
  | {
      kind: "type";
      name: string;
      /** Never match `extend type` declarations. */
      excludeExtensions?: boolean;
    }
  | {
      kind: "relation";
      name: string;
      /** Type to look the relation up on. */
      type: string;
      /** For `name from tupleset`, look `name` up on the types directly assignable to `tupleset` instead. */
      tupleset?: string;
    }
  | { kind: "condition"; name: string }
  | {
      kind: "conditionParam";
      name: string;
      /** Only match parameters of this condition. */
      condition?: string;
    };

export interface SymbolLookupOptions {
  /** Also match when the offset is right after the last character of a name, e.g. a cursor placed after it. */
  inclusiveEnd?: boolean;
}

export interface DeclarationMatch {
  /** Index into the `sources` passed to `findDeclarations`. */
  sourceIndex: number;
  declaration: SymbolDeclaration;
}

export interface DeclarationLookup {
  matches: DeclarationMatch[];
  /**
   * Whether every name the query depends on was found. When `false`, passing more sources
   * (such as the other files of a modular model) may produce more or different matches.
   * Always `false` for a `conditionParam` query without `condition`.
   */
  complete: boolean;
}
