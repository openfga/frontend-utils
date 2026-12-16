import { symbols } from "../src";
import type { SymbolDeclaration } from "../src/utilities/symbols";

const { findDeclarations, getDeclarationAt, getReferenceAt } = symbols;

/** Offset `delta` characters into the first occurrence of `snippet` on the 0-based `line`. */
function offsetAt(source: string, line: number, snippet: string, delta = 1): number {
  const lines = source.split(/(?<=\n)/);
  const column = lines[line]?.indexOf(snippet) ?? -1;
  if (column < 0) throw new Error(`"${snippet}" is not on line ${line}`);
  return lines.slice(0, line).join("").length + column + delta;
}

/** The 0-based line and the text of a declaration's name. */
function locate(source: string, { nameSpan }: SymbolDeclaration): [number, string] {
  return [source.slice(0, nameSpan.start).split("\n").length - 1, source.slice(nameSpan.start, nameSpan.end)];
}

function definitions(source: string, line: number, snippet: string, delta = 1): [number, string][] {
  const reference = getReferenceAt(source, offsetAt(source, line, snippet, delta), { inclusiveEnd: true });
  if (!reference) return [];
  return findDeclarations([source], reference).matches.map(({ declaration }) => locate(source, declaration));
}

describe("symbols", () => {
  const model = [
    "model",
    "  schema 1.1",
    "type user",
    "type team",
    "  relations",
    "    define member: [user]",
    "    define viewer: [user]",
    "type document",
    "  relations",
    "    define member: [team#member]",
    "    define parent: [team]",
    "    define viewer: [user]",
    "    define can_delete: member or viewer",
    "    define can_create: can_delete or viewer from parent",
    "    define conditioned: [user with active]",
    "    # can_delete",
    "condition active(x: int) { x > 0 }",
    "condition matches_template(body: string) {",
    "  body == '''",
    "type user",
    "'''",
    "}",
  ].join("\n");

  it("resolves type, relation, and condition references", () => {
    expect(definitions(model, 5, "user")).toEqual([[2, "user"]]);
    expect(definitions(model, 5, "user", "user".length)).toEqual([[2, "user"]]);
    expect(definitions(model, 9, "team")).toEqual([[3, "team"]]);
    expect(definitions(model, 9, "member]")).toEqual([[5, "member"]]);
    expect(definitions(model, 12, "member")).toEqual([[9, "member"]]);
    expect(definitions(model, 12, "viewer")).toEqual([[11, "viewer"]]);
    expect(definitions(model, 13, ": can_delete", 3)).toEqual([[12, "can_delete"]]);
    expect(definitions(model, 13, "viewer")).toEqual([[6, "viewer"]]);
    expect(definitions(model, 13, "parent")).toEqual([[10, "parent"]]);
    expect(definitions(model, 14, "active")).toEqual([[16, "active"]]);
  });

  it("finds no reference on keywords, comments, or declarations", () => {
    for (const [line, snippet] of [
      [0, "model"],
      [2, "user"],
      [5, "member:"],
      [13, " or "],
      [15, "can_delete"],
      [16, "active"],
    ] as const) {
      expect(getReferenceAt(model, offsetAt(model, line, snippet))).toBeUndefined();
    }
  });

  it("only matches the end of a name when inclusiveEnd is set", () => {
    const end = offsetAt(model, 5, "user", "user".length);
    expect(getReferenceAt(model, end)).toBeUndefined();
    expect(getReferenceAt(model, end, { inclusiveEnd: true })).toMatchObject({ kind: "type", name: "user" });

    const declarationEnd = offsetAt(model, 5, "member:", "member".length);
    expect(getDeclarationAt(model, declarationEnd)).toBeUndefined();
    expect(getDeclarationAt(model, declarationEnd, { inclusiveEnd: true })).toMatchObject({ name: "member" });
  });

  it("resolves a reference that ends the source", () => {
    const source = [
      "model",
      "  schema 1.1",
      "type user",
      "type doc",
      "  relations",
      "    define viewer: [user]",
      "    define last: viewer",
    ].join("\n");
    expect(getReferenceAt(source, source.length, { inclusiveEnd: true })).toMatchObject({
      kind: "relation",
      name: "viewer",
      type: "doc",
    });
  });

  it("returns the declaration at a name", () => {
    const at = (line: number, snippet: string, delta = 1) => {
      const declaration = getDeclarationAt(model, offsetAt(model, line, snippet, delta));
      return declaration && [declaration.kind, declaration.name, declaration.owner];
    };
    expect(at(2, "user")).toEqual(["type", "user", undefined]);
    expect(at(5, "member:")).toEqual(["relation", "member", "team"]);
    expect(at(16, "active")).toEqual(["condition", "active", undefined]);
    expect(at(16, "x:", 0)).toEqual(["conditionParam", "x", "active"]);
    expect(at(5, "user")).toBeUndefined();
  });

  it("reports the span of the whole declaration", () => {
    const span = (query: Parameters<typeof findDeclarations>[1]) => {
      const { declaration } = findDeclarations([model], query).matches[0];
      return model.slice(declaration.span.start, declaration.span.end);
    };
    expect(span({ kind: "type", name: "team" })).toBe(
      ["type team", "  relations", "    define member: [user]", "    define viewer: [user]"].join("\n"),
    );
    expect(span({ kind: "relation", type: "document", name: "can_create" })).toBe(
      "define can_create: can_delete or viewer from parent",
    );
    expect(span({ kind: "condition", name: "matches_template" })).toBe(
      ["condition matches_template(body: string) {", "  body == '''", "type user", "'''", "}"].join("\n"),
    );
  });

  it("does not treat a `type` line inside a CEL string as a type", () => {
    const { matches } = findDeclarations([model], { kind: "type", name: "user" });
    expect(matches.map(({ declaration }) => locate(model, declaration))).toEqual([[2, "user"]]);
  });

  it("resolves references in an indented model, as embedded in a .fga.yaml file", () => {
    const indented = model
      .split("\n")
      .map((line) => `  ${line}`)
      .join("\n");
    expect(definitions(indented, 9, "member]")).toEqual([[5, "member"]]);
    expect(definitions(indented, 13, "viewer")).toEqual([[6, "viewer"]]);
  });

  it.each([
    ["LF", "\n"],
    ["CRLF", "\r\n"],
  ])("handles extended identifiers and unfinished definitions (%s)", (_, eol) => {
    const source = [
      "model",
      "  schema 1.1",
      "# A comment with an emoji: \u{1f9ea}",
      "type user-group// trailing comment",
      "type user--group",
      "type user-",
      "type company/team",
      "  relations",
      "    define can.read: [user-group, user--group, user-]",
      "type broken",
      "  relations",
      "    define incomplete:",
      "type my.doc",
      "  relations",
      "    define parent: [company/team]",
      "    define can.write: can.read from parent",
      "    define member: [company/team#can.read]",
      "    define can-delete: member",
      "    define grouped: (can-delete or member)",
      "    define multiline: [",
      "      user-group",
      "    ]",
      "    define incomplete_from: member from ",
      "    define incomplete_wildcard: [company/team:]",
      "    define via_wildcard: can.read from incomplete_wildcard",
      "    define incomplete_userset: [company/team#]",
      "    define via_userset: can.read from incomplete_userset",
    ].join(eol);

    expect(definitions(source, 8, "[user-group", 5)).toEqual([[3, "user-group"]]);
    expect(definitions(source, 8, "user--group", 5)).toEqual([[4, "user--group"]]);
    expect(definitions(source, 8, "user-]", 4)).toEqual([[5, "user-"]]);
    expect(definitions(source, 14, "[company/team]", 8)).toEqual([[6, "company/team"]]);
    expect(definitions(source, 15, ": can.read", 5)).toEqual([[8, "can.read"]]);
    expect(definitions(source, 15, "from parent", 6)).toEqual([[14, "parent"]]);
    expect(definitions(source, 16, "#can.read", 4)).toEqual([[8, "can.read"]]);
    expect(definitions(source, 18, "(can-delete", 4)).toEqual([[17, "can-delete"]]);
    expect(definitions(source, 20, "user-group", 4)).toEqual([[3, "user-group"]]);
    expect(definitions(source, 22, ": member", 3)).toEqual([]);
    expect(definitions(source, 24, ": can.read", 3)).toEqual([]);
    expect(definitions(source, 26, ": can.read", 3)).toEqual([]);
  });

  describe("modular models", () => {
    const files: Record<string, string> = {
      "core.fga": [
        "module core",
        "",
        "type user",
        "",
        "type organization",
        "  relations",
        "    define member: [user]",
        "    define admin: [user]",
      ].join("\n"),
      "confluence.fga": [
        "module confluence",
        "",
        "extend type organization",
        "  relations",
        "    define can_create_page: member",
        "",
        "type space",
        "  relations",
        "    define organization: [organization]",
        "    define can_view_pages: member from organization",
        "",
        "type page",
        "  relations",
        "    define space: [space]",
        "    define owner: [user]",
      ].join("\n"),
      "jira/projects.fga": [
        "module jira",
        "",
        "extend type organization",
        "  relations",
        "    define can_create_project: member",
        "",
        "type project",
        "  relations",
        "    define organization: [organization]",
      ].join("\n"),
      "jira/tickets.fga": [
        "module jira",
        "",
        "type ticket",
        "  relations",
        "    define project: [project]",
        "    define owner: [user]",
      ].join("\n"),
    };

    // Resolve within the file first and only load the other module files when the lookup is incomplete.
    function moduleDefinitions(file: string, line: number, snippet: string, delta = 1): [string, number, string][] {
      const reference = getReferenceAt(files[file], offsetAt(files[file], line, snippet, delta));
      if (!reference) return [];
      const names = [file];
      let lookup = findDeclarations([files[file]], reference);
      if (!lookup.complete && reference.module) {
        names.push(...Object.keys(files).filter((name) => name !== file));
        lookup = findDeclarations(
          names.map((name) => files[name]),
          reference,
        );
      }
      return lookup.matches.map(({ sourceIndex, declaration }) => [
        names[sourceIndex],
        ...locate(files[names[sourceIndex]], declaration),
      ]);
    }

    it("resolves references across module files", () => {
      expect(moduleDefinitions("confluence.fga", 2, "organization")).toEqual([["core.fga", 4, "organization"]]);
      expect(moduleDefinitions("confluence.fga", 4, "member")).toEqual([["core.fga", 6, "member"]]);
      expect(moduleDefinitions("confluence.fga", 8, "[organization]", 2)).toEqual([["core.fga", 4, "organization"]]);
      expect(moduleDefinitions("confluence.fga", 9, "member")).toEqual([["core.fga", 6, "member"]]);
      expect(moduleDefinitions("confluence.fga", 9, "from organization", 6)).toEqual([
        ["confluence.fga", 8, "organization"],
      ]);
      expect(moduleDefinitions("confluence.fga", 13, "[space]", 2)).toEqual([["confluence.fga", 6, "space"]]);
      expect(moduleDefinitions("confluence.fga", 14, "user")).toEqual([["core.fga", 2, "user"]]);
      expect(moduleDefinitions("jira/tickets.fga", 4, "[project]", 2)).toEqual([["jira/projects.fga", 6, "project"]]);
      expect(moduleDefinitions("jira/tickets.fga", 5, "user")).toEqual([["core.fga", 2, "user"]]);
    });

    it("reports whether a lookup needs more sources", () => {
      const confluence = files["confluence.fga"];
      const reference = getReferenceAt(confluence, offsetAt(confluence, 14, "user"));
      expect(reference).toMatchObject({ kind: "type", name: "user", enclosingType: "page", module: "confluence" });
      expect(findDeclarations([confluence], reference!)).toEqual({ matches: [], complete: false });
      expect(findDeclarations([confluence, files["core.fga"]], reference!)).toMatchObject({
        matches: [{ sourceIndex: 1, declaration: { kind: "type", name: "user", module: "core" } }],
        complete: true,
      });
    });

    it("falls back to `extend type` declarations unless they are excluded", () => {
      const confluence = files["confluence.fga"];
      const lookup = findDeclarations([confluence], { kind: "type", name: "organization" });
      expect(lookup.complete).toBe(false);
      expect(lookup.matches.map(({ declaration }) => locate(confluence, declaration))).toEqual([[2, "organization"]]);
      const { span } = lookup.matches[0].declaration;
      expect(confluence.slice(span.start, span.end)).toBe(
        ["extend type organization", "  relations", "    define can_create_page: member"].join("\n"),
      );
      expect(findDeclarations([confluence], { kind: "type", name: "organization", excludeExtensions: true })).toEqual({
        matches: [],
        complete: false,
      });
    });

    it("resolves an `extend type` header only to the base type", () => {
      const confluence = files["confluence.fga"];
      const reference = getReferenceAt(confluence, offsetAt(confluence, 2, "organization"));
      expect(reference).toMatchObject({ kind: "type", name: "organization", excludeExtensions: true });
      expect(findDeclarations([confluence], reference!)).toEqual({ matches: [], complete: false });
    });

    it("needs every type behind a tupleset before a `from` lookup is complete", () => {
      const docs = [
        "module docs",
        "",
        "type folder",
        "  relations",
        "    define viewer: [user]",
        "",
        "type doc",
        "  relations",
        "    define parent: [folder, report]",
        "    define viewer: viewer from parent",
        "    define owner_viewer: viewer from owner",
      ].join("\n");
      const reports = [
        "module reports",
        "",
        "extend type doc",
        "  relations",
        "    define owner: [report]",
        "",
        "type report",
        "  relations",
        "    define viewer: [user]",
      ].join("\n");
      const lookup = (line: number, sources: string[]) =>
        findDeclarations(sources, getReferenceAt(docs, offsetAt(docs, line, ": viewer", 3))!);
      const owners = ({ matches }: ReturnType<typeof lookup>) => matches.map(({ declaration }) => declaration.owner);

      // `report`, one of the tupleset's types, is declared in the other file.
      expect(lookup(9, [docs]).complete).toBe(false);
      expect(owners(lookup(9, [docs]))).toEqual(["folder"]);
      expect(lookup(9, [docs, reports]).complete).toBe(true);
      expect(owners(lookup(9, [docs, reports]))).toEqual(["folder", "report"]);

      // The tupleset `owner` itself is declared in the other file.
      expect(lookup(10, [docs])).toEqual({ matches: [], complete: false });
      expect(lookup(10, [docs, reports]).complete).toBe(true);
      expect(owners(lookup(10, [docs, reports]))).toEqual(["report"]);
    });
  });

  describe("conditions", () => {
    const source = [
      "model",
      "  schema 1.1",
      "type user",
      "type document",
      "  relations",
      "    define viewer: [user with non_expired_grant, user:* with within_hours]",
      "condition non_expired_grant(",
      "  grant_time: timestamp,",
      "  current_time: timestamp",
      ") {",
      "  current_time < grant_time",
      "}",
      "condition within_hours(current_time: timestamp, max_hour: int) {",
      "  current_time.getHours() < max_hour",
      "}",
    ].join("\n");

    const owners = (query: Parameters<typeof findDeclarations>[1]) =>
      findDeclarations([source], query).matches.map(({ declaration }) => declaration.owner);

    it("resolves condition references", () => {
      expect(definitions(source, 5, "non_expired_grant")).toEqual([[6, "non_expired_grant"]]);
      expect(definitions(source, 5, "within_hours")).toEqual([[12, "within_hours"]]);
    });

    it("finds condition parameters, optionally scoped to a condition", () => {
      expect(owners({ kind: "conditionParam", name: "current_time" })).toEqual(["non_expired_grant", "within_hours"]);
      expect(owners({ kind: "conditionParam", name: "current_time", condition: "within_hours" })).toEqual([
        "within_hours",
      ]);
      expect(
        findDeclarations([source], { kind: "conditionParam", name: "max_hour", condition: "non_expired_grant" }),
      ).toEqual({ matches: [], complete: false });
    });

    it("never reports an unscoped parameter lookup as complete", () => {
      const query = { kind: "conditionParam", name: "current_time" } as const;
      expect(findDeclarations([source], query).complete).toBe(false);
      expect(findDeclarations([source], { ...query, condition: "within_hours" }).complete).toBe(true);
    });

    it("tags conditions in module files with their module", () => {
      const moduleSource = ["module billing", "", ...source.split("\n").slice(2)].join("\n");
      expect(getDeclarationAt(moduleSource, offsetAt(moduleSource, 12, "within_hours"))).toMatchObject({
        kind: "condition",
        name: "within_hours",
        module: "billing",
      });
    });

    it("finds relations by owning type, as referenced from tuples and assertions", () => {
      const { matches } = findDeclarations([source], { kind: "relation", type: "document", name: "viewer" });
      expect(matches.map(({ declaration: { span } }) => source.slice(span.start, span.end))).toEqual([
        "define viewer: [user with non_expired_grant, user:* with within_hours]",
      ]);
    });
  });
});
