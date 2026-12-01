use reqwest::{Url, redirect, retry};
use std::time::Duration;

pub(crate) fn is_numeric_loopback_url(url: &Url) -> bool {
    matches!(url.host_str(), Some("127.0.0.1" | "::1" | "[::1]"))
}

fn valid_port(port: &str) -> bool {
    !port.is_empty() && port.bytes().all(|b| b.is_ascii_digit()) && port.parse::<u16>().is_ok()
}

pub(crate) fn is_loopback_host(raw: &str) -> bool {
    let (host, port) = if let Some(ipv6) = raw.strip_prefix('[') {
        let Some((host, suffix)) = ipv6.split_once(']') else {
            return false;
        };
        return host == "::1"
            && (suffix.is_empty() || suffix.strip_prefix(':').is_some_and(valid_port));
    } else {
        raw.split_once(':')
            .map_or((raw, None), |(host, port)| (host, Some(port)))
    };
    (host == "127.0.0.1" || host.eq_ignore_ascii_case("localhost")) && port.is_none_or(valid_port)
}

pub(crate) fn is_loopback_origin(raw: &str) -> bool {
    raw.split_once("://").is_some_and(|(scheme, host)| {
        (scheme.eq_ignore_ascii_case("http") || scheme.eq_ignore_ascii_case("https"))
            && is_loopback_host(host)
            && Url::parse(raw).is_ok()
    })
}

pub(crate) fn blocking_client(
    timeout: Duration,
    connect_timeout: Option<Duration>,
    no_proxy: bool,
) -> Result<reqwest::blocking::Client, reqwest::Error> {
    let mut builder = reqwest::blocking::Client::builder()
        .timeout(timeout)
        .redirect(redirect::Policy::none())
        .retry(retry::never());
    if let Some(timeout) = connect_timeout {
        builder = builder.connect_timeout(timeout);
    }
    if no_proxy {
        builder = builder.no_proxy();
    }
    builder.build()
}

pub(crate) fn async_client(
    timeout: Duration,
    no_proxy: bool,
) -> Result<reqwest::Client, reqwest::Error> {
    let mut builder = reqwest::Client::builder()
        .timeout(timeout)
        .redirect(redirect::Policy::none())
        .retry(retry::never());
    if no_proxy {
        builder = builder.no_proxy();
    }
    builder.build()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn numeric_url_policy_does_not_allow_localhost_names() {
        for host in ["127.0.0.1", "[::1]"] {
            assert!(is_numeric_loopback_url(
                &Url::parse(&format!("http://{host}/path")).unwrap()
            ));
        }
        for host in ["localhost", "127.0.0.2", "[::2]"] {
            assert!(!is_numeric_loopback_url(
                &Url::parse(&format!("http://{host}/path")).unwrap()
            ));
        }
    }

    #[test]
    fn blocking_client_returns_redirect_without_following_it() {
        use std::io::{BufRead, BufReader, ErrorKind, Write};
        use std::net::TcpListener;
        use std::time::Instant;

        let bound = Duration::from_secs(2);
        let client = blocking_client(bound, None, true).unwrap();
        let listener = TcpListener::bind(("127.0.0.1", 0)).unwrap();
        let url = format!("http://{}", listener.local_addr().unwrap());
        let destination = format!("{url}/redirected");
        listener.set_nonblocking(true).unwrap();
        let server = std::thread::spawn(move || {
            let deadline = Instant::now() + bound;
            let mut stream = loop {
                match listener.accept() {
                    Ok((stream, _)) => break stream,
                    Err(error)
                        if error.kind() == ErrorKind::WouldBlock && Instant::now() < deadline =>
                    {
                        std::thread::sleep(Duration::from_millis(5));
                    }
                    Err(error) => panic!("could not accept fixture connection: {error}"),
                }
            };
            drop(listener);
            stream.set_nonblocking(false).unwrap();
            stream.set_read_timeout(Some(bound)).unwrap();
            stream.set_write_timeout(Some(bound)).unwrap();
            let mut request = BufReader::new(&stream);
            let mut line = String::new();
            while request.read_line(&mut line).unwrap() > 0 && line != "\r\n" {
                line.clear();
            }
            write!(stream, "HTTP/1.1 302 Found\r\nLocation: {destination}\r\nContent-Length: 0\r\nConnection: close\r\n\r\n").unwrap();
        });
        let response = client.get(url).send();
        server.join().unwrap();
        assert_eq!(response.unwrap().status(), reqwest::StatusCode::FOUND);
    }

    #[test]
    fn host_and_origin_do_not_allow_paths_or_credentials() {
        for host in ["localhost:8765", "127.0.0.1", "[::1]:443"] {
            assert!(is_loopback_host(host));
            assert!(!is_loopback_origin(host));
            assert!(is_loopback_origin(&format!("https://{host}")));
        }
        for host in [
            "127.1",
            "localhost:65536",
            "localhost:",
            "[::1]x",
            "localhost/",
            "localhost@localhost",
        ] {
            assert!(!is_loopback_host(host));
            assert!(!is_loopback_origin(&format!("http://{host}")));
        }
    }
}
