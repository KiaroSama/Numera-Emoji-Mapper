//! One pooled provider GET transport with explicit retry policy and bounded response bodies.
use reqwest::blocking::Client;
use reqwest::header::HeaderMap;
use std::io::Read;
use std::time::Duration;

pub fn page_delay(raw: &str) -> Result<Duration, String> {
    let seconds = raw
        .trim_matches(crate::emoji_ids::whitespace)
        .parse::<f64>()
        .ok()
        .filter(|value| value.is_finite())
        .map(|value| value.max(0.0))
        .unwrap_or(2.0);
    Duration::try_from_secs_f64(seconds)
        .map_err(|_| "COIN_PAGE_DELAY exceeds native duration range".into())
}

pub struct Reply {
    pub status: u16,
    pub retry_after: Option<String>,
    pub bytes: Vec<u8>,
}

pub struct Retry {
    pub attempts: u32,
    pub backoff: f64,
    pub max_backoff: f64,
    pub stop_on: Vec<u16>,
}
impl Default for Retry {
    fn default() -> Self {
        Self {
            attempts: 4,
            backoff: 4.0,
            max_backoff: 20.0,
            stop_on: Vec::new(),
        }
    }
}
#[cfg(test)]
#[test]
fn invalid_retry_after_uses_backoff() {
    for header in ["-1", "-inf", "inf", "NaN"] {
        assert_eq!(
            Retry::default().wait(2, Some(header)).unwrap(),
            Duration::from_secs(8)
        );
    }
}

impl Retry {
    pub fn wait(&self, attempt: u32, header: Option<&str>) -> Result<Duration, String> {
        let fallback = (self.backoff * f64::from(attempt)).min(self.max_backoff);
        let seconds = header
            .and_then(|value| value.trim().parse::<f64>().ok())
            .filter(|value| value.is_finite() && *value > 0.0)
            .map(|value| value.min(60.0))
            .unwrap_or(fallback);
        if !seconds.is_finite() || seconds < 0.0 {
            return Err("provider retry wait must be finite and nonnegative".into());
        }
        Duration::try_from_secs_f64(seconds)
            .map_err(|_| "provider retry wait exceeds native duration range".into())
    }
}

pub fn get_with<F, W>(policy: &Retry, mut request: F, mut wait: W) -> Result<Option<Reply>, String>
where
    F: FnMut() -> Result<Reply, String>,
    W: FnMut(Duration) -> Result<(), String>,
{
    if policy.attempts > 20
        || !policy.backoff.is_finite()
        || policy.backoff < 0.0
        || !policy.max_backoff.is_finite()
        || policy.max_backoff < 0.0
    {
        return Err("invalid provider retry policy".into());
    }
    for attempt in 1..=policy.attempts {
        let response = request();
        if let Ok(reply) = &response
            && (reply.status < 400 || policy.stop_on.contains(&reply.status))
        {
            return Ok(response.ok());
        }
        if attempt == policy.attempts {
            break;
        }
        let header = response
            .as_ref()
            .ok()
            .and_then(|reply| reply.retry_after.as_deref());
        wait(policy.wait(attempt, header)?)?;
    }
    Ok(None)
}

/// Keep test routing explicit and isolated from process-global environment in policy tests.
pub fn endpoint(
    url: &str,
    hermetic: bool,
    test_base: Option<&str>,
) -> Result<reqwest::Url, String> {
    let url = reqwest::Url::parse(url).map_err(|_| "invalid provider URL")?;
    if !matches!(url.scheme(), "http" | "https")
        || !url.username().is_empty()
        || url.password().is_some()
        || url.fragment().is_some()
    {
        return Err("unsupported provider URL".into());
    }
    if !hermetic {
        return Ok(url);
    }
    if let Some(base) = test_base {
        let mut base = reqwest::Url::parse(base).map_err(|_| "invalid provider test origin")?;
        if !matches!(base.scheme(), "http" | "https")
            || !crate::http_policy::is_numeric_loopback_url(&base)
            || !base.username().is_empty()
            || base.password().is_some()
            || base.path() != "/"
            || base.query().is_some()
            || base.fragment().is_some()
        {
            return Err("provider test origin must be credential-free numeric loopback".into());
        }
        // Provider-supplied CDN URLs must stay on the fixture origin too, not merely API calls.
        base.set_path(url.path());
        base.set_query(url.query());
        return Ok(base);
    }
    if !crate::http_policy::is_numeric_loopback_url(&url) {
        return Err("native tests may connect only to numeric loopback hosts".into());
    }
    Ok(url)
}

pub struct ProviderHttp {
    client: Client,
    timeout: Duration,
    #[cfg(test)]
    retry_clock: Option<std::sync::Arc<dyn Fn(Duration) + Send + Sync>>,
}
impl ProviderHttp {
    pub fn new(timeout: Duration) -> Result<Self, String> {
        if timeout.is_zero() || timeout > Duration::from_secs(300) {
            return Err("invalid provider timeout".into());
        }
        let hermetic = std::env::var("NUMERA_EMOJI_MAPPER_NO_DOTENV").as_deref() == Ok("1");
        Ok(Self {
            client: crate::http_policy::blocking_client(
                timeout,
                Some(timeout.min(Duration::from_secs(15))),
                hermetic,
            )
            .map_err(|_| "cannot initialize provider HTTP client")?,
            timeout,
            #[cfg(test)]
            retry_clock: None,
        })
    }

    #[cfg(test)]
    pub(crate) fn with_retry_clock(
        mut self,
        clock: std::sync::Arc<dyn Fn(Duration) + Send + Sync>,
    ) -> Self {
        self.retry_clock = Some(clock);
        self
    }

    pub fn get(
        &self,
        url: &str,
        headers: &HeaderMap,
        policy: &Retry,
    ) -> Result<Option<Reply>, String> {
        let hermetic = std::env::var("NUMERA_EMOJI_MAPPER_NO_DOTENV").as_deref() == Ok("1");
        let test_base = if hermetic {
            std::env::var("NUMERA_TEST_PROVIDER_BASE").ok()
        } else {
            None
        };
        let url = endpoint(url, hermetic, test_base.as_deref())?;
        get_with(
            policy,
            || {
                let mut response = self
                    .client
                    .get(url.clone())
                    .headers(headers.clone())
                    .timeout(self.timeout)
                    .send()
                    .map_err(|_| "provider transport unavailable".to_owned())?;
                let status = response.status().as_u16();
                let retry_after = response
                    .headers()
                    .get("Retry-After")
                    .and_then(|value| value.to_str().ok())
                    .map(str::to_owned);
                let mut bytes = Vec::new();
                (&mut response)
                    .take(8 * 1024 * 1024 + 1)
                    .read_to_end(&mut bytes)
                    .map_err(|_| "cannot read provider response".to_owned())?;
                if bytes.len() > 8 * 1024 * 1024 {
                    return Err("provider response exceeds 8 MiB".into());
                }
                Ok(Reply {
                    status,
                    retry_after,
                    bytes,
                })
            },
            |duration| {
                #[cfg(test)]
                if let Some(clock) = &self.retry_clock {
                    clock(duration);
                    return Ok(());
                }
                std::thread::sleep(duration);
                Ok(())
            },
        )
    }
}

#[cfg(test)]
#[path = "../tests/baseline_coin_providers_support/http_units.rs"]
mod baseline_http_tests;
