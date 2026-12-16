/** Character offsets into a model source. `end` is exclusive. */
export interface Span {
  start: number;
  end: number;
}

export type DeclarationKind = "type" | "relation" | "condition" | "conditionParam";

export interface SymbolDeclaration {
  kind: DeclarationKind;
  name: string;
  /** Type that declares a relation, or condition that declares a parameter. */
  owner?: string;
  /** Module the declaration belongs to, for modular models. */
  module?: string;
  /** Whether a type is declared with `extend type`. */
  extension?: boolean;
  /** Span of the declared name. */
  nameSpan: Span;
  /** Span of the whole declaration, e.g. `define viewer: [user] or owner`. */
  span: Span;
}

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

/** A name in the model that refers to a declaration. Can be passed to `findDeclarations` as a query. */
export type SymbolReference = Exclude<SymbolQuery, { kind: "conditionParam" }> & {
  /** Span of the referencing name. */
  span: Span;
  /** Type definition the reference appears in. */
  enclosingType: string;
  /** Module the enclosing type belongs to, for modular models. */
  module?: string;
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
