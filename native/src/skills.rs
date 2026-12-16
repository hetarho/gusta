use crate::space;
use std::fs;
use std::path::Path;

fn field(header: &str, key: &str) -> Option<String> {
    let mut lines = header.lines();
    while let Some(line) = lines.next() {
        let Some(value) = line.strip_prefix(key).and_then(|s| s.strip_prefix(':')) else {
            continue;
        };
        let value = value.trim_matches(space);
        if matches!(value, "|" | "|-" | "|+" | ">" | ">-" | ">+") {
            let block = lines
                .take_while(|s| s.starts_with(space))
                .map(|s| s.trim_matches(space))
                .collect::<Vec<_>>()
                .join(" ");
            return Some(block.trim_matches(space).to_owned());
        }
        for quote in ['"', '\''] {
            if let Some(body) = value
                .strip_prefix(quote)
                .and_then(|s| s.strip_suffix(quote))
            {
                return Some(body.trim_matches(space).to_owned());
            }
        }
        return Some(value.to_owned());
    }
    None
}

fn description(text: &str, name: &str) -> Option<String> {
    let normalized = text.replace("\r\n", "\n");
    let body = normalized
        .strip_prefix('\u{feff}')
        .unwrap_or(&normalized)
        .strip_prefix("---\n")?;
    let header = body
        .split_once("\n---\n")
        .map(|pair| pair.0)
        .or_else(|| body.strip_suffix("\n---"))?;
    if header.contains(['\r', '\u{2028}', '\u{2029}']) || field(header, "name")? != name {
        return None;
    }
    field(header, "description").filter(|s| !s.is_empty())
}

// Only the CLI's read-only list/validate path. Installation still needs the JS
// file inventory, executable bits and provider-specific visibility rules.
fn regular_tree(dir: &Path) -> Option<()> {
    for entry in fs::read_dir(dir).ok()? {
        let entry = entry.ok()?;
        if entry.file_name() == ".DS_Store" {
            continue;
        }
        let kind = entry.file_type().ok()?;
        if kind.is_dir() {
            regular_tree(&entry.path())?;
        } else if !kind.is_file() {
            return None;
        }
    }
    Some(())
}

pub fn list(root: &Path) -> Option<String> {
    let mut entries = Vec::new();
    for entry in fs::read_dir(root).ok()? {
        let entry = entry.ok()?;
        let name = entry.file_name().into_string().ok()?;
        if name.starts_with('.') {
            continue;
        }
        if !entry.file_type().ok()?.is_dir()
            || name.len() > 63
            || !name.split('-').all(|s| {
                !s.is_empty()
                    && s.bytes()
                        .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit())
            })
        {
            return None;
        }
        regular_tree(&entry.path())?;
        let text = fs::read_to_string(entry.path().join("SKILL.md")).ok()?;
        let desc = description(&text, &name)?;
        entries.push(format!("{name}\t{desc}\n"));
    }
    entries.sort_unstable();
    Some(entries.concat())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_the_same_header_subset_as_skill_set() {
        let s = "\u{feff}---\r\nname: 'demo'\r\ndescription: >-\r\n  두 줄\r\n  설명\r\n---\r\n";
        assert_eq!(description(s, "demo").as_deref(), Some("두 줄 설명"));
        assert_eq!(description(s, "other"), None);
        assert_eq!(
            description("---\nname: a\ndescription: \"a:b\"\n---", "a").as_deref(),
            Some("a:b")
        );
        assert_eq!(description("---\nname: a\ndescription: |\n---", "a"), None);
        assert_eq!(
            description("---\nname: a\ndescription: x\n---oops", "a"),
            None
        );
    }
}
