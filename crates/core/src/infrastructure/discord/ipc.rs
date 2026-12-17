use crate::config::defaults::Defaults;
use crate::domain::presence::DiscordActivity;
use crate::error::{AppError, AppResult};
use serde_json::{json, Map, Value};
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::Duration;
use tokio::io::{AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt};

const OP_HANDSHAKE: u32 = 0;
const OP_FRAME: u32 = 1;
const OP_CLOSE: u32 = 2;
const OP_PING: u32 = 3;
const OP_PONG: u32 = 4;

trait IpcStream: AsyncRead + AsyncWrite + Unpin + Send {}
impl<T: AsyncRead + AsyncWrite + Unpin + Send> IpcStream for T {}

/// Lightweight cross-platform Discord local IPC client supporting modern Rich Presence fields
/// (`type = 3`, `status_display_type = 2`, URLs, and buttons).
pub struct DiscordIpcConnection {
    stream: Box<dyn IpcStream>,
    nonce: AtomicU64,
    pub username: Option<String>,
}

impl DiscordIpcConnection {
    pub async fn connect(client_id: &str) -> AppResult<Self> {
        let stream = open_discord_socket().await?;
        let mut conn = Self {
            stream,
            nonce: AtomicU64::new(1),
            username: None,
        };

        conn.write_packet(
            OP_HANDSHAKE,
            &json!({
                "v": 1,
                "client_id": client_id,
            }),
        )
        .await?;

        let (_op, ready) = conn.read_frame_skip_pings().await?;
        if ready.get("evt").and_then(Value::as_str) == Some("ERROR") {
            let msg = ready
                .get("data")
                .and_then(|d| d.get("message"))
                .and_then(Value::as_str)
                .unwrap_or("Discord IPC handshake failed")
                .to_string();
            return Err(AppError::Discord(msg));
        }

        conn.username = ready
            .get("data")
            .and_then(|d| d.get("user"))
            .and_then(|u| u.get("username"))
            .and_then(Value::as_str)
            .map(ToString::to_string);

        Ok(conn)
    }

    pub async fn set_activity(&mut self, activity: &DiscordActivity) -> AppResult<()> {
        let payload =
            build_set_activity_payload(Some(activity_to_json(activity)), self.next_nonce());
        self.send_cmd(payload).await
    }

    pub async fn clear_activity(&mut self) -> AppResult<()> {
        let payload = build_set_activity_payload(None, self.next_nonce());
        self.send_cmd(payload).await
    }

    pub async fn close(mut self) {
        let _ = self.write_packet(OP_CLOSE, &json!({})).await;
        let _ = self.stream.shutdown().await;
    }

    fn next_nonce(&self) -> String {
        self.nonce.fetch_add(1, Ordering::Relaxed).to_string()
    }

    async fn send_cmd(&mut self, payload: Value) -> AppResult<()> {
        self.write_packet(OP_FRAME, &payload).await?;
        let (_op, resp) = self.read_frame_skip_pings().await?;
        if resp.get("evt").and_then(Value::as_str) == Some("ERROR") {
            let msg = resp
                .get("data")
                .and_then(|d| d.get("message"))
                .and_then(Value::as_str)
                .unwrap_or("Discord SET_ACTIVITY rejected")
                .to_string();
            return Err(AppError::Discord(msg));
        }
        Ok(())
    }

    async fn write_packet(&mut self, opcode: u32, payload: &Value) -> AppResult<()> {
        let bytes = serde_json::to_vec(payload)?;
        let len = bytes.len() as u32;
        let mut header = [0u8; 8];
        header[..4].copy_from_slice(&opcode.to_le_bytes());
        header[4..].copy_from_slice(&len.to_le_bytes());

        let timeout = Duration::from_millis(Defaults::DISCORD_IO_TIMEOUT_MS);
        tokio::time::timeout(timeout, async {
            self.stream.write_all(&header).await?;
            self.stream.write_all(&bytes).await?;
            self.stream.flush().await?;
            Ok::<(), std::io::Error>(())
        })
        .await
        .map_err(|_| AppError::Discord("Discord IPC write timed out".to_string()))?
        .map_err(|e| AppError::Discord(e.to_string()))
    }

    async fn read_frame_skip_pings(&mut self) -> AppResult<(u32, Value)> {
        loop {
            let (op, body) = self.read_packet().await?;
            if op == OP_PING {
                self.write_packet(OP_PONG, &body).await?;
                continue;
            }
            if op == OP_CLOSE {
                return Err(AppError::Discord(
                    "Discord closed IPC connection".to_string(),
                ));
            }
            return Ok((op, body));
        }
    }

    async fn read_packet(&mut self) -> AppResult<(u32, Value)> {
        let timeout = Duration::from_millis(Defaults::DISCORD_IO_TIMEOUT_MS);
        tokio::time::timeout(timeout, async {
            let mut header = [0u8; 8];
            self.stream.read_exact(&mut header).await?;
            let op = u32::from_le_bytes([header[0], header[1], header[2], header[3]]);
            let len = u32::from_le_bytes([header[4], header[5], header[6], header[7]]) as usize;
            if len > 1024 * 1024 {
                return Err(std::io::Error::new(
                    std::io::ErrorKind::InvalidData,
                    "Discord IPC frame exceeded maximum size",
                ));
            }
            let mut buf = vec![0u8; len];
            self.stream.read_exact(&mut buf).await?;
            let parsed = serde_json::from_slice::<Value>(&buf).unwrap_or(Value::Null);
            Ok((op, parsed))
        })
        .await
        .map_err(|_| AppError::Discord("Discord IPC read timed out".to_string()))?
        .map_err(|e| AppError::Discord(e.to_string()))
    }
}

pub fn build_set_activity_payload(activity: Option<Value>, nonce: String) -> Value {
    let mut args = Map::new();
    args.insert("pid".to_string(), json!(std::process::id()));
    if let Some(act) = activity {
        args.insert("activity".to_string(), act);
    }

    json!({
        "cmd": "SET_ACTIVITY",
        "args": Value::Object(args),
        "nonce": nonce,
    })
}

pub fn activity_to_json(activity: &DiscordActivity) -> Value {
    let mut map = Map::new();
    map.insert("details".to_string(), json!(activity.details));
    if let Some(ref url) = activity.details_url {
        map.insert("details_url".to_string(), json!(url));
    }
    map.insert("state".to_string(), json!(activity.state));
    map.insert("instance".to_string(), json!(activity.instance));
    map.insert("type".to_string(), json!(activity.activity_type));
    map.insert(
        "status_display_type".to_string(),
        json!(activity.status_display_type),
    );

    let mut assets = Map::new();
    assets.insert("large_image".to_string(), json!(activity.large_image_key));
    assets.insert("large_text".to_string(), json!(activity.large_image_text));
    if let Some(ref url) = activity.large_image_url {
        assets.insert("large_url".to_string(), json!(url));
    }
    assets.insert("small_image".to_string(), json!(activity.small_image_key));
    assets.insert("small_text".to_string(), json!(activity.small_image_text));
    if let Some(ref url) = activity.small_image_url {
        assets.insert("small_url".to_string(), json!(url));
    }
    map.insert("assets".to_string(), Value::Object(assets));

    if activity.start_timestamp.is_some() || activity.end_timestamp.is_some() {
        let mut timestamps = Map::new();
        if let Some(start) = activity.start_timestamp {
            timestamps.insert("start".to_string(), json!(start));
        }
        if let Some(end) = activity.end_timestamp {
            timestamps.insert("end".to_string(), json!(end));
        }
        map.insert("timestamps".to_string(), Value::Object(timestamps));
    }

    if !activity.buttons.is_empty() {
        let btns: Vec<Value> = activity
            .buttons
            .iter()
            .map(|b| json!({ "label": b.label, "url": b.url }))
            .collect();
        map.insert("buttons".to_string(), Value::Array(btns));
    }

    Value::Object(map)
}

#[cfg(windows)]
async fn open_discord_socket() -> AppResult<Box<dyn IpcStream>> {
    use tokio::net::windows::named_pipe::ClientOptions;

    for idx in 0..10 {
        let pipe_path = format!(r"\\.\pipe\discord-ipc-{idx}");
        match ClientOptions::new().open(&pipe_path) {
            Ok(client) => return Ok(Box::new(client)),
            Err(err) if err.raw_os_error() == Some(231) => {
                // ERROR_PIPE_BUSY: retry once briefly before scanning remaining pipes.
                tokio::time::sleep(Duration::from_millis(50)).await;
                if let Ok(client) = ClientOptions::new().open(&pipe_path) {
                    return Ok(Box::new(client));
                }
            }
            Err(_) => continue,
        }
    }

    Err(AppError::Discord("Discord not detected".to_string()))
}

#[cfg(unix)]
async fn open_discord_socket() -> AppResult<Box<dyn IpcStream>> {
    use std::path::PathBuf;
    use tokio::net::UnixStream;

    let mut search_dirs: Vec<PathBuf> = Vec::new();
    for var in ["XDG_RUNTIME_DIR", "TMPDIR", "TMP", "TEMP"] {
        if let Ok(val) = std::env::var(var) {
            if !val.is_empty() {
                search_dirs.push(PathBuf::from(val));
            }
        }
    }
    search_dirs.push(PathBuf::from("/tmp"));

    for base in &search_dirs {
        for sub in ["", "app/com.discordapp.Discord", "snap.discord"] {
            let dir = if sub.is_empty() {
                base.clone()
            } else {
                base.join(sub)
            };
            for idx in 0..10 {
                let path = dir.join(format!("discord-ipc-{idx}"));
                if let Ok(stream) = UnixStream::connect(&path).await {
                    return Ok(Box::new(stream));
                }
            }
        }
    }

    Err(AppError::Discord("Discord not detected".to_string()))
}
