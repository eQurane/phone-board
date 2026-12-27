use super::*;
use serde_json::{json, Value};
use tokio::io::{duplex, AsyncReadExt, AsyncWriteExt};

fn db() -> Connection {
    let db = Connection::open_in_memory().unwrap();
    db.execute_batch("CREATE TABLE kv(name TEXT PRIMARY KEY, data BLOB NOT NULL)")
        .unwrap();
    db
}

const ID: &str = "123456789012345678";

#[test]
fn profile_round_trip_keeps_secrets_out_of_snapshot_and_plaintext() {
    let db = db();
    let mut config =
        credentials(json!({"clientId": ID, "clientSecret":"dummy_secret"}), &db).unwrap();
    config.token = Some(oauth::Token {
        access_token: "dummy_access".into(),
        refresh_token: "dummy_refresh".into(),
        expires_at: 123,
    });
    save(&db, &config).unwrap();
    let stored: Vec<u8> = db
        .query_row("SELECT data FROM kv", [], |row| row.get(0))
        .unwrap();
    let (mut integration, observer) = Integration::new(&db);
    let snapshot = serde_json::to_string(&integration.snapshot).unwrap();
    for secret in ["dummy_access", "dummy_refresh", "dummy_secret"] {
        assert!(!snapshot.contains(secret));
        assert!(!stored.windows(secret.len()).any(|w| w == secret.as_bytes()));
    }
    assert_eq!(
        load(&db).unwrap().unwrap().token.unwrap().refresh_token,
        "dummy_refresh"
    );
    let retry = credentials(json!({}), &db).unwrap();
    assert_eq!(retry.client_secret, "dummy_secret");
    assert!(retry.token.is_none());
    let _ = integration.restart(None);
    assert!(observer.has_changed().unwrap());
    assert_eq!(integration.snapshot.status, Status::Disabled);
    assert!(integration.snapshot.client_id.is_none());
}

#[test]
fn accepts_only_known_settings_and_explicit_voice_actions() {
    let db = db();
    for invalid in [
        json!({}),
        json!({"clientId":"abc","clientSecret":"test"}),
        json!({"clientId":ID,"clientSecret":""}),
        json!({"clientId": ID,"clientSecret":"test","token":"oops"}),
    ] {
        assert!(credentials(invalid, &db).is_err());
    }
    for action in ["mute", "deaf"] {
        let change: Change =
            serde_json::from_value(json!({"action":action,"value":false,"revision":3})).unwrap();
        assert_eq!(change.args(), json!({(action):false}));
    }
    for invalid in [
        json!({"action":"leave","value":true,"revision":3}),
        json!({"action":"mute","value":1,"revision":3}),
        json!({"action":"mute","value":false}),
        json!({"action":"deaf","value":true,"revision":0,"target":"123"}),
    ] {
        assert!(serde_json::from_value::<Change>(invalid).is_err());
    }
}

#[tokio::test]
async fn subscriptions_and_snapshot_are_independent_of_widgets() {
    let (client, mut server) = duplex(1024);
    let mut rpc = rpc::Rpc::new(client);
    let client_flow = async {
        let token = oauth::Token {
            access_token: "dummy_access".into(),
            refresh_token: "dummy_refresh".into(),
            expires_at: 123,
        };
        session::authenticate_token(&mut rpc, &token).await.unwrap();
        let mut voice = session::subscribe(&mut rpc).await.unwrap();
        let before = voice.clone();
        let change = Change {
            action: Action::Mute,
            value: false,
            revision: 1,
        };
        voice.apply(&mut rpc, change).await.unwrap();
        (before, voice)
    };
    let ((voice, updated), ()) = tokio::join!(client_flow, async {
        for (cmd, evt, data) in [
            (
                "AUTHENTICATE",
                Value::Null,
                json!({"user":{"id":"private"}}),
            ),
            ("SUBSCRIBE", json!("VOICE_SETTINGS_UPDATE"), json!({})),
            ("SUBSCRIBE", json!("VOICE_CHANNEL_SELECT"), json!({})),
            (
                "GET_VOICE_SETTINGS",
                Value::Null,
                json!({"mute":true,"deaf":false,"input":{"device_id":"private"}}),
            ),
            (
                "GET_SELECTED_VOICE_CHANNEL",
                Value::Null,
                json!({"name":"Общий","voice_states":[{"user":"private"}]}),
            ),
            ("SET_VOICE_SETTINGS", Value::Null, json!({"mute":false})),
            (
                "GET_VOICE_SETTINGS",
                Value::Null,
                json!({"mute":false,"deaf":false}),
            ),
        ] {
            assert_eq!(server.read_u32_le().await.unwrap(), 1);
            let mut buf = vec![0; server.read_u32_le().await.unwrap() as usize];
            server.read_exact(&mut buf).await.unwrap();
            let request: Value = serde_json::from_slice(&buf).unwrap();
            assert_eq!(request["cmd"], cmd);
            assert_eq!(request["evt"], evt);
            match cmd {
                "AUTHENTICATE" => {
                    assert_eq!(request["args"], json!({"access_token":"dummy_access"}))
                }
                "SET_VOICE_SETTINGS" => assert_eq!(request["args"], json!({"mute":false})),
                _ => assert_eq!(request["args"], json!({})),
            }
            let response =
                serde_json::to_vec(&json!({"cmd":cmd,"nonce":request["nonce"],"data":data}))
                    .unwrap();
            server.write_u32_le(1).await.unwrap();
            server.write_u32_le(response.len() as u32).await.unwrap();
            server.write_all(&response).await.unwrap();
        }
    });
    let (mut integration, _) = Integration::new(&db());
    integration.publish(voice.clone());
    let first = integration.snapshot.revision;
    integration.publish(voice.clone());
    assert_eq!(integration.snapshot.revision, first);
    assert_eq!(
        serde_json::to_value(&voice).unwrap(),
        json!({"mute":true,"deaf":false,"channel":"Общий"})
    );
    assert_eq!(updated.mute, Some(false));
    assert_eq!(updated.channel, voice.channel);
    integration.publish(updated);
    assert!(integration.snapshot.revision > first);
    integration.set_status(Status::Waiting);
    assert!(integration.snapshot.voice.mute.is_none());
    assert!(integration.snapshot.voice.channel.is_none());
}
