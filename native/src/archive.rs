use crate::space;
use std::fs;
use std::io::{self, Read, Write};
use std::path::{Component, Path};

// Certify only the two successful archive checks in spec-lint.mjs. A question
// mark sends the file through the original JS parser for all diagnostics.
fn complete(text: &str) -> bool {
    let mut status = None;
    let mut in_result = false;
    let mut has_result = false;
    for line in text.lines() {
        if line.contains(['\r', '\u{2028}', '\u{2029}']) {
            return false;
        }
        if status.is_none() {
            if let Some(quote) = line.strip_prefix("> ") {
                let st = quote
                    .split('|')
                    .rev()
                    .filter_map(|s| s.split_once(':'))
                    .find(|(k, _)| k.trim_matches(space) == "st");
                status =
                    Some(st.is_some_and(|(_, v)| v.trim_start_matches(space).starts_with("done@")));
            }
        }
        if let Some(h) = line.strip_prefix("##").filter(|h| h.starts_with(space)) {
            let heading = h.trim_matches(space);
            if heading.is_empty() {
                return false;
            }
            in_result = heading == "result";
            if in_result {
                has_result = false;
            }
        } else if in_result && !line.trim_matches(space).is_empty() {
            has_result = true;
        }
    }
    status == Some(true) && has_result
}

// File names arrive in readdir order, separated by NUL. Return one byte per
// file so no document contents or untrusted fields cross the process boundary.
pub fn scan(dir: &Path, mut input: impl Read, mut output: impl Write) -> io::Result<()> {
    let mut names = String::new();
    input.read_to_string(&mut names)?;
    let mut flags = Vec::new();
    for name in names.split_terminator('\0') {
        let mut parts = Path::new(name).components();
        if !matches!(parts.next(), Some(Component::Normal(_))) || parts.next().is_some() {
            return Err(io::Error::other("expected a file name"));
        }
        let valid = fs::read_to_string(dir.join(name)).is_ok_and(|text| complete(&text));
        flags.push(if valid { b'+' } else { b'?' });
    }
    output.write_all(&flags)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn first_quote_last_field_and_last_result_win() {
        assert!(complete(
            "> st:todo | st: done@261001\r\n##\tresult \r\n결과\r\n## next"
        ));
        for doc in [
            "> st:done@261001 | st:todo\n## result\nok",
            "> title\n> st:done@261001\n## result\nok",
            "> st:done@261001\n## result\nok\n## result\n ",
            "> st:done@261001\n## result\n## next\nother",
            "> st:done@261001\n## result\n\u{feff}",
        ] {
            assert!(!complete(doc), "{doc}");
        }
    }
}
