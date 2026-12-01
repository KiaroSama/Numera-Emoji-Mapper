use super::*;

#[test]
fn logs_accept_only_the_documented_filter_values() {
    for args in [
        vec!["logs", "--limit", "0"],
        vec!["logs", "--limit", "201"],
        vec!["logs", "--limit", "1; SELECT 2"],
        vec!["logs", "--level", "warning"],
        vec!["logs", "--bot", "other"],
        vec!["logs", "--bot"],
    ] {
        assert!(parse(&args.into_iter().map(str::to_owned).collect::<Vec<_>>()).is_err());
    }
    let args = [
        "logs", "--limit", "200", "--level", "warn", "--bot", "coin", "--local",
    ]
    .map(str::to_owned);
    let Action::Logs(options) = parse(&args).unwrap() else {
        panic!("expected D1 log options");
    };
    assert!(options.local);
    assert!(
        options
            .sql()
            .ends_with("WHERE level = 'WARNING' AND bot = 'coin' ORDER BY id DESC LIMIT 200")
    );
}

#[test]
fn log_database_name_requires_the_db_binding() {
    let config = "[[d1_databases]]\nbinding = 'OTHER'\ndatabase_name = 'other'\n\
                  [[d1_databases]]\nbinding = \"DB\"\ndatabase_name = \"fixture-db\" # comment\n";
    assert_eq!(logs::database_name(config).unwrap(), "fixture-db");
    assert!(logs::database_name("database_name = \"unbound\"").is_err());
    assert!(
        logs::database_name(
            "[[d1_databases]]\nbinding = 'DB'\ndatabase_name = 'YOUR_DATABASE_NAME'"
        )
        .is_err()
    );
}

#[test]
fn wrangler_json_rows_render_without_secrets_or_control_characters() {
    let token = "1111111111:never_issued_general_token_aaaaaaaaaaaa";
    let detail = format!("value={token}\nhello\u{1b}[34m");
    let payload = serde_json::json!([{"success":true,"results":[{
        "ts":"2026-01-01T00:00:00.000Z", "bot":"coin", "level":"WARNING",
        "event":"test", "detail":detail
    }]}]);
    assert_eq!(
        logs::render(&payload.to_string(), &[token.into()]).unwrap(),
        ["2026-01-01T00:00:00.000Z WARNING coin test: value=[REDACTED] hello [34m"]
    );
    assert!(logs::render("[{\"success\":false,\"results\":[]}]", &[]).is_err());
    assert!(logs::render("not JSON", &[]).is_err());
}
