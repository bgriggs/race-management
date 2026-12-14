#![allow(dead_code)]

use std::collections::HashMap;
use std::sync::{Arc, OnceLock};

use base64::Engine;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use jsonwebtoken::{Algorithm, DecodingKey, EncodingKey, Header, encode};
use race_server::auth::{TokenPolicy, TokenVerifier};
use rsa::pkcs8::EncodePrivateKey;
use rsa::traits::PublicKeyParts;
use rsa::{PrivateKey, PublicKey};
use serde_json::{Value, json};

pub const ISSUER: &str = "https://auth.test/realms/race";
pub const KID: &str = "test-key";
pub const CLIENT: &str = "race-ui";

struct TestKey {
    encoding: EncodingKey,
    decoding: DecodingKey,
    n: String,
    e: String,
}

/// One RSA key per test binary; generating keys is slow.
fn key() -> &'static TestKey {
    static KEY: OnceLock<TestKey> = OnceLock::new();
    KEY.get_or_init(|| {
        let mut rng = rand::rng();
        let private = PrivateKey::new(&mut rng, 2048).expect("generate RSA key");
        let public = PublicKey::from(&private);
        let pem = private
            .to_pkcs8_pem(Default::default())
            .expect("encode PEM");
        let n = URL_SAFE_NO_PAD.encode(public.n().to_be_bytes());
        let e = URL_SAFE_NO_PAD.encode(public.e().to_be_bytes());
        TestKey {
            encoding: EncodingKey::from_rsa_pem(pem.as_bytes()).expect("encoding key"),
            decoding: DecodingKey::from_rsa_components(&n, &e).expect("decoding key"),
            n,
            e,
        }
    })
}

pub fn policy() -> TokenPolicy {
    TokenPolicy {
        issuer: ISSUER.to_owned(),
        audience: None,
        allowed_clients: vec![CLIENT.to_owned()],
    }
}

pub fn verifier() -> Arc<TokenVerifier> {
    let keys = HashMap::from([(KID.to_owned(), key().decoding.clone())]);
    TokenVerifier::with_static_keys(policy(), keys)
}

/// The test key as a JWKS document, the way Keycloak publishes it.
pub fn jwks() -> Value {
    json!({ "keys": [{ "kty": "RSA", "kid": KID, "use": "sig", "alg": "RS256", "n": key().n, "e": key().e }] })
}

pub fn now() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap()
        .as_secs() as i64
}

/// Claims for a valid token for `email`. Tests tweak fields before signing.
pub fn claims(email: &str) -> Value {
    json!({
        "iss": ISSUER,
        "sub": format!("sub-{email}"),
        "typ": "Bearer",
        "azp": CLIENT,
        "email": email,
        "email_verified": true,
        "name": "Test User",
        "iat": now(),
        "exp": now() + 300,
    })
}

pub fn sign(claims: &Value) -> String {
    let mut header = Header::new(Algorithm::RS256);
    header.kid = Some(KID.to_owned());
    encode(&header, claims, &key().encoding).expect("sign token")
}

pub fn token_for(email: &str) -> String {
    sign(&claims(email))
}

/// A token for `email` from a different Keycloak account (different `sub`).
pub fn token_for_subject(email: &str, sub: &str) -> String {
    let mut c = claims(email);
    c["sub"] = sub.into();
    sign(&c)
}
