#![forbid(unsafe_code)]

mod archive;
mod skills;

use std::env;
use std::io::{self, Write};
use std::path::{Path, PathBuf};
use std::process::{Command, ExitCode};

// Both bin/native/<platform>/gusta and native/target/{debug,release}/gusta live
// three directories below the package. Never load code from the target checkout.
fn package_root() -> io::Result<PathBuf> {
    let exe = env::current_exe()?;
    let root = exe
        .ancestors()
        .nth(4)
        .ok_or_else(|| io::Error::other("missing package root"))?;
    if !root.join("bin/gusta.mjs").is_file() {
        return Err(io::Error::other(
            "keep the executable inside the GUSTA package",
        ));
    }
    Ok(root.into())
}

fn delegate(root: &Path) -> io::Result<ExitCode> {
    let mut command = Command::new("node");
    command
        .arg(root.join("bin/gusta.mjs"))
        .args(env::args_os().skip(1));
    #[cfg(unix)]
    {
        use std::os::unix::process::CommandExt;
        Err(command.exec())
    }
    #[cfg(not(unix))]
    {
        Ok(ExitCode::from(command.status()?.code().unwrap_or(1) as u8))
    }
}

fn main() -> io::Result<ExitCode> {
    let root = package_root()?;
    let mut args = env::args_os().skip(1);
    let command = args.next();
    let command = command.as_deref().and_then(|s| s.to_str());
    let arg = args.next();
    let arg = arg.as_deref();
    let no_more = args.next().is_none();
    // Private calls return failure to Node for canonical diagnostics or unsupported input.
    match command {
        Some("--scan-archives") if no_more => {
            let dir = arg.ok_or_else(|| io::Error::other("missing archive path"))?;
            archive::scan(Path::new(dir), io::stdin().lock(), io::stdout().lock())?;
            return Ok(ExitCode::SUCCESS);
        }
        Some("--scan-skills") if no_more && arg.is_none() => {
            let listing = skills::list(&root.join("skills"))
                .ok_or_else(|| io::Error::other("use JS skill discovery"))?;
            io::stdout().write_all(listing.as_bytes())?;
            return Ok(ExitCode::SUCCESS);
        }
        _ => {}
    }

    if no_more {
        match command {
            Some("--version" | "-v" | "version") if arg.is_none() => {
                if let Some(version) = option_env!("GUSTA_BUILD_VERSION") {
                    writeln!(io::stdout(), "{version}")?;
                    return Ok(ExitCode::SUCCESS);
                }
            }
            Some("list" | "validate") if arg.is_none() || arg == Some("--allow-empty".as_ref()) => {
                if let Some(listing) = skills::list(&root.join("skills")) {
                    if command == Some("list") {
                        if listing.is_empty() {
                            writeln!(io::stdout(), "등록된 스킬이 없습니다.")?;
                        } else {
                            io::stdout().write_all(listing.as_bytes())?;
                        }
                        return Ok(ExitCode::SUCCESS);
                    }
                    if !listing.is_empty() || arg.is_some() {
                        writeln!(
                            io::stdout(),
                            "스킬 검증 완료: {}개",
                            listing.lines().count()
                        )?;
                        return Ok(ExitCode::SUCCESS);
                    }
                }
            }
            _ => {}
        }
    }
    delegate(&root)
}

// Match JavaScript trim() and \s for Markdown, including BOM but excluding NEL.
fn space(c: char) -> bool {
    c == '\u{feff}' || (c != '\u{85}' && c.is_whitespace())
}
