// Starts `jaiph lsp`, the compiler's language server, for Jaiph buffers. The
// server answers `textDocument/definition` (go to declaration) and
// `textDocument/formatting` (`jaiph format`); both live in the `jaiph` CLI, so
// this extension holds none of it.
use zed_extension_api::{self as zed, LanguageServerId, Result};

struct JaiphExtension;

impl zed::Extension for JaiphExtension {
    fn new() -> Self {
        JaiphExtension
    }

    fn language_server_command(
        &mut self,
        _language_server_id: &LanguageServerId,
        worktree: &zed::Worktree,
    ) -> Result<zed::Command> {
        let command = worktree
            .which("jaiph")
            .ok_or_else(|| "jaiph not found on PATH: install the Jaiph CLI (https://jaiph.org)".to_string())?;
        Ok(zed::Command {
            command,
            args: vec!["lsp".to_string()],
            env: worktree.shell_env(),
        })
    }
}

zed::register_extension!(JaiphExtension);
