// Smoke migrations only: SQLite trigger and transaction bodies need a real migration runner.
export function splitSqlStatements(sql: string): Array<string> {
    const statements: Array<string> = [];
    let chunk = "";
    let quote = "";
    for (let i = 0; i < sql.length; i++) {
        const c = sql.charAt(i),
            next = sql.charAt(i + 1);
        if (quote) {
            chunk += c;
            if (c === quote) {
                if (next === quote && quote !== "]") {
                    chunk += next;
                    i++;
                } else {
                    quote = "";
                }
            }
        } else if (c === "-" && next === "-") {
            while (i + 1 < sql.length && !/[\r\n]/.test(sql.charAt(i + 1))) {
                i++;
            }
            chunk += " ";
        } else if (c === "/" && next === "*") {
            const end = sql.indexOf("*/", i + 2);
            if (end === -1) {
                throw new Error("Unclosed SQL block comment");
            }
            i = end + 1;
            chunk += " ";
        } else if (c === ";") {
            const statement = chunk.trim();
            if (statement) {
                if (
                    !/^(?:CREATE\s+(?:TABLE|INDEX)|INSERT\s+INTO|DROP\s+TABLE|ALTER\s+TABLE)\b/i.test(
                        statement,
                    )
                ) {
                    throw new Error("Unsupported SQL statement in smoke migration");
                }
                statements.push(statement);
            }
            chunk = "";
        } else {
            if (c === '"' || c === "'" || c === "`") {
                quote = c;
            } else if (c === "[") {
                quote = "]";
            }
            chunk += c;
        }
    }
    if (quote || chunk.trim()) {
        throw new Error("Unterminated SQL statement in smoke migration");
    }
    return statements;
}
