use super::*;
use serde_json::Map;

pub type PublishOutcome = (usize, usize, Map<String, Value>);
pub type PublishTranscript = (Provider, PublishOutcome, Vec<Request>);

pub struct Provider {
    pub root: Root,
    pub files: rt::coin_provider_recover::Files,
    pub ours: Vec<u8>,
    pub foreign: Vec<u8>,
    pub before: Vec<Value>,
}
impl Provider {
    pub fn new(count: usize) -> Self {
        let root = Root::new();
        let files = rt::coin_provider_recover::Files {
            root: root.0.clone(),
            state: root.0.join("state.json"),
            mapping: root.0.join("ticker_to_id.json"),
            published: root.0.join("emoji"),
            base: "cryptoemoji".into(),
        };
        std::fs::create_dir(&files.published).unwrap();
        let ours = ramp(false);
        let foreign = ramp(true);
        std::fs::write(files.published.join("aaa.png"), &ours).unwrap();
        write(
            &files.state,
            &json!({"sets":[{"index":1,"name":SET,"title":"T 1"}]}),
        );
        write(&files.mapping, &json!({"btc":"c-btc"}));
        let before = (1..=count).map(member).collect();
        Self {
            root,
            files,
            ours,
            foreign,
            before,
        }
    }
    pub fn stage(&self, tickers: &[&str], bytes: &[u8]) -> rt::coin_provider_stage::Stage {
        let stage = rt::coin_provider_stage::Stage::new(&self.files.published).unwrap();
        for ticker in tickers {
            std::fs::write(stage.source(ticker).unwrap(), bytes).unwrap();
        }
        stage
    }
    pub fn run(
        &self,
        server: &Server,
        stage: &mut rt::coin_provider_stage::Stage,
        tickers: &[&str],
    ) -> Result<PublishOutcome, String> {
        rt::coin_provider_effects::run(
            &self.files,
            &server.telegram(),
            stage,
            &ids(tickers),
            "T",
            1,
            &Map::new(),
        )
    }
    pub fn mutation(&self, creating: bool, before: usize, body: Body) -> Reply {
        let mut r = reply(
            if creating {
                "createNewStickerSet"
            } else {
                "addStickerToSet"
            },
            Value::Null,
        );
        r.body = body;
        r.observe = Some(self.files.state.clone());
        r.action = Some(Box::new(move |request| {
            let intent = &request.observation.as_ref().unwrap()["provider_in_flight"];
            assert_eq!(intent["expected_before"], before);
            assert_eq!(request.form["user_id"], "1");
        }));
        r
    }
    pub fn release(&self) {
        for path in [
            rt::locks::pack_family_path(&self.files.root, &self.files.base),
            self.files.root.join(".locks/canonical_map.lock"),
        ] {
            drop(rt::locks::Lease::acquire(&path, "baseline release proof").unwrap());
        }
        assert!(!rt::process_owner::cleanup_pending(&self.root.0));
    }
}

pub fn publish_case(kind: &str) -> PublishTranscript {
    let count = if kind == "rollover" {
        200
    } else if kind == "duplicate" {
        1
    } else {
        2
    };
    let f = Provider::new(count);
    let mut stage = f.stage(&["aaa"], &f.ours);
    let mut live = f.before.clone();
    let creating = kind == "rollover";
    let own = count + 1;
    let own_member = member(own);
    if creating {
        live = vec![own_member.clone()]
    } else {
        live.push(own_member.clone());
    }
    if matches!(kind, "foreign-tail" | "duplicate") {
        live.push(member(own + 1));
    }
    let mut script = vec![me(), listing(&f.before)];
    if !creating {
        script.push(listing(&f.before));
    }
    let body = if kind == "rejected" {
        Body::Json(reject("addStickerToSet failed: STICKER_PNG_NOPNG"))
    } else if kind == "ambiguous" {
        Body::Disconnect
    } else {
        Body::Json(ok(json!(true)))
    };
    script.push(f.mutation(creating, if creating { 0 } else { count }, body));
    if kind == "ambiguous" {
        script.push(listing(&live));
        download(&mut script, &format!("f{own}"), &f.ours);
    }
    if kind != "rejected" {
        script.push(listing(&live));
        download(&mut script, &format!("f{own}"), &f.ours);
        if matches!(kind, "foreign-tail" | "duplicate") {
            download(
                &mut script,
                &format!("f{}", own + 1),
                if kind == "duplicate" {
                    &f.ours
                } else {
                    &f.foreign
                },
            );
        }
    }
    let server = Server::new(script);
    let outcome = f.run(&server, &mut stage, &["aaa"]).unwrap();
    let requests = server.finish();
    f.release();
    (f, outcome, requests)
}
pub fn assert_verified_normal(kind: &str) {
    let (f, result, r) = publish_case(kind);
    assert_eq!((result.0, result.1), (1, 0));
    let adds = r
        .iter()
        .filter(|r| r.method == "addStickerToSet")
        .collect::<Vec<_>>();
    assert_eq!(adds.len(), 1);
    assert_eq!(adds[0].form["name"], SET);
    assert_eq!(
        adds[0].observation.as_ref().unwrap()["provider_in_flight"]["key"],
        "aaa"
    );
    assert_eq!(
        adds[0].observation.as_ref().unwrap()["provider_in_flight"]["expected_before"],
        2
    );
    assert_eq!(result.2["aaa"], "c3");
    assert_eq!(doc(&f.files.mapping)["aaa"], "c3");
    assert_eq!(doc(&f.files.state)["provider_in_flight"], Value::Null);
}

pub fn begin_unresolved(f: &Provider, tickers: &[&str]) -> (Value, Vec<Request>) {
    let mut stage = f.stage(tickers, &f.ours);
    let script = vec![
        me(),
        listing(&f.before),
        listing(&f.before),
        f.mutation(false, f.before.len(), Body::Disconnect),
        unavailable(),
        unavailable(),
    ];
    let server = Server::new(script);
    let result = f.run(&server, &mut stage, tickers).unwrap();
    assert_eq!((result.0, result.1), (0, tickers.len()));
    assert!(!result.2.contains_key("aaa"));
    let intent = doc(&f.files.state)["provider_in_flight"].clone();
    assert_eq!(intent["key"], "aaa");
    assert_eq!(intent["operation"], "add");
    assert_eq!(intent["set_name"], SET);
    assert_eq!(intent["expected_before"], f.before.len());
    assert!(Path::new(intent["source_path"].as_str().unwrap()).is_file());
    let r = server.finish();
    assert_eq!(
        r.iter().filter(|r| r.method == "addStickerToSet").count(),
        1
    );
    f.release();
    (intent, r)
}
pub fn resume(
    f: &Provider,
    stage: &mut rt::coin_provider_stage::Stage,
    live: &[Value],
    bytes: &[u8],
) -> (PublishOutcome, Vec<Request>) {
    let mut script = vec![me(), listing(live)];
    download(&mut script, "f3", bytes);
    let server = Server::new(script);
    let result = f.run(&server, stage, &["aaa"]).unwrap();
    let r = server.finish();
    assert!(
        r.iter()
            .all(|r| r.method != "addStickerToSet" && r.method != "createNewStickerSet")
    );
    f.release();
    (result, r)
}
