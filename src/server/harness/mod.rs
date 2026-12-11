//! Coding agent runtimes that Rally drives, and the services their credentials unlock.

pub mod codex;

use super::*;
use std::{fmt, future::Future, path::Path, time::Duration};

/// The harness this installation runs.
pub type Installed = codex::Codex;

// TODO: Claude harness
// TODO: Generic ACP harnesses with their own credential stores

/// A coding agent runtime that Rally drives.
pub trait Harness: Send + Sync + 'static {
    type Transcriber: Transcriber;

    /// Reports installation-wide authentication state for settings.
    fn status(&self) -> Value;
    /// Writes credentials and configuration into a session home, logging in over `protocol` when
    /// the harness accepts credentials that way.
    fn prepare(self: &Arc<Self>, app: &App, home: &Path, protocol: Protocol) -> Result<Lease>;
    /// Renews the credentials held by a lease when the harness asks for them.
    fn refresh(&self, app: &App, ticket: &str) -> impl Future<Output = Result<Value>> + Send;
    /// The long-running process that hosts conversations.
    fn session(&self) -> Launch;
    /// The process that runs a conversation's tools in its workspace, when the harness runs apart
    /// from them. Rally then keeps one harness process for every conversation and connects it to
    /// each run's environment. Otherwise each run starts its own harness inside its workspace.
    fn environment(&self) -> Option<Launch>;
    /// A command that answers one prompt on `model` and exits.
    fn prompt(&self, model: &str, prompt: &str) -> Launch;
    /// Lists available models, if the harness has a catalogue.
    fn catalogue(self: &Arc<Self>, app: &App)
    -> impl Future<Output = Result<Option<Value>>> + Send;
    /// Resolves the transcription service matching the harness's current credentials.
    fn transcriber(self: &Arc<Self>) -> Result<Self::Transcriber, Unsupported>;
}

/// How Rally exchanges messages with a harness process.
#[derive(Clone, Copy, PartialEq, Eq)]
pub enum Protocol {
    /// Codex's JSON-RPC app-server.
    AppServer,
    /// The Agent Client Protocol.
    Acp,
    /// Plain output on exit.
    Output,
}

/// A harness process to start.
#[derive(Clone)]
pub struct Launch {
    pub program: String,
    pub args: Vec<String>,
    pub protocol: Protocol,
}

/// Credentials prepared for one harness process, released when dropped.
pub struct Lease {
    /// Environment the harness process needs for these credentials.
    pub env: Vec<(String, String)>,
    /// Login parameters sent over the protocol, when credentials travel that way.
    pub login: Option<Value>,
    /// Identifies this lease when the harness asks Rally to renew its credentials.
    pub ticket: String,
    pub(super) _release: Box<dyn Send + Sync>,
}

/// A speech-to-text service.
pub trait Transcriber: Send + Sync {
    /// Longest clip one request accepts.
    fn max_clip(&self) -> Duration;
    fn transcribe(
        &self,
        app: &App,
        clip: Clip<'_>,
    ) -> impl Future<Output = std::result::Result<String, ServiceError>> + Send;
}

/// One bounded piece of a recording.
pub struct Clip<'a> {
    /// A complete WAV file.
    pub wav: &'a [u8],
    /// The transcript so far, used as context for continuity.
    pub preceding: &'a str,
}

/// Why a harness cannot provide a service.
#[derive(Debug)]
pub struct Unsupported(pub &'static str);

/// A failed request to a remote service.
#[derive(Debug)]
pub enum ServiceError {
    /// The same request may succeed later.
    Retryable(anyhow::Error),
    /// The request will keep failing.
    Permanent(anyhow::Error),
}
impl ServiceError {
    /// Classifies an unsuccessful HTTP response.
    pub fn status(status: reqwest::StatusCode, body: &str) -> Self {
        let detail = serde_json::from_str::<Value>(body)
            .ok()
            .and_then(|v| v["error"]["message"].as_str().map(str::to_owned))
            .unwrap_or_else(|| body.chars().take(300).collect());
        let error = anyhow::anyhow!("{status}: {detail}");
        if status.is_server_error() || status.as_u16() == 408 || status.as_u16() == 429 {
            Self::Retryable(error)
        } else {
            Self::Permanent(error)
        }
    }
    pub fn retryable(&self) -> bool {
        matches!(self, Self::Retryable(_))
    }
}
impl From<reqwest::Error> for ServiceError {
    fn from(e: reqwest::Error) -> Self {
        if e.is_timeout() || e.is_connect() || e.is_request() {
            Self::Retryable(e.into())
        } else {
            Self::Permanent(e.into())
        }
    }
}
impl From<anyhow::Error> for ServiceError {
    fn from(e: anyhow::Error) -> Self {
        Self::Permanent(e)
    }
}
impl fmt::Display for ServiceError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Retryable(e) | Self::Permanent(e) => write!(f, "{e:#}"),
        }
    }
}
impl std::error::Error for ServiceError {}
