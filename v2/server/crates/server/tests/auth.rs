mod common;

use jsonwebtoken::{Algorithm, EncodingKey, Header, encode};
use std::time::Duration;

use race_server::auth::{AuthUser, TokenVerifier};

#[tokio::test]
async fn accepts_valid_token() {
    let claims = common::verifier()
        .verify(&common::token_for("Pit@Team.com"))
        .await
        .unwrap();
    let user = AuthUser::from(claims);
    assert_eq!(user.email.as_deref(), Some("pit@team.com"));
    assert_eq!(user.display_name, "Test User");
}

#[tokio::test]
async fn rejects_wrong_issuer() {
    let mut c = common::claims("a@b.c");
    c["iss"] = "https://evil.test/realms/race".into();
    assert!(common::verifier().verify(&common::sign(&c)).await.is_err());
}

#[tokio::test]
async fn rejects_expired_token() {
    let mut c = common::claims("a@b.c");
    c["exp"] = (common::now() - 600).into();
    assert!(common::verifier().verify(&common::sign(&c)).await.is_err());
}

#[tokio::test]
async fn rejects_unknown_kid() {
    let c = common::claims("a@b.c");
    let mut header = Header::new(Algorithm::RS256);
    header.kid = Some("other".to_owned());
    // Signed with the real key but naming a kid we don't hold.
    let token = common::sign(&c);
    let (_, rest) = token.split_once('.').unwrap();
    let forged_header = {
        use base64::Engine;
        base64::engine::general_purpose::URL_SAFE_NO_PAD
            .encode(serde_json::to_vec(&header).unwrap())
    };
    assert!(
        common::verifier()
            .verify(&format!("{forged_header}.{rest}"))
            .await
            .is_err()
    );
}

#[tokio::test]
async fn rejects_hmac_token() {
    let mut header = Header::new(Algorithm::HS256);
    header.kid = Some(common::KID.to_owned());
    let token = encode(
        &header,
        &common::claims("a@b.c"),
        &EncodingKey::from_secret(b"secret").unwrap(),
    )
    .unwrap();
    assert!(common::verifier().verify(&token).await.is_err());
}

#[tokio::test]
async fn unverified_email_is_not_trusted() {
    let mut c = common::claims("a@b.c");
    c["email_verified"] = false.into();
    let user = AuthUser::from(common::verifier().verify(&common::sign(&c)).await.unwrap());
    assert_eq!(user.email, None);
}

#[tokio::test]
async fn missing_email_verified_is_not_trusted() {
    let mut c = common::claims("a@b.c");
    c.as_object_mut().unwrap().remove("email_verified");
    let user = AuthUser::from(common::verifier().verify(&common::sign(&c)).await.unwrap());
    assert_eq!(user.email, None);
}

#[tokio::test]
async fn rejects_id_token() {
    let mut c = common::claims("a@b.c");
    c["typ"] = "ID".into();
    assert!(common::verifier().verify(&common::sign(&c)).await.is_err());
}

#[tokio::test]
async fn rejects_token_for_other_client() {
    let mut c = common::claims("a@b.c");
    c["azp"] = "admin-cli".into();
    assert!(common::verifier().verify(&common::sign(&c)).await.is_err());
}

/// Serves the test JWKS on a local port and returns its URL.
async fn serve_jwks() -> String {
    let jwks = common::jwks();
    let app = axum::Router::new().route(
        "/certs",
        axum::routing::get(move || async move { axum::Json(jwks) }),
    );
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
    format!("http://{addr}/certs")
}

#[tokio::test]
async fn fetches_keys_from_jwks_on_first_use() {
    let verifier = TokenVerifier::with_jwks(common::policy(), serve_jwks().await, Duration::ZERO);
    let result = tokio::time::timeout(
        Duration::from_secs(5),
        verifier.verify(&common::token_for("a@b.c")),
    )
    .await;
    assert!(result.expect("verify must not hang").is_ok());
}

#[tokio::test]
async fn unknown_kid_after_refresh_does_not_hang() {
    let verifier = TokenVerifier::with_jwks(common::policy(), serve_jwks().await, Duration::ZERO);
    verifier.refresh().await.unwrap();

    let mut header = Header::new(Algorithm::RS256);
    header.kid = Some("rotated-away".to_owned());
    // The kid lookup happens before the signature check, so the signature can be junk.
    let b64 = |v: &[u8]| {
        use base64::Engine;
        base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(v)
    };
    let token = format!(
        "{}.{}.{}",
        b64(&serde_json::to_vec(&header).unwrap()),
        b64(&serde_json::to_vec(&common::claims("a@b.c")).unwrap()),
        b64(b"sig")
    );

    for _ in 0..3 {
        let result = tokio::time::timeout(Duration::from_secs(5), verifier.verify(&token)).await;
        assert!(result.expect("verify must not hang").is_err());
    }
    // A valid token still verifies afterwards.
    let ok = tokio::time::timeout(
        Duration::from_secs(5),
        verifier.verify(&common::token_for("a@b.c")),
    )
    .await;
    assert!(ok.expect("verify must not hang").is_ok());
}
