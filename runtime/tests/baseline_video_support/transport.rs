use super::{Codec, rt, runtime};
use serde_json::{Value, json};
use std::{
    collections::BTreeMap,
    io::{Read, Write},
    path::{Path, PathBuf},
    sync::{
        Arc,
        atomic::{AtomicBool, Ordering},
    },
    time::Duration,
};

pub struct Transport {
    pub base: String,
    pub calls: Arc<std::sync::Mutex<Vec<String>>>,
    stop: Arc<AtomicBool>,
    thread: Option<std::thread::JoinHandle<()>>,
}
fn sticker(name: &str) -> Value {
    json!({"file_id":name,"file_unique_id":format!("fuid-{name}"),"custom_emoji_id":name,"is_video":true,"emoji":"x"})
}
impl Transport {
    pub fn new(clips: BTreeMap<String, PathBuf>) -> Self {
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let base = format!("http://{}", listener.local_addr().unwrap());
        listener.set_nonblocking(true).unwrap();
        let calls = Arc::new(std::sync::Mutex::new(Vec::new()));
        let called = calls.clone();
        let stop = Arc::new(AtomicBool::new(false));
        let done = stop.clone();
        let thread = std::thread::spawn(move || {
            while !done.load(Ordering::Relaxed) {
                let (mut stream, _) = match listener.accept() {
                    Ok(v) => v,
                    Err(e) if e.kind() == std::io::ErrorKind::WouldBlock => {
                        std::thread::sleep(Duration::from_millis(2));
                        continue;
                    }
                    Err(e) => panic!("loopback fixture: {e}"),
                };
                stream.set_nonblocking(false).unwrap();
                stream
                    .set_read_timeout(Some(Duration::from_secs(5)))
                    .unwrap();
                let mut bytes = Vec::new();
                loop {
                    let mut byte = [0];
                    stream.read_exact(&mut byte).unwrap();
                    bytes.push(byte[0]);
                    assert!(bytes.len() < 65536);
                    if bytes.ends_with(b"\r\n\r\n") {
                        break;
                    }
                }
                let header = String::from_utf8_lossy(&bytes);
                let path = header
                    .lines()
                    .next()
                    .unwrap()
                    .split_whitespace()
                    .nth(1)
                    .unwrap()
                    .to_owned();
                let length = header
                    .lines()
                    .find_map(|line| {
                        line.split_once(':')
                            .filter(|(key, _)| key.eq_ignore_ascii_case("content-length"))
                            .map(|(_, v)| v.trim().parse::<usize>().unwrap())
                    })
                    .unwrap_or(0);
                assert!(length < 4 * 1024 * 1024);
                let mut body = vec![0; length];
                stream.read_exact(&mut body).unwrap();
                called.lock().unwrap().push(path.clone());
                let payload = if path.contains("/file/bot") {
                    let name = path.rsplit('/').next().unwrap().trim_end_matches(".webm");
                    std::fs::read(&clips[name]).unwrap()
                } else {
                    let result = if path.ends_with("/getStickerSet") {
                        json!({"name":"fixture","stickers":clips.keys().map(|name|sticker(name)).collect::<Vec<_>>()})
                    } else if path.ends_with("/getCustomEmojiStickers") {
                        json!(clips.keys().map(|name| sticker(name)).collect::<Vec<_>>())
                    } else if path.ends_with("/getFile") {
                        let form = String::from_utf8(body).unwrap();
                        let id = form
                            .split('&')
                            .filter_map(|p| p.split_once('='))
                            .find(|(key, _)| *key == "file_id")
                            .unwrap()
                            .1;
                        let id = percent_encoding::percent_decode_str(id)
                            .decode_utf8()
                            .unwrap();
                        json!({"file_path":format!("{id}.webm")})
                    } else if path.ends_with("/createNewStickerSet")
                        || path.ends_with("/addStickerToSet")
                    {
                        json!(true)
                    } else {
                        panic!("unexpected synthetic Bot API method")
                    };
                    serde_json::to_vec(&json!({"ok":true,"result":result})).unwrap()
                };
                write!(
                    stream,
                    "HTTP/1.1 200 OK\r\nConnection: close\r\nContent-Length: {}\r\n\r\n",
                    payload.len()
                )
                .unwrap();
                stream.write_all(&payload).unwrap();
            }
        });
        Self {
            base,
            calls,
            stop,
            thread: Some(thread),
        }
    }
    pub fn telegram(&self) -> rt::telegram::Telegram {
        rt::telegram::Telegram::new("synthetic".into(), self.base.clone()).unwrap()
    }
}
impl Drop for Transport {
    fn drop(&mut self) {
        self.stop.store(true, Ordering::Relaxed);
        self.thread.take().unwrap().join().unwrap();
    }
}
pub fn resolve(
    cat: &mut rt::catalog::Catalog,
    root: &Path,
    server: &Transport,
    name: &str,
) -> Result<Option<String>, String> {
    let tg = server.telegram();
    let runtime = runtime();
    let media = Codec::new(root);
    let mut p = rt::publication::Publisher {
        tg: &tg,
        cat,
        media: &media,
        data: root.into(),
        runtime: &runtime,
        config: None,
    };
    p.resolve(&sticker(name))
}
pub fn reconcile(
    cat: &mut rt::catalog::Catalog,
    root: &Path,
    server: &Transport,
    state: &mut Value,
) -> Result<(), String> {
    let tg = server.telegram();
    let runtime = runtime();
    let media = Codec::new(root);
    let mut p = rt::publication::Publisher {
        tg: &tg,
        cat,
        media: &media,
        data: root.into(),
        runtime: &runtime,
        config: None,
    };
    p.reconcile(state, "audit")
}
