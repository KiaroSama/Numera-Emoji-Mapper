// Migration worktree native CI input SHA256: 0b498289373e796ca3da5247a72082fee38d84c09f58fda818f514754e4db891.
// Its security workflow assertions had already been adapted to Rust tools/ci.
pub(super) fn step_run(workflow: &str, name: &str) -> Result<String, &'static str> {
    read_step(workflow, name, false)
}

pub(super) fn required_step_run(workflow: &str, name: &str) -> Result<String, &'static str> {
    read_step(workflow, name, true)
}

fn read_step(workflow: &str, name: &str, required: bool) -> Result<String, &'static str> {
    let heading = format!("- name: {name}");
    let lines = workflow.lines().collect::<Vec<_>>();
    let starts = lines
        .iter()
        .enumerate()
        .filter(|(_, line)| line.trim() == heading)
        .map(|(index, _)| index)
        .collect::<Vec<_>>();
    if starts.len() != 1 {
        return Err("CI step must exist exactly once");
    }
    let start = starts[0];
    let indentation = lines[start].len() - lines[start].trim_start().len();
    let end = (start + 1..lines.len())
        .find(|index| {
            let line = lines[*index];
            !line.trim().is_empty()
                && !line.trim().starts_with('#')
                && line.len() - line.trim_start().len() <= indentation
        })
        .unwrap_or(lines.len());
    let block = &lines[start + 1..end];
    if required {
        for line in block.iter().filter(|line| {
            !line.trim().is_empty()
                && !line.trim_start().starts_with('#')
                && line.len() - line.trim_start().len() == indentation + 2
        }) {
            let (key, value) = line
                .trim()
                .split_once(':')
                .ok_or("unsupported required-step metadata")?;
            let key = key.trim().trim_matches(['\'', '"']);
            match key {
                "if" => return Err("required execution step must be unconditional"),
                "continue-on-error" if value.split('#').next().unwrap().trim() == "false" => {}
                "continue-on-error" => return Err("required execution failure must fail the job"),
                "name" | "id" | "shell" | "working-directory" | "env" | "with"
                | "timeout-minutes" | "run" | "uses" => {}
                _ => return Err("unsupported required-step metadata"),
            }
        }
    }
    let run = block
        .iter()
        .position(|line| line.trim_start().starts_with("run:"))
        .ok_or("CI step has no run command")?;
    let line = block[run];
    let value = line.trim_start().strip_prefix("run:").unwrap().trim();
    if !matches!(value, "|" | ">-" | ">") {
        return Ok(value.into());
    }
    let run_indent = line.len() - line.trim_start().len();
    Ok(block[run + 1..]
        .iter()
        .take_while(|line| {
            line.trim().is_empty() || line.len() - line.trim_start().len() > run_indent
        })
        .map(|line| line.trim())
        .filter(|line| !line.starts_with('#'))
        .collect::<Vec<_>>()
        .join("\n"))
}
