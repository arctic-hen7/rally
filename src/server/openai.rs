//! OpenAI's API, shared by file transcription and GPT-Live conversations.

use super::*;
use futures_util::{SinkExt, StreamExt};
use harness::{Clip, ServiceError};
use std::{
    collections::{HashMap, HashSet},
    time::Duration,
};
use tokio_tungstenite::{
    MaybeTlsStream, WebSocketStream,
    tungstenite::{Message, client::IntoClientRequest},
};
use voice::{CallEvent, CallSetup, Role, Speaker};

const API: &str = "https://api.openai.com/v1";

/// An API client authorised by one key.
#[derive(Clone)]
pub struct OpenAi {
    key: String,
}
impl OpenAi {
    pub fn new(key: &str) -> Self {
        Self { key: key.into() }
    }
    fn post(&self, app: &App, path: &str) -> reqwest::RequestBuilder {
        app.http.post(format!("{API}{path}")).bearer_auth(&self.key)
    }
}

/// Sends a request and reads its JSON reply, classifying failures by whether a retry can help.
pub async fn json(request: reqwest::RequestBuilder) -> std::result::Result<Value, ServiceError> {
    let response = request.timeout(Duration::from_secs(300)).send().await?;
    let status = response.status();
    let body = response.text().await?;
    if !status.is_success() {
        return Err(ServiceError::status(status, &body));
    }
    Ok(serde_json::from_str(&body).map_err(anyhow::Error::from)?)
}

/// Encodes text `fields` and a WAV `file` as `multipart/form-data`, returning the boundary and body.
pub fn multipart(fields: &[(&str, &str)], file: &[u8]) -> (String, Vec<u8>) {
    let boundary = rally_teams::secret();
    let mut body = Vec::with_capacity(file.len() + 512);
    for (name, value) in fields {
        body.extend(
            format!(
                "--{boundary}\r\nContent-Disposition: form-data; name=\"{name}\"\r\n\r\n{value}\r\n"
            )
            .as_bytes(),
        );
    }
    body.extend(format!("--{boundary}\r\nContent-Disposition: form-data; name=\"file\"; filename=\"audio.wav\"\r\nContent-Type: audio/wav\r\n\r\n").as_bytes());
    body.extend(file);
    body.extend(format!("\r\n--{boundary}--\r\n").as_bytes());
    (boundary, body)
}

/// File transcription with `gpt-transcribe`.
pub struct Transcriber(OpenAi);
impl Transcriber {
    pub fn new(client: OpenAi) -> Self {
        Self(client)
    }
}
impl harness::Transcriber for Transcriber {
    fn max_clip(&self) -> Duration {
        // Uploads are capped at 25 MB, about 13 minutes of 16 kHz mono PCM
        Duration::from_secs(10 * 60)
    }
    async fn transcribe(
        &self,
        app: &App,
        clip: Clip<'_>,
    ) -> std::result::Result<String, ServiceError> {
        // The end of the transcript so far carries a sentence across a split
        let context: String = {
            let tail: Vec<char> = clip.preceding.chars().rev().take(600).collect();
            tail.into_iter().rev().collect()
        };
        let mut fields = vec![("model", "gpt-transcribe")];
        if !context.is_empty() {
            fields.push(("prompt", &context));
        }
        let (boundary, body) = multipart(&fields, clip.wav);
        let request = self
            .0
            .post(app, "/audio/transcriptions")
            .header(
                "Content-Type",
                format!("multipart/form-data; boundary={boundary}"),
            )
            .body(body);
        Ok(field(&json(request).await?, "text")?.to_owned())
    }
}

/// GPT-Live conversations with client delegation, so Rally's agents do the work.
pub struct Live(OpenAi);
impl Live {
    pub fn new(client: OpenAi) -> Self {
        Self(client)
    }
}
impl voice::RealtimeProvider for Live {
    type Call = LiveCall;

    async fn open(&self, app: &App, setup: CallSetup<'_>) -> Result<(String, LiveCall)> {
        let input: Vec<Value> = setup
            .history
            .iter()
            .map(|turn| match turn.role {
                Role::User => json!({"type":"message","role":"user","content":[{"type":"input_text","text":turn.text}]}),
                Role::Assistant => json!({"type":"message","role":"assistant","content":[{"type":"output_text","text":turn.text}]}),
            })
            .collect();
        let session = json!({
            "model": "gpt-live-1.1",
            "instructions": setup.instructions,
            "delegation": {"type": "client"},
            "input": input,
        });
        let created = json(self.0.post(app, "/live/sessions").json(
            &json!({"session": session, "transport": {"type": "webrtc", "sdp": setup.offer}}),
        ))
        .await?;
        let id = field(&created["session"], "id")?;
        let mut request =
            format!("wss://api.openai.com/v1/live/sessions/{id}/attach").into_client_request()?;
        request
            .headers_mut()
            .insert("Authorization", format!("Bearer {}", self.0.key).parse()?);
        let (socket, _) = tokio_tungstenite::connect_async(request).await?;
        let answer = field(&created["transport"], "sdp")?.to_owned();
        Ok((
            answer,
            LiveCall {
                socket,
                seen: HashSet::new(),
                deliveries: HashMap::new(),
            },
        ))
    }
}

/// Rally's server-side connection to a running GPT-Live session.
pub struct LiveCall {
    socket: WebSocketStream<MaybeTlsStream<tokio::net::TcpStream>>,
    // Attaching replays the last few seconds of events, which keep their IDs
    seen: HashSet<String>,
    /// Delegations whose updates are still reaching the model, by the event that sent them.
    deliveries: HashMap<String, String>,
}
impl LiveCall {
    /// Sends an event, returning its ID.
    async fn send(&mut self, mut event: Value) -> Result<String> {
        let event_id = id("evt");
        event["event_id"] = json!(event_id);
        self.socket
            .send(Message::Text(event.to_string().into()))
            .await?;
        Ok(event_id)
    }
    /// Reads the next event, or `None` once the session has ended.
    async fn event(&mut self) -> Result<Option<Value>> {
        loop {
            let Some(message) = self.socket.next().await else {
                return Ok(None);
            };
            let Message::Text(text) = message? else {
                continue;
            };
            let event: Value = serde_json::from_str(&text)?;
            if let Some(id) = event["event_id"].as_str()
                && !self.seen.insert(id.to_owned())
            {
                continue;
            }
            if event["type"] == "session.closed" {
                return Ok(None);
            }
            return Ok(Some(event));
        }
    }
}
impl voice::RealtimeCall for LiveCall {
    async fn next(&mut self) -> Result<Option<CallEvent>> {
        while let Some(event) = self.event().await? {
            let at = event["start_ms"].as_u64().unwrap_or_default();
            let speaker = match opt(&event, "type") {
                "session.input_transcript.delta" => Speaker::Person,
                "session.output_transcript.delta" => Speaker::Agent,
                "session.delegation.created" => {
                    return Ok(Some(CallEvent::Delegation(
                        field(&event["delegation"], "id")?.to_owned(),
                    )));
                }
                "session.commentary.appended" => {
                    if let Some(delegation) = self.deliveries.remove(opt(&event, "client_event_id"))
                        && event["start_ms"].is_u64()
                    {
                        return Ok(Some(CallEvent::Delivered(delegation, at)));
                    }
                    continue;
                }
                "error" => {
                    eprintln!("GPT-Live: {}", event["error"]);
                    continue;
                }
                _ => continue,
            };
            return Ok(Some(CallEvent::Speech(
                speaker,
                opt(&event, "delta").to_owned(),
                at,
            )));
        }
        Ok(None)
    }
    async fn acknowledge(&mut self, delegation: &str) -> Result<()> {
        // Empty thinking cancels the spoken filler while the agent works
        self.send(
            json!({"type":"session.thinking.append","delegation_id":delegation,"content":""}),
        )
        .await?;
        Ok(())
    }
    async fn deliver(&mut self, delegation: Option<&str>, content: &str) -> Result<()> {
        let event = self
            .send(json!({"type":"session.commentary.append","delegation_id":delegation,"content":content}))
            .await?;
        if let Some(delegation) = delegation {
            self.deliveries.insert(event, delegation.into());
        }
        Ok(())
    }
    async fn close(&mut self) -> Result<()> {
        self.send(json!({"type":"session.close"})).await?;
        tokio::time::timeout(Duration::from_secs(10), async {
            while self.event().await?.is_some() {}
            Ok::<_, anyhow::Error>(())
        })
        .await??;
        Ok(())
    }
}
