use std::fs;
use std::io::{self, BufRead, BufReader, Read, Write};
use std::path::{Path, PathBuf};

// Bound both input and output to the host's execFile budget. Only the host
// parses document contents. Preserve embedded NULs and non-UTF-8 bytes.
const LIMIT: usize = 4 * 1024 * 1024;

// Keep the prefix through the first "> " line for the board and status.
// Preserve original bytes and never certify a quote cut off by the limit.
fn read_header(input: impl Read, batch: &mut Vec<u8>) -> io::Result<()> {
    let remaining = (LIMIT + 1).saturating_sub(batch.len());
    let mut reader = BufReader::new(input.take(remaining as u64));
    loop {
        let start = batch.len();
        let n = reader.read_until(b'\n', batch)?;
        if batch.len() > LIMIT {
            return Err(io::Error::other("header batch too large"));
        }
        if n == 0 || batch[start..].starts_with(b"> ") {
            return Ok(());
        }
    }
}

#[derive(PartialEq)]
pub enum Batch {
    Documents,
    Headers,
    SkillFiles,
}

// An installed copy can only be trusted when every parent inside the
// target is a real directory. Reject the whole batch on any doubt.
fn skill_path(dir: &Path, name: &str) -> io::Result<PathBuf> {
    let mut path = dir.to_path_buf();
    for part in name.split('/') {
        if matches!(part, "" | "." | "..") || part.contains(['\\', ':']) {
            return Err(io::Error::other("invalid skill path"));
        }
        if !fs::symlink_metadata(&path)?.is_dir() {
            return Err(io::Error::other("expected a real directory"));
        }
        path.push(part);
    }
    Ok(path)
}

pub fn read_batch(
    dir: &Path,
    kind: Batch,
    input: impl Read,
    mut output: impl Write,
) -> io::Result<()> {
    let mut names = String::new();
    input.take((LIMIT + 1) as u64).read_to_string(&mut names)?;
    if names.len() > LIMIT {
        return Err(io::Error::other("too many names"));
    }
    let headers = kind == Batch::Headers;
    let mut batch = Vec::new();
    for name in names.split('\0') {
        let path = if kind == Batch::SkillFiles {
            skill_path(dir, name)?
        } else if name.ends_with(".md") && !name.contains(['/', '\\', ':']) {
            dir.join(name)
        } else {
            return Err(io::Error::other("expected a Markdown file name"));
        };
        let meta = fs::symlink_metadata(&path)?;
        if !meta.is_file()
            || (!headers && meta.len() > LIMIT.saturating_sub(batch.len() + 4) as u64)
        {
            return Err(io::Error::other("unsupported document"));
        }
        let offset = batch.len();
        batch.extend_from_slice(&[0; 4]);
        let file = fs::File::open(path)?;
        if headers {
            read_header(file, &mut batch)?;
        } else {
            file.take((LIMIT + 1).saturating_sub(batch.len()) as u64)
                .read_to_end(&mut batch)?;
        }
        if batch.len() > LIMIT {
            return Err(io::Error::other("batch too large"));
        }
        let size = (batch.len() - offset - 4) as u32;
        batch[offset..offset + 4].copy_from_slice(&size.to_le_bytes());
    }
    output.write_all(&batch)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn headers_keep_the_first_raw_line_and_stop_before_the_body() {
        let mut out = b"prefix".to_vec();
        read_header(
            &b"title\r\n > not a quote\n> a:\xff | b:\0\r\n> ignored\n"[..],
            &mut out,
        )
        .unwrap();
        assert_eq!(out, b"prefixtitle\r\n > not a quote\n> a:\xff | b:\0\r\n");
        read_header(&b">invalid\nnone"[..], &mut out).unwrap();
        read_header(&b"> last"[..], &mut out).unwrap();
        assert_eq!(
            out,
            b"prefixtitle\r\n > not a quote\n> a:\xff | b:\0\r\n>invalid\nnone> last"
        );
    }

    #[test]
    fn an_incomplete_scan_must_fall_back() {
        let input = io::repeat(b'x').take((LIMIT + 100) as u64);
        assert!(read_header(input, &mut Vec::new()).is_err());
    }
}
