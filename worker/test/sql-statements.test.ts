import { expect, test } from "vitest";
import { splitSqlStatements } from "./sql-statements";

test("splits only on semicolons outside SQLite quotes and comments", () => {
    const sql = `-- semicolon; and quote '
CREATE/* comment ; */ TABLE "a;b" ([co;l] TEXT);
INSERT INTO \`a;b\` VALUES ('it''s; -- not a comment', '/* value */');
/* trailing ; */`;
    expect(splitSqlStatements(sql)).toEqual([
        'CREATE  TABLE "a;b" ([co;l] TEXT)',
        "INSERT INTO `a;b` VALUES ('it''s; -- not a comment', '/* value */')",
    ]);
});

test.each(["BEGIN;", "CREATE TRIGGER x;", "INSERT INTO x VALUES ('a);", "/* open", "DROP TABLE x"])(
    "reports unsupported migration SQL: %s",
    (sql) => expect(() => splitSqlStatements(sql)).toThrow(),
);
