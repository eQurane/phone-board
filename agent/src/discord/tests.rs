use super::*;
use serde_json::{json, Value};
use tokio::io::{duplex, AsyncReadExt, AsyncWriteExt, DuplexStream};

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
    let panel = integration.panel();
    assert!(panel.get("clientId").is_none());
    assert!(panel["members"].as_array().unwrap().is_empty());
    for secret in ["dummy_access", "dummy_refresh", "dummy_secret"] {
        assert!(!snapshot.contains(secret));
        assert!(!panel.to_string().contains(secret));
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
        assert_eq!(
            change.action().rpc(),
            ("SET_VOICE_SETTINGS", json!({(action):false}))
        );
    }
    for invalid in [
        json!({"action":"leave","value":true,"revision":3}),
        json!({"action":"mute","value":1,"revision":3}),
        json!({"action":"mute","value":false}),
        json!({"action":"deaf","value":true,"revision":0,"target":"123"}),
        json!({"action":"volume","value":true,"revision":3}),
        json!({"action":"memberMute","value":true,"revision":3}),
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
        let identity = session::authenticate_token(&mut rpc, &token).await.unwrap();
        let mut voice = session::subscribe(&mut rpc, identity).await.unwrap();
        let before = voice.clone();
        let change = Change {
            action: Action::Mute,
            value: false,
            revision: 1,
        };
        voice.apply(&mut rpc, change.action()).await.unwrap();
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
            ("SUBSCRIBE", json!("VOICE_CONNECTION_STATUS"), json!({})),
            ("SET_VOICE_SETTINGS", Value::Null, json!({"mute":false})),
            (
                "GET_VOICE_SETTINGS",
                Value::Null,
                json!({"mute":false,"deaf":false}),
            ),
        ] {
            let request = read_request(&mut server).await;
            assert_eq!(request["cmd"], cmd);
            assert_eq!(request["evt"], evt);
            match cmd {
                "AUTHENTICATE" => {
                    assert_eq!(request["args"], json!({"access_token":"dummy_access"}))
                }
                "SET_VOICE_SETTINGS" => assert_eq!(request["args"], json!({"mute":false})),
                _ => assert_eq!(request["args"], json!({})),
            }
            send_frame(
                &mut server,
                json!({"cmd":cmd,"nonce":request["nonce"],"data":data}),
            )
            .await;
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

async fn read_request(server: &mut DuplexStream) -> Value {
    assert_eq!(server.read_u32_le().await.unwrap(), 1);
    let mut buf = vec![0; server.read_u32_le().await.unwrap() as usize];
    server.read_exact(&mut buf).await.unwrap();
    serde_json::from_slice(&buf).unwrap()
}

async fn send_frame(server: &mut DuplexStream, payload: Value) {
    let response = serde_json::to_vec(&payload).unwrap();
    server.write_u32_le(1).await.unwrap();
    server.write_u32_le(response.len() as u32).await.unwrap();
    server.write_all(&response).await.unwrap();
}

fn voice_channel(id: &str) -> Value {
    json!({
        "id": id, "guild_id": "30", "name": "Общий",
        "voice_states": [
            {"user": {"id":"10","username":"Owner","avatar":"private"},"mute":false,"volume":100},
            {"user": {"id":"11","username":"Guest","bot":true},"nick":"Гость","mute":false,
             "voice_state":{"self_mute":true,"deaf":false},"volume":130}
        ]
    })
}

fn widget_voice() -> Voice {
    let mut voice = Voice::default();
    voice.call.identity = state::Identity::from_user(&json!({"id":"10","username":"Owner"}));
    voice.update_channel(&voice_channel("20"), false);
    voice
}

#[test]
fn panel_snapshot_tracks_controls_separately_from_speech_and_latency() {
    let mut voice = widget_voice();
    let (mut integration, _) = Integration::new(&db());
    voice.volume = Some(150);
    integration.publish(voice.clone());
    let first = integration.snapshot.revision;

    let pings: Vec<_> = (0..24).collect();
    voice
        .call
        .dispatch("SPEAKING_START", &json!({"user_id": "11"}));
    voice.call.dispatch(
        "VOICE_CONNECTION_STATUS",
        &json!({
            "state":"VOICE_CONNECTED","last_ping":17,"average_ping":12.5,"pings":pings,
            "hostname":"private"
        }),
    );
    integration.publish(voice.clone());
    let panel = integration.panel();
    assert_eq!(panel["revision"], first);
    assert_eq!(panel["username"], "Owner");
    assert_eq!(panel["volume"], 150);
    assert!(panel["elapsed"].as_u64().is_some());
    assert_eq!(panel["members"][0]["self"], true);
    assert!(panel["members"][0].get("avatar").is_none());
    assert_eq!(
        panel["members"][1],
        json!({
            "id":"11","name":"Гость","self":false,"bot":true,"speaking":true,
            "mute":true,"deaf":false,"localMute":false,"volume":130
        })
    );
    assert_eq!(panel["ping"].as_f64(), Some(17.0));
    assert_eq!(panel["averagePing"].as_f64(), Some(12.5));
    assert_eq!(panel["pings"].as_array().unwrap().len(), 20);
    assert!(!panel.to_string().contains("private"));

    assert!(!voice.call.dispatch(
        "VOICE_STATE_DELETE",
        &json!({"channel_id":"21","user_id":"11"})
    ));
    voice.call.dispatch(
        "VOICE_STATE_UPDATE",
        &json!({"user_id":"11","mute":true,"volume":300}),
    );
    integration.publish(voice.clone());
    assert_eq!(integration.panel()["members"][1]["volume"], 200);
    assert_eq!(integration.panel()["members"][1]["localMute"], true);
    assert_eq!(integration.snapshot.revision, first + 1);
    voice
        .call
        .dispatch("VOICE_STATE_DELETE", &json!({"user_id":"11"}));
    integration.publish(voice.clone());
    assert_eq!(integration.snapshot.revision, first + 2);

    voice.update_channel(&voice_channel("21"), false);
    integration.publish(voice.clone());
    assert_eq!(integration.snapshot.revision, first + 3);
    let joined = voice.call.joined;
    voice.update_channel(&voice_channel("21"), false);
    integration.publish(voice);
    assert_eq!(integration.snapshot.revision, first + 3);
    assert_eq!(integration.snapshot.voice.call.joined, joined);
    assert_eq!(integration.panel()["members"][1]["speaking"], false);
    assert_eq!(integration.panel()["ping"], Value::Null);

    integration.set_status(Status::Unavailable);
    let panel = integration.panel();
    assert!(panel["members"].as_array().unwrap().is_empty());
    for key in [
        "channel",
        "mute",
        "deaf",
        "volume",
        "username",
        "elapsed",
        "ping",
        "averagePing",
    ] {
        assert!(panel[key].is_null());
    }
}

#[test]
fn widget_voice_requires_a_fresh_toggle_and_a_channel_to_leave() {
    let mut voice = widget_voice();
    voice.mute = Some(false);
    voice.deaf = Some(true);
    for (action, value, allowed) in [
        ("mute", 1, true),
        ("mute", 0, false),
        ("deaf", 0, true),
        ("deaf", 1, false),
        ("disconnect", 0, true),
    ] {
        let cmd = discord_panel::PanelCommand {
            session: 1,
            version: 1,
            card: "call".into(),
            button: Some("control".into()),
            revision: 7,
            action: action.into(),
            value,
            target: String::new(),
        };
        assert_eq!(voice.panel_action(&cmd).is_some(), allowed);
        assert!(Voice::default().panel_action(&cmd).is_none());
    }
}

#[test]
fn panel_limits_roster_and_requires_another_current_member() {
    let mut voice = widget_voice();
    let mut channel = voice_channel("20");
    let mut users: Vec<_> = (100..180)
        .map(|id| json!({"user":{"id":id.to_string(),"username":"Г".repeat(150)}}))
        .collect();
    users.push(json!({"user":{"id":"10","username":"Owner"}}));
    channel["voice_states"] = json!(users);
    voice.update_channel(&channel, false);
    let (mut integration, _) = Integration::new(&db());
    integration.publish(voice.clone());
    let panel = integration.panel();
    let members = panel["members"].as_array().unwrap();
    assert_eq!(members.len(), 64);
    assert_eq!(members[0]["id"], "10");
    assert_eq!(members[1]["name"].as_str().unwrap().chars().count(), 128);

    for (action, value, target, valid) in [
        ("mute", 1, "", true),
        ("mute", 2, "", false),
        ("deaf", 0, "100", false),
        ("volume", 200, "", true),
        ("volume", 201, "", false),
        ("disconnect", 0, "", true),
        ("disconnect", 1, "", false),
        ("memberMute", 0, "10", false),
        ("memberMute", 0, "100", true),
        ("memberMute", 0, "199", false),
        ("memberVolume", 151, "100", true),
        ("memberVolume", 201, "100", false),
        ("GET_VOICE_SETTINGS", 0, "", false),
    ] {
        let cmd = discord_panel::PanelCommand {
            button: None,
            session: 1,
            version: 1,
            revision: integration.snapshot.revision,
            card: "widget".into(),
            action: action.into(),
            value,
            target: target.into(),
        };
        assert_eq!(
            voice.panel_action(&cmd).is_some(),
            valid,
            "{action} {value} {target}"
        );
    }
}

#[tokio::test]
async fn scoped_subscriptions_follow_channel_and_tolerate_rejection() {
    let (client, mut server) = duplex(1024);
    let mut rpc = rpc::Rpc::new(client);
    let active = [
        "VOICE_STATE_CREATE",
        "VOICE_STATE_UPDATE",
        "VOICE_STATE_DELETE",
        "SPEAKING_START",
        "SPEAKING_STOP",
    ];
    let client_flow = async {
        let mut voice = widget_voice();
        let mut subscriptions = session::ChannelSubscriptions::default();
        subscriptions.update(&mut rpc, &mut voice).await.unwrap();
        assert_eq!(voice.call.guild.as_deref(), Some("Сервер"));
        voice.update_channel(&voice_channel("21"), false);
        subscriptions.update(&mut rpc, &mut voice).await.unwrap();
        let event = rpc.event().await.unwrap();
        assert_eq!(event["evt"], "SPEAKING_START");
        assert_eq!(event["data"]["user_id"], "11");
    };
    let server_flow =
        async {
            for (cmd, channel) in [
                ("SUBSCRIBE", "20"),
                ("UNSUBSCRIBE", "20"),
                ("SUBSCRIBE", "21"),
            ] {
                for topic in active {
                    if cmd == "UNSUBSCRIBE"
                        && matches!(topic, "VOICE_STATE_DELETE" | "SPEAKING_STOP")
                    {
                        continue;
                    }
                    let request = read_request(&mut server).await;
                    assert_eq!(request["cmd"], cmd);
                    assert_eq!(request["evt"], topic);
                    assert_eq!(request["args"]["channel_id"], channel);
                    if cmd == "SUBSCRIBE" && topic == "SPEAKING_STOP" {
                        // This client does not respond to an unsupported event.
                        continue;
                    }
                    if cmd == "SUBSCRIBE" && topic == "VOICE_STATE_DELETE" {
                        send_frame(&mut server, json!({
                        "cmd":cmd,"evt":"ERROR","nonce":request["nonce"],"data":{"code":4002}
                    })).await;
                        continue;
                    }
                    if cmd == "UNSUBSCRIBE" && topic == "SPEAKING_START" {
                        send_frame(
                            &mut server,
                            json!({
                                "cmd":"DISPATCH","evt":"SPEAKING_START","data":{"user_id":"10"}
                            }),
                        )
                        .await;
                    }
                    send_frame(
                        &mut server,
                        json!({"cmd":cmd,"nonce":request["nonce"],"data":{}}),
                    )
                    .await;
                }
                if cmd == "SUBSCRIBE" && channel == "20" {
                    let request = read_request(&mut server).await;
                    assert_eq!(request["cmd"], "GET_GUILD");
                    assert_eq!(request["args"], json!({"guild_id":"30"}));
                    send_frame(
                        &mut server,
                        json!({
                            "cmd":"GET_GUILD","nonce":request["nonce"],"data":{"name":"Сервер"}
                        }),
                    )
                    .await;
                }
            }
            send_frame(
                &mut server,
                json!({
                    "cmd":"DISPATCH","evt":"SPEAKING_START","data":{"user_id":"11"}
                }),
            )
            .await;
        };
    tokio::join!(client_flow, server_flow);
}

#[tokio::test]
async fn panel_actions_are_explicit_rpc_writes() {
    use state::PanelAction::*;
    let (client, mut server) = duplex(1024);
    let mut rpc = rpc::Rpc::new(client);
    let client_flow = async {
        let mut voice = widget_voice();
        let (mut integration, _) = Integration::new(&db());
        voice.apply(&mut rpc, Volume(155)).await.unwrap();
        voice
            .apply(&mut rpc, MemberVolume("11", 137))
            .await
            .unwrap();
        voice.apply(&mut rpc, MemberMute("11", true)).await.unwrap();
        integration.publish(voice.clone());
        assert_eq!(integration.panel()["volume"], 155);
        assert_eq!(integration.panel()["members"][1]["volume"], 137);
        assert_eq!(integration.panel()["members"][1]["localMute"], true);
        voice.apply(&mut rpc, Disconnect).await.unwrap();
        integration.publish(voice);
        assert_eq!(integration.panel()["channel"], Value::Null);
        assert_eq!(integration.panel()["elapsed"], Value::Null);
        assert_eq!(integration.panel()["members"], json!([]));
    };
    let server_flow = async {
        for (cmd, args, data) in [
            (
                "SET_VOICE_SETTINGS",
                json!({"output":{"volume":155}}),
                json!({"mute":false,"deaf":false,"output":{"volume":155}}),
            ),
            (
                "SET_USER_VOICE_SETTINGS",
                json!({"user_id":"11","volume":137}),
                json!({"volume":137}),
            ),
            (
                "SET_USER_VOICE_SETTINGS",
                json!({"user_id":"11","mute":true}),
                json!({"mute":true}),
            ),
            (
                "SELECT_VOICE_CHANNEL",
                json!({"channel_id":null}),
                Value::Null,
            ),
        ] {
            let request = read_request(&mut server).await;
            assert_eq!(request["cmd"], cmd);
            assert_eq!(request["args"], args);
            send_frame(
                &mut server,
                json!({"cmd":cmd,"nonce":request["nonce"],"data":data}),
            )
            .await;
        }
    };
    tokio::join!(client_flow, server_flow);
}
