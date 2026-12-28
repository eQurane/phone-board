use std::{collections::VecDeque, error::Error, fmt, time::Duration};

use anyhow::{anyhow, bail, ensure, Context, Result};
use serde_json::{json, Value};
use tokio::{
    io::{AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt},
    net::windows::named_pipe::{ClientOptions, NamedPipeClient},
    time::timeout,
};

const HANDSHAKE: u32 = 0;
const FRAME: u32 = 1;
const CLOSE: u32 = 2;
const PING: u32 = 3;
const PONG: u32 = 4;

const MAX_FRAME_BYTES: usize = 256 * 1024;
const MAX_QUEUED_EVENTS: usize = 32;
const HANDSHAKE_TIMEOUT: Duration = Duration::from_secs(3);
const WRITE_TIMEOUT: Duration = Duration::from_secs(4);
const COMMAND_TIMEOUT: Duration = Duration::from_secs(6);
const OPTIONAL_TIMEOUT: Duration = Duration::from_millis(350);
const AUTHORIZE_TIMEOUT: Duration = Duration::from_secs(120);

#[derive(Debug)]
pub(super) struct Rejected {
    pub(super) code: Option<i64>,
}

impl Rejected {
    fn from_message(message: &Value) -> Self {
        Self {
            code: message["data"]["code"].as_i64(),
        }
    }
}

impl fmt::Display for Rejected {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(formatter, "Discord RPC rejected the request")?;
        if let Some(code) = self.code {
            write!(formatter, " (code {code})")?;
        }
        Ok(())
    }
}

impl Error for Rejected {}

pub(super) struct Rpc<S = NamedPipeClient> {
    stream: S,
    // Keep progress on the connection so dropping event() leaves a resumable frame.
    reader: FrameReader,
    outbound: Vec<u8>,
    written: usize,
    events: VecDeque<Value>,
    next_nonce: u64,
}

impl Rpc {
    pub(super) async fn connect(client_id: &str) -> Result<Self> {
        let mut last_error = anyhow!("Discord desktop RPC pipe is unavailable");
        for slot in 0..10 {
            let path = format!(r"\\.\pipe\discord-ipc-{slot}");
            let Ok(stream) = ClientOptions::new().open(path) else {
                continue;
            };

            let mut rpc = Self::new(stream);
            last_error = match timeout(HANDSHAKE_TIMEOUT, rpc.handshake(client_id)).await {
                Ok(Ok(())) => return Ok(rpc),
                Ok(Err(error)) if error.is::<Rejected>() => return Err(error),
                Ok(Err(error)) => error,
                Err(_) => anyhow!("Discord RPC handshake timed out"),
            };
        }
        Err(last_error)
    }
}

impl<S: AsyncRead + AsyncWrite + Unpin> Rpc<S> {
    pub(super) fn new(stream: S) -> Self {
        Self {
            stream,
            reader: FrameReader::default(),
            outbound: Vec::new(),
            written: 0,
            events: VecDeque::new(),
            next_nonce: 0,
        }
    }

    async fn handshake(&mut self, client_id: &str) -> Result<()> {
        self.send(HANDSHAKE, &json!({"v": 1, "client_id": client_id}))
            .await?;
        let response = self.receive().await?;
        if response["evt"] == "ERROR" {
            return Err(Rejected::from_message(&response).into());
        }
        ensure!(
            response["cmd"] == "DISPATCH" && response["evt"] == "READY",
            "Discord RPC did not send READY"
        );
        Ok(())
    }

    pub(super) async fn call(
        &mut self,
        cmd: &str,
        args: Value,
        evt: Option<&str>,
    ) -> Result<Value> {
        let deadline = if cmd == "AUTHORIZE" {
            AUTHORIZE_TIMEOUT
        } else {
            COMMAND_TIMEOUT
        };
        timeout(deadline, self.command(cmd, args, evt))
            .await
            .context("Discord RPC command timed out")?
    }

    pub(super) async fn optional(
        &mut self,
        cmd: &str,
        args: Value,
        evt: Option<&str>,
    ) -> Result<Option<Value>> {
        match timeout(OPTIONAL_TIMEOUT, self.command(cmd, args, evt)).await {
            Ok(Ok(value)) => Ok(Some(value)),
            Ok(Err(error)) if !error.is::<Rejected>() => Err(error),
            _ => Ok(None),
        }
    }

    pub(super) fn discard_events(&mut self, topics: &[&str]) {
        self.events.retain(|event| {
            !event["evt"]
                .as_str()
                .is_some_and(|topic| topics.contains(&topic))
        });
    }

    async fn command(&mut self, cmd: &str, args: Value, evt: Option<&str>) -> Result<Value> {
        let nonce = self.next_nonce.to_string();
        self.next_nonce = self.next_nonce.wrapping_add(1);
        let mut request = json!({"cmd": cmd, "args": args, "nonce": nonce});
        if let Some(evt) = evt {
            request["evt"] = Value::String(evt.to_owned());
        }
        self.send(FRAME, &request).await?;

        loop {
            let mut response = self.receive().await?;
            if response["nonce"].as_str() == Some(nonce.as_str()) {
                if response["evt"] == "ERROR" {
                    return Err(Rejected::from_message(&response).into());
                }
                ensure!(
                    response["cmd"] == cmd,
                    "Discord RPC replied to the wrong command"
                );
                return Ok(response.get_mut("data").map_or(Value::Null, Value::take));
            }
            if response["cmd"] == "DISPATCH" {
                ensure!(
                    self.events.len() < MAX_QUEUED_EVENTS,
                    "Discord RPC event queue is full"
                );
                self.events.push_back(response);
            }
        }
    }

    pub(super) async fn event(&mut self) -> Result<Value> {
        loop {
            let response = match self.events.pop_front() {
                Some(event) => event,
                None => self.receive().await?,
            };
            if response["cmd"] == "DISPATCH" {
                if response["evt"] == "ERROR" {
                    return Err(Rejected::from_message(&response).into());
                }
                return Ok(response);
            }
        }
    }

    async fn receive(&mut self) -> Result<Value> {
        loop {
            self.write_pending().await?;
            let (opcode, payload) = self.reader.receive(&mut self.stream).await?;
            match opcode {
                FRAME => {
                    let value: Value = serde_json::from_slice(&payload)
                        .map_err(|_| anyhow!("Discord RPC sent invalid JSON"))?;
                    ensure!(value.is_object(), "Discord RPC sent a non-object frame");
                    return Ok(value);
                }
                CLOSE => {
                    let code = serde_json::from_slice::<Value>(&payload)
                        .ok()
                        .and_then(|message| message["code"].as_i64());
                    // Invalid client IDs use 4000 in CLOSE and 4007 in an ERROR event.
                    if matches!(code, Some(4000 | 4007)) {
                        return Err(Rejected { code }.into());
                    }
                    bail!("Discord RPC closed the connection");
                }
                PING => self.prepare(PONG, &payload)?,
                PONG => (),
                _ => bail!("Discord RPC sent an unknown opcode"),
            }
        }
    }

    async fn send(&mut self, opcode: u32, message: &Value) -> Result<()> {
        self.write_pending().await?;
        let payload = serde_json::to_vec(message)
            .map_err(|_| anyhow!("Could not encode Discord RPC request"))?;
        self.prepare(opcode, &payload)?;
        self.write_pending().await
    }

    fn prepare(&mut self, opcode: u32, payload: &[u8]) -> Result<()> {
        debug_assert!(self.outbound.is_empty());
        ensure!(
            payload.len() <= MAX_FRAME_BYTES,
            "Discord RPC frame is too large"
        );
        self.outbound.extend_from_slice(&opcode.to_le_bytes());
        self.outbound
            .extend_from_slice(&(payload.len() as u32).to_le_bytes());
        self.outbound.extend_from_slice(payload);
        Ok(())
    }

    async fn write_pending(&mut self) -> Result<()> {
        if self.outbound.is_empty() {
            return Ok(());
        }
        timeout(WRITE_TIMEOUT, async {
            while self.written < self.outbound.len() {
                let count = self
                    .stream
                    .write(&self.outbound[self.written..])
                    .await
                    .context("Could not write Discord RPC frame")?;
                ensure!(count > 0, "Discord RPC stream closed while writing");
                self.written += count;
            }
            Ok::<_, anyhow::Error>(())
        })
        .await
        .context("Discord RPC write timed out")??;
        self.outbound.clear();
        self.written = 0;
        Ok(())
    }
}

#[derive(Default)]
struct FrameReader {
    header: [u8; 8],
    header_read: usize,
    payload: Vec<u8>,
    payload_read: usize,
}

impl FrameReader {
    async fn receive(&mut self, stream: &mut (impl AsyncRead + Unpin)) -> Result<(u32, Vec<u8>)> {
        read_part(stream, &mut self.header, &mut self.header_read).await?;
        let opcode = u32::from_le_bytes(self.header[..4].try_into().unwrap());
        let size = u32::from_le_bytes(self.header[4..].try_into().unwrap()) as usize;
        ensure!(size <= MAX_FRAME_BYTES, "Discord RPC frame is too large");
        self.payload.resize(size, 0);
        read_part(stream, &mut self.payload, &mut self.payload_read).await?;
        self.header_read = 0;
        self.payload_read = 0;
        Ok((opcode, std::mem::take(&mut self.payload)))
    }
}

async fn read_part(
    stream: &mut (impl AsyncRead + Unpin),
    bytes: &mut [u8],
    position: &mut usize,
) -> Result<()> {
    while *position < bytes.len() {
        let count = stream
            .read(&mut bytes[*position..])
            .await
            .context("Could not read Discord RPC frame")?;
        ensure!(count > 0, "Discord RPC stream closed while reading");
        *position += count;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use std::{
        future::{poll_fn, Future},
        task::Poll,
    };

    use tokio::io::{duplex, DuplexStream};

    use super::*;

    fn frame(opcode: u32, payload: &[u8]) -> Vec<u8> {
        [
            opcode.to_le_bytes().as_slice(),
            &(payload.len() as u32).to_le_bytes(),
            payload,
        ]
        .concat()
    }

    async fn read_frame(stream: &mut DuplexStream) -> (u32, Vec<u8>) {
        FrameReader::default().receive(stream).await.unwrap()
    }

    async fn read_json(stream: &mut DuplexStream, expected_opcode: u32) -> Value {
        let (opcode, payload) = read_frame(stream).await;
        assert_eq!(opcode, expected_opcode);
        serde_json::from_slice(&payload).unwrap()
    }

    async fn reply(stream: &mut DuplexStream, value: &Value) {
        let payload = serde_json::to_vec(value).unwrap();
        stream.write_all(&frame(FRAME, &payload)).await.unwrap();
    }

    #[tokio::test]
    async fn handshake_and_call_preserve_dispatch_order() {
        let (client, mut server) = duplex(1024);
        let mut rpc = Rpc::new(client);
        let first = json!({"cmd": "DISPATCH", "evt": "VOICE_STATE_UPDATE", "data": {"user": 1}});
        let second = json!({"cmd": "DISPATCH", "evt": "VOICE_STATE_UPDATE", "data": {"user": 2}});
        tokio::join!(
            async {
                rpc.handshake("app-id").await.unwrap();
                let result = rpc
                    .call(
                        "SUBSCRIBE",
                        json!({"channel_id": "10"}),
                        Some("VOICE_STATE_UPDATE"),
                    )
                    .await
                    .unwrap();
                assert_eq!(result, json!({"subscribed": true}));
                assert_eq!(rpc.event().await.unwrap(), first);
                assert_eq!(rpc.event().await.unwrap(), second);
            },
            async {
                assert_eq!(
                    read_json(&mut server, HANDSHAKE).await,
                    json!({"v": 1, "client_id": "app-id"})
                );
                server.write_all(&frame(PING, b"\x00\xff")).await.unwrap();
                assert_eq!(read_frame(&mut server).await, (PONG, vec![0, 255]));
                reply(&mut server, &json!({"cmd": "DISPATCH", "evt": "READY"})).await;

                let request = read_json(&mut server, FRAME).await;
                assert_eq!(request["cmd"], "SUBSCRIBE");
                assert_eq!(request["evt"], "VOICE_STATE_UPDATE");
                assert_eq!(request["args"], json!({"channel_id": "10"}));
                reply(&mut server, &first).await;
                reply(
                    &mut server,
                    &json!({"cmd": "SUBSCRIBE", "nonce": "old", "data": {"subscribed": false}}),
                )
                .await;
                reply(&mut server, &second).await;
                reply(&mut server, &json!({"cmd": "SUBSCRIBE", "nonce": request["nonce"], "data": {"subscribed": true}})).await;
            },
        );
    }

    async fn cancel_pending_event(rpc: &mut Rpc<DuplexStream>) {
        let mut event = std::pin::pin!(rpc.event());
        let result = poll_fn(|context| Poll::Ready(event.as_mut().poll(context))).await;
        assert!(result.is_pending());
    }

    #[tokio::test]
    async fn event_cancellation_preserves_partial_frame_and_pong() {
        let (client, mut server) = duplex(16);
        let mut rpc = Rpc::new(client);
        let payload = b"response payload";
        let ping = frame(PING, payload);

        server.write_all(&ping[..3]).await.unwrap();
        cancel_pending_event(&mut rpc).await;
        assert_eq!(rpc.reader.header_read, 3);

        server.write_all(&ping[3..13]).await.unwrap();
        cancel_pending_event(&mut rpc).await;
        assert_eq!(rpc.reader.payload_read, 5);

        server.write_all(&ping[13..]).await.unwrap();
        cancel_pending_event(&mut rpc).await;
        assert_eq!(rpc.written, 16);

        let event = json!({"cmd": "DISPATCH", "evt": "VOICE_STATE_UPDATE", "data": {"user": 1}});
        let (received, ()) = tokio::join!(rpc.event(), async {
            assert_eq!(read_frame(&mut server).await, (PONG, payload.to_vec()));
            reply(&mut server, &event).await;
        });
        assert_eq!(received.unwrap(), event);
    }

    #[tokio::test]
    async fn command_rejection_does_not_expose_payload() {
        let (client, mut server) = duplex(1024);
        let mut rpc = Rpc::new(client);
        let (result, ()) = tokio::join!(
            rpc.call("AUTHENTICATE", json!({"access_token": "secret"}), None),
            async {
                let request = read_json(&mut server, FRAME).await;
                assert!(request.get("evt").is_none());
                reply(
                    &mut server,
                    &json!({
                        "cmd": "AUTHENTICATE",
                        "evt": "ERROR",
                        "nonce": request["nonce"],
                        "data": {"code": 4006, "message": "secret"},
                    }),
                )
                .await;
            }
        );

        let error = result.unwrap_err();
        assert_eq!(error.downcast_ref::<Rejected>().unwrap().code, Some(4006));
        assert!(!format!("{error:?}").contains("secret"));

        server.write_all(&frame(CLOSE, b"secret")).await.unwrap();
        assert_eq!(
            rpc.event().await.unwrap_err().to_string(),
            "Discord RPC closed the connection"
        );
    }

    #[tokio::test]
    async fn handshake_rejects_an_invalid_client_id_close() {
        for code in [4000, 4007] {
            let (client, mut server) = duplex(1024);
            let mut rpc = Rpc::new(client);
            let (result, ()) = tokio::join!(rpc.handshake("app-id"), async {
                read_json(&mut server, HANDSHAKE).await;
                let payload =
                    serde_json::to_vec(&json!({"code": code, "message": "app-id"})).unwrap();
                server.write_all(&frame(CLOSE, &payload)).await.unwrap();
            });
            let error = result.unwrap_err();
            assert_eq!(error.downcast_ref::<Rejected>().unwrap().code, Some(code));
            assert!(!format!("{error:?}").contains("app-id"));
        }
    }

    #[tokio::test]
    async fn oversized_frame_is_rejected_from_its_header() {
        let (client, mut server) = duplex(16);
        let mut rpc = Rpc::new(client);
        let length = MAX_FRAME_BYTES as u32 + 1;
        let header = [FRAME.to_le_bytes(), length.to_le_bytes()].concat();
        server.write_all(&header).await.unwrap();
        assert_eq!(
            rpc.event().await.unwrap_err().to_string(),
            "Discord RPC frame is too large"
        );
    }

    #[tokio::test]
    async fn event_queue_reports_overflow() {
        let (client, mut server) = duplex(4096);
        let mut rpc = Rpc::new(client);
        let (result, ()) = tokio::join!(rpc.call("GET_CHANNEL", json!({}), None), async {
            read_json(&mut server, FRAME).await;
            for user in 0..=MAX_QUEUED_EVENTS {
                reply(&mut server, &json!({"cmd": "DISPATCH", "evt": "VOICE_STATE_UPDATE", "data": {"user": user}})).await;
            }
        });
        assert_eq!(
            result.unwrap_err().to_string(),
            "Discord RPC event queue is full"
        );
        assert_eq!(rpc.events.len(), MAX_QUEUED_EVENTS);
        assert_eq!(rpc.event().await.unwrap()["data"]["user"], 0);
    }
}
