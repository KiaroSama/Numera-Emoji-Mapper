pub(crate) fn split_flag(arg: &str) -> (&str, Option<&str>) {
    match arg.split_once('=') {
        Some((flag, value)) if flag.starts_with("--") => (flag, Some(value)),
        _ => (arg, None),
    }
}

pub(crate) fn take_value(
    args: &[String],
    index: &mut usize,
    inline: Option<&str>,
    flag: &str,
) -> Result<String, String> {
    if let Some(value) = inline {
        return Ok(value.to_owned());
    }
    *index += 1;
    args.get(*index)
        .cloned()
        .ok_or_else(|| format!("{flag} requires a value"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_long_option_values_without_consuming_the_next_inline_argument() {
        for (args, expected_index, expected_value) in [
            (vec!["--token-env", "CUSTOM_KEY"], 1, "CUSTOM_KEY"),
            (vec!["--token-env=CUSTOM_KEY", "next"], 0, "CUSTOM_KEY"),
            (vec!["--token-env=", "next"], 0, ""),
            (vec!["--token-env=a=b"], 0, "a=b"),
        ] {
            let args: Vec<_> = args.into_iter().map(str::to_owned).collect();
            let (flag, inline) = split_flag(&args[0]);
            let mut index = 0;
            assert_eq!(flag, "--token-env");
            assert_eq!(
                take_value(&args, &mut index, inline, flag),
                Ok(expected_value.into())
            );
            assert_eq!(index, expected_index);
        }
    }

    #[test]
    fn preserves_positional_equals_and_reports_an_absent_value() {
        assert_eq!(split_flag("name=value"), ("name=value", None));
        assert_eq!(split_flag("-h=1"), ("-h=1", None));
        let mut index = 0;
        assert_eq!(
            take_value(&["--flag".into()], &mut index, None, "--flag"),
            Err("--flag requires a value".into())
        );
    }
}
