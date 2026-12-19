use crate::space;
use std::fs;
use std::io::{self, Read, Write};
use std::path::{Component, Path};
use std::thread;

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

// Each reader reuses one buffer. A truncated document cannot certify its
// final result section, so leave oversized files to the ordinary JS checks.
fn check_document(input: impl Read, text: &mut String, limit: u64) -> bool {
    text.clear();
    input
        .take(limit + 1)
        .read_to_string(text)
        .is_ok_and(|n| n as u64 <= limit && complete(text))
}

fn scan_chunk(dir: &Path, names: &[&str], flags: &mut [u8]) {
    let mut text = String::with_capacity(8192);
    for (name, flag) in names.iter().zip(flags) {
        if fs::File::open(dir.join(name))
            .is_ok_and(|file| check_document(file, &mut text, 4 * 1024 * 1024))
        {
            *flag = b'+';
        }
    }
}

// File names arrive in readdir order, separated by NUL. Disjoint output
// slices preserve that order even when the reads finish out of order.
pub fn scan(dir: &Path, mut input: impl Read, mut output: impl Write) -> io::Result<()> {
    let mut names = String::new();
    input.read_to_string(&mut names)?;
    let files: Vec<_> = names.split_terminator('\0').collect();
    for name in &files {
        let mut parts = Path::new(name).components();
        if !matches!(parts.next(), Some(Component::Normal(_))) || parts.next().is_some() {
            return Err(io::Error::other("expected a file name"));
        }
    }
    let mut flags = vec![b'?'; files.len()];
    let workers = thread::available_parallelism().map_or(1, |n| n.get().min(4));
    if files.len() < 128 || workers == 1 {
        scan_chunk(dir, &files, &mut flags);
    } else {
        let size = files.len().div_ceil(workers);
        thread::scope(|scope| -> io::Result<()> {
            for (chunk, result) in files.chunks(size).zip(flags.chunks_mut(size)) {
                thread::Builder::new()
                    .spawn_scoped(scope, move || scan_chunk(dir, chunk, result))?;
            }
            Ok(())
        })?;
    }
    output.write_all(&flags)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn truncated_or_invalid_documents_cannot_certify_a_result() {
        let good = b"> st:done@261001\n## result\nok\n";
        let mut buffer = String::new();
        let size = good.len() as u64;
        assert!(check_document(&good[..], &mut buffer, size));
        assert!(!check_document(&good[..], &mut buffer, size - 1));
        assert!(!check_document(&[0xff][..], &mut buffer, size));
        assert!(!check_document(&b""[..], &mut buffer, size));
        assert!(check_document(&good[..], &mut buffer, size));
    }

    #[test]
    fn empty_or_invalid_names_produce_no_partial_flags() {
        let mut flags = Vec::new();
        scan(Path::new("."), &b""[..], &mut flags).unwrap();
        let names = b"example.md\0../other.md";
        assert!(scan(Path::new("."), &names[..], &mut flags).is_err());
        assert!(flags.is_empty());
    }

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
