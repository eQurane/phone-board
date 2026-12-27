use std::time::{Duration, SystemTime, UNIX_EPOCH};

use reqwest::{redirect::Policy, Client, StatusCode};
use serde::{Deserialize, Serialize};

const TOKEN_URL: &str = "https://discord.com/api/v10/oauth2/token";
const REDIRECT_URI: &str = "http://127.0.0.1";
const REQUEST_TIMEOUT: Duration = Duration::from_secs(10);

#[derive(Clone, Deserialize, Serialize)]
pub(super) struct Token {
    pub access_token: String,
    pub refresh_token: String,
    pub expires_at: u64,
}

#[derive(Debug, PartialEq, Eq)]
pub(super) enum Error {
    Denied,
    Unavailable,
}

#[derive(Deserialize)]
struct TokenResponse {
    access_token: String,
    refresh_token: Option<String>,
    expires_in: u64,
}

impl TokenResponse {
    fn into_token(self, requested_at: u64, previous_refresh: Option<&str>) -> Result<Token, Error> {
        if self.access_token.trim().is_empty() || self.expires_in == 0 {
            return Err(Error::Unavailable);
        }

        let refresh_token = self
            .refresh_token
            .filter(|token| !token.trim().is_empty())
            .or_else(|| {
                previous_refresh
                    .filter(|token| !token.trim().is_empty())
                    .map(str::to_owned)
            })
            .ok_or(Error::Unavailable)?;
        let expires_at = requested_at
            .checked_add(self.expires_in)
            .ok_or(Error::Unavailable)?;

        Ok(Token {
            access_token: self.access_token,
            refresh_token,
            expires_at,
        })
    }
}

fn token_error(status: StatusCode) -> Error {
    match status {
        StatusCode::BAD_REQUEST | StatusCode::UNAUTHORIZED | StatusCode::FORBIDDEN => Error::Denied,
        _ => Error::Unavailable,
    }
}

pub(super) async fn exchange(
    client_id: &str,
    client_secret: &str,
    code: &str,
) -> Result<Token, Error> {
    request_token(
        client_id,
        client_secret,
        &[
            ("grant_type", "authorization_code"),
            ("code", code),
            ("redirect_uri", REDIRECT_URI),
        ],
        None,
    )
    .await
}

pub(super) async fn refresh(
    client_id: &str,
    client_secret: &str,
    token: &Token,
) -> Result<Token, Error> {
    request_token(
        client_id,
        client_secret,
        &[
            ("grant_type", "refresh_token"),
            ("refresh_token", &token.refresh_token),
        ],
        Some(&token.refresh_token),
    )
    .await
}

async fn request_token(
    client_id: &str,
    client_secret: &str,
    form: &[(&str, &str)],
    previous_refresh: Option<&str>,
) -> Result<Token, Error> {
    let client = Client::builder()
        .https_only(true)
        .redirect(Policy::none())
        .timeout(REQUEST_TIMEOUT)
        .build()
        .map_err(|_| Error::Unavailable)?;
    let requested_at = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_err(|_| Error::Unavailable)?
        .as_secs();
    let response = client
        .post(TOKEN_URL)
        .basic_auth(client_id, Some(client_secret))
        .form(form)
        .send()
        .await
        .map_err(|_| Error::Unavailable)?;

    let status = response.status();
    if !status.is_success() {
        return Err(token_error(status));
    }

    response
        .json::<TokenResponse>()
        .await
        .map_err(|_| Error::Unavailable)?
        .into_token(requested_at, previous_refresh)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn refresh_retains_previous_token_when_omitted() {
        let response: TokenResponse =
            serde_json::from_str(r#"{"access_token":"next","expires_in":60}"#).unwrap();
        let token = response.into_token(100, Some("previous")).unwrap();

        assert_eq!(token.access_token, "next");
        assert_eq!(token.refresh_token, "previous");
        assert_eq!(token.expires_at, 160);
    }

    #[test]
    fn refresh_uses_rotated_token_when_present() {
        let response: TokenResponse = serde_json::from_str(
            r#"{"access_token":"next","refresh_token":"rotated","expires_in":60}"#,
        )
        .unwrap();

        assert_eq!(
            response
                .into_token(100, Some("previous"))
                .unwrap()
                .refresh_token,
            "rotated"
        );
    }

    #[test]
    fn code_exchange_requires_a_refresh_token() {
        let response: TokenResponse =
            serde_json::from_str(r#"{"access_token":"next","expires_in":60}"#).unwrap();

        assert!(matches!(
            response.into_token(100, None),
            Err(Error::Unavailable)
        ));
    }

    #[test]
    fn rejection_and_unavailability_are_distinct() {
        for status in [
            StatusCode::BAD_REQUEST,
            StatusCode::UNAUTHORIZED,
            StatusCode::FORBIDDEN,
        ] {
            assert_eq!(token_error(status), Error::Denied);
        }
        for status in [
            StatusCode::FOUND,
            StatusCode::TOO_MANY_REQUESTS,
            StatusCode::SERVICE_UNAVAILABLE,
        ] {
            assert_eq!(token_error(status), Error::Unavailable);
        }
    }
}
