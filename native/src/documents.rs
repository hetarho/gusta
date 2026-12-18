use std::fs;
use std::io::{self, Read, Write};
use std::path::Path;

// Bound both input and output to the host's execFile budget. Only the host
// parses document contents. Preserve embedded NULs and non-UTF-8 bytes.
const LIMIT: usize = 4 * 1024 * 1024;

pub fn read_batch(dir: &Path, input: impl Read, mut output: impl Write) -> io::Result<()> {
    let mut names = String::new();
    input.take((LIMIT + 1) as u64).read_to_string(&mut names)?;
    if names.len() > LIMIT {
        return Err(io::Error::other("too many names"));
    }
    let mut batch = Vec::new();
    for name in names.split('\0') {
        if !name.ends_with(".md") || name.contains(['/', '\\', ':']) {
            return Err(io::Error::other("expected a Markdown file name"));
        }
        let path = dir.join(name);
        let meta = fs::symlink_metadata(&path)?;
        if !meta.is_file() || meta.len() > LIMIT.saturating_sub(batch.len() + 4) as u64 {
            return Err(io::Error::other("unsupported document"));
        }
        let offset = batch.len();
        batch.extend_from_slice(&[0; 4]);
        fs::File::open(path)?
            .take((LIMIT + 1).saturating_sub(batch.len()) as u64)
            .read_to_end(&mut batch)?;
        if batch.len() > LIMIT {
            return Err(io::Error::other("batch too large"));
        }
        let size = (batch.len() - offset - 4) as u32;
        batch[offset..offset + 4].copy_from_slice(&size.to_le_bytes());
    }
    output.write_all(&batch)
}
