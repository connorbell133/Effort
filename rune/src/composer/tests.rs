use super::*;
use crate::engine::composer::{commands, models};
use crate::tests::{act, node, press, pump, read, tree, window_sized};
use rune::a11y::Action;
use serde_json::json;

fn catalog() -> serde_json::Value {
    json!({"harness":"codex", "models":[{"id":"default", "label":"Sample", "description":"Default alias"}, {"id":"sample-a", "label":"Sample", "description":"Fixture"}], "efforts":["low","high"], "effortLine":"/model {model} --reasoning={effort}", "fast":false, "current":{"model":"Sample", "effort":"low", "fast":null}})
}

#[test]
fn exact_owner_choices_and_completion_preserve_suffix() {
    let m = models(&catalog()).unwrap().unwrap();
    assert_eq!(m.current().unwrap().id, "sample-a");
    assert_eq!(
        m.line(&Pick::Model("sample-a".into())).as_deref(),
        Some("/model sample-a")
    );
    assert_eq!(
        m.line(&Pick::Effort("high".into())).as_deref(),
        Some("/model sample-a --reasoning=high")
    );
    assert!(
        m.line(&Pick::Model("bad\n/model sample-a".into()))
            .is_none()
    );
    assert!(m.line(&Pick::Effort("invalid".into())).is_none());
    assert!(m.line(&Pick::Fast(true)).is_none());
    let mut unknown = m.clone();
    unknown.current_model = None;
    assert!(unknown.line(&Pick::Effort("high".into())).is_none());
    unknown.effort_line = Some("/unexpected {effort}".into());
    assert!(unknown.line(&Pick::Effort("high".into())).is_none());
    let older = json!({"harness":"claude", "models":[], "efforts":["high"], "fast":false, "current":{"model":null,"effort":null,"fast":null}});
    assert_eq!(
        models(&older)
            .unwrap()
            .unwrap()
            .line(&Pick::Effort("high".into()))
            .as_deref(),
        Some("/effort high")
    );
    assert_eq!(models(&json!(null)), Some(None));
    let cmds = commands(&json!([{"name":"status","source":"built-in","description":"Review status"},{"name":"review-status","source":"project","description":"Review"},{"name":"review","source":"personal","description":"Sample","sigil":"$"},{"name":"status","source":"plugin","description":"Duplicate"}])).unwrap();
    assert_eq!(search(&cmds, "sta", false)[0].name, "status");
    assert_eq!(search(&cmds, "", true)[0].typed(), "$review");
    assert_eq!(cmds.len(), 3);
    let mut edit = TextEdit::default();
    edit.replace_text("/staXYZ café β");
    edit.set_selection(4, 4);
    assert_eq!(query(&edit), Some(("sta", false)));
    complete(&mut edit, &cmds[0]);
    assert_eq!(edit.text, "/status café β");
    assert_eq!(edit.focus, 8);
    assert!(bare(" /model \n"));
    assert!(bare("/effort"));
    assert!(!bare("/effort high"));
}

// The relay only receives synthetic messages, projects different catalogs for same-ID workers,
// and records each dispatch on a private temporary file rather than changing any provider.
const RELAY: &str = r#"
import json, os, sys
host, log = sys.argv[1:]
def answer(r, result): print(json.dumps({'version':1,'id':r['id'],'result':result}),flush=True)
print(json.dumps({'version':1,'engine':'typescript','link':'up'}),flush=True)
for line in sys.stdin:
 r=json.loads(line); op=r['op']; p=r.get('params',{})
 with open(log,'a') as f: f.write(json.dumps(r)+'\n')
 if op=='ping':
  ops=['portfolio','board','transcript.slice','block.send'] + ([] if host=='old' else ['harness.commands','harness.models'])
  answer(r,{'runtime':'typescript','protocol':{'version':1,'operations':ops}})
 elif op=='portfolio': answer(r,[{'name':'Atlas','effort':True,'live':True}])
 elif op=='board': answer(r,{'name':'Atlas','host':'local','revision':{'host':'local','epoch':'fixture','sequence':1,'observedAt':'2026-12-16T10:00:00Z'},'blocks':[{'id':'block:a','name':'Same','state':'idle','role':'agent','harness':'codex','transcript':'fixture'}]})
 elif op=='transcript.slice': answer(r,{'messages':[]})
 elif op=='harness.commands': answer(r,[{'name':'status-'+host,'description':'Status for '+host,'source':'built-in'},{'name':'review-'+host,'description':'Review','source':'project','sigil':'$'}])
 elif op=='harness.models': answer(r,{'harness':'codex','models':[{'id':host+'-one','label':host+' One','description':'Fixture one'},{'id':host+'-two','label':host+' Two','description':'Fixture two'}], 'efforts':['low','high'],'effortLine':'/model {model} --reasoning={effort}','fast':False,'current':{'model':host+('-two' if host=='local' and os.path.exists(log+'.applied') else '-one'),'effort':'low','fast':None}})
 elif op=='block.send': answer(r,{'status':'unknown' if host=='studio' else 'delivered','message':'Fixture only'})
"#;

fn bounds(rt: &rune::Runtime<Shell>, key: String) -> [f32; 4] {
    rt.elements()
        .into_iter()
        .find(|e| e.key.as_deref() == Some(key.as_str()))
        .unwrap_or_else(|| panic!("Missing {key}"))
        .rect
}

fn assert_rect(actual: [f32; 4], expected: [f32; 4]) {
    assert!(
        actual
            .into_iter()
            .zip(expected)
            .all(|(a, b)| (a - b).abs() <= 1.0),
        "{actual:?} expected {expected:?}"
    );
}

fn evidence(rt: &rune::Runtime<Shell>, name: &str) {
    if let Some(dir) = std::env::var_os("EFFORT_COMPOSER_PROOF") {
        let path = std::path::PathBuf::from(dir).join(format!("{name}.json"));
        let elements = rt
            .elements()
            .into_iter()
            .filter_map(|e| e.key.map(|key| json!({"key":key,"rect":e.rect})))
            .collect::<Vec<_>>();
        std::fs::write(
            path,
            serde_json::to_vec_pretty(&json!({"ax":rt.accessibility_json(), "elements":elements}))
                .unwrap(),
        )
        .unwrap();
    }
}

#[test]
fn actual_composer_controls_scope_draft_and_intents() {
    let dir = std::env::temp_dir().join(format!("composer-fixture-{}", std::process::id()));
    std::fs::create_dir_all(&dir).unwrap();
    let paths = [
        dir.join("local.jsonl"),
        dir.join("studio.jsonl"),
        dir.join("old.jsonl"),
    ];
    for path in &paths {
        let _ = std::fs::remove_file(path);
        let _ = std::fs::remove_file(format!("{}.applied", path.display()));
    }
    let mut rt = window_sized((1280.0, 800.0));
    let argv = |host: &str, path: &std::path::Path| {
        ["python3", "-c", RELAY, host, path.to_str().unwrap()]
            .map(String::from)
            .to_vec()
    };
    rt.update(|s, _| {
        s.connect(
            vec![
                ("local".into(), argv("local", &paths[0])),
                ("studio".into(), argv("studio", &paths[1])),
                ("old".into(), argv("old", &paths[2])),
            ],
            std::sync::Arc::new(|| {}),
        );
        // All three synthetic owners have no project. The desktop's initial chooser
        // intentionally waits for a scope, so show the unassigned sessions explicitly.
        s.sidebar.scope = Some(crate::sidebar::Scope::Other);
    });
    let a = Target::worker("local", "Atlas", "block:a");
    let b = Target::worker("studio", "Atlas", "block:a");
    let old = Target::worker("old", "Atlas", "block:a");
    for target in [&a, &b, &old] {
        pump(&mut rt, "both boards", |n| {
            node(n, &target.session_target().key("session")).is_some()
        });
    }
    let open = |rt: &mut rune::Runtime<Shell>, t: &Target| {
        rt.update(|s, tx| s.open(t.clone(), tx));
        rt.frame(0.0);
        pump(rt, "owner model", |n| {
            node(n, &t.key("model")).is_some_and(|n| {
                n["name"]
                    .as_str()
                    .is_some_and(|s| s.contains(&format!("{} One", t.host)))
            })
        });
    };
    open(&mut rt, &a);
    act(&mut rt, &a.key("composer"), Action::Focus);
    press(&mut rt, Key::Text("/sta".into()));
    assert!(
        node(
            &tree(&rt),
            &crate::model::item_key("composer-command", &a, "/status-local")
        )
        .is_some()
    );
    let command = node(
        &tree(&rt),
        &crate::model::item_key("composer-command", &a, "/status-local"),
    )
    .unwrap();
    assert_eq!(command["role"], "list-box-option");
    rt.frame(0.5);
    let card = bounds(&rt, a.key("composer-row"));
    let drawer = bounds(&rt, a.key("composer-command-list"));
    assert_rect(
        drawer,
        [card[0] + 22.0, card[1] - 44.0, card[2] - 44.0, 44.0],
    );
    assert_rect(
        bounds(
            &rt,
            crate::model::item_key("composer-command", &a, "/status-local"),
        ),
        [drawer[0] + 8.0, drawer[1] + 8.0, drawer[2] - 16.0, 28.0],
    );
    evidence(&rt, "local-commands");
    press(&mut rt, Key::Enter);
    assert_eq!(
        read(&mut rt, |s| s.drafts[&a].text.clone()),
        "/status-local "
    );
    rt.update(|s, _| s.drafts.get_mut(&a).unwrap().replace_text("$rev"));
    rt.frame(0.0);
    press(&mut rt, Key::Tab);
    assert_eq!(
        read(&mut rt, |s| s.drafts[&a].text.clone()),
        "$review-local "
    );
    rt.update(|s, _| s.drafts.get_mut(&a).unwrap().replace_text("/sta"));
    rt.frame(0.0);
    press(&mut rt, Key::Escape);
    assert_eq!(read(&mut rt, |s| s.drafts[&a].text.clone()), "/sta");
    assert!(node(&tree(&rt), &a.key("composer-command-list")).is_none());
    rt.update(|s, _| {
        let d = s.drafts.get_mut(&a).unwrap();
        d.replace_text("/model");
    });
    rt.frame(0.0);
    press(&mut rt, Key::Enter);
    assert!(node(&tree(&rt), &a.key("composer-model-picker")).is_some());
    assert_eq!(read(&mut rt, |s| s.drafts[&a].text.clone()), "");
    let two = crate::model::item_key("composer-model-option", &a, "local-two");
    assert!(
        node(&tree(&rt), &two).unwrap()["description"]
            .as_str()
            .unwrap()
            .contains("host local")
    );
    assert_eq!(node(&tree(&rt), &two).unwrap()["role"], "list-box-option");
    rt.frame(0.5);
    let picker = bounds(&rt, a.key("composer-model-picker"));
    let trigger = bounds(&rt, a.key("model"));
    let send = bounds(&rt, a.key("send"));
    assert_rect(
        picker,
        [
            trigger[0] + trigger[2] - 498.0,
            trigger[1] - 352.0,
            498.0,
            348.0,
        ],
    );
    assert!(
        (send[0] - trigger[0] - trigger[2] - 8.0).abs() <= 1.0,
        "{trigger:?} vs {send:?}"
    );
    assert_rect(
        bounds(&rt, a.key("composer-model-search")),
        [picker[0] + 13.0, picker[1] + 10.0, 296.0, 26.0],
    );
    assert_rect(
        bounds(&rt, two.clone()),
        [picker[0] + 5.0, picker[1] + 91.75, 312.0, 43.75],
    );
    assert_rect(
        bounds(
            &rt,
            crate::model::item_key("composer-effort-option", &a, "low"),
        ),
        [picker[0] + 330.0, picker[1] + 54.0, 159.0, 32.0],
    );
    assert!(
        node(&tree(&rt), &two).unwrap()["description"]
            .as_str()
            .unwrap()
            .contains("Shortcut ⌘2")
    );
    evidence(&rt, "local-picker");
    // Preserve a pre-existing draft through a separate exact model choice.
    rt.update(|s, _| s.drafts.get_mut(&a).unwrap().replace_text("draft A café"));
    rt.frame(0.0);
    // The printed shortcut picks the exact same filtered owner row as its AX action.
    rt.key(rune::KeyEvent {
        key: Key::Command('2'),
        mods: rune::Mods {
            cmd: true,
            logo: true,
            ..Default::default()
        },
    });
    rt.frame(0.0);
    pump(&mut rt, "journaled model choice", |_| {
        std::fs::read_to_string(&paths[0])
            .unwrap_or_default()
            .contains("/model local-two")
    });
    press(&mut rt, Key::Escape);
    open(&mut rt, &b);
    assert!(node(&tree(&rt), &two).is_none());
    act(&mut rt, &b.key("composer"), Action::Focus);
    press(&mut rt, Key::Text("draft B".into()));
    act(&mut rt, &b.key("model"), Action::Click);
    let high = crate::model::item_key("composer-effort-option", &b, "high");
    assert!(node(&tree(&rt), &high).is_some());
    assert_eq!(node(&tree(&rt), &high).unwrap()["role"], "radio-button");
    evidence(&rt, "studio-picker");
    act(&mut rt, &high, Action::Focus);
    assert!(crate::tests::has_state(
        &node(&tree(&rt), &high).unwrap(),
        "focused"
    ));
    press(&mut rt, Key::Enter);
    pump(&mut rt, "studio effort choice", |_| {
        std::fs::read_to_string(&paths[1])
            .unwrap_or_default()
            .contains("/model studio-one --reasoning=high")
    });
    let start = std::time::Instant::now();
    while !read(&mut rt, |s| {
        s.live
            .as_ref()
            .unwrap()
            .client
            .submissions()
            .iter()
            .any(|e| e.host == "studio" && matches!(e.state, Delivery::InspectTarget))
    }) {
        rt.update(|s, tx| {
            s.poll(start.elapsed().as_secs_f64(), tx);
        });
        rt.frame(0.0);
        assert!(start.elapsed() < std::time::Duration::from_secs(10));
    }
    assert!(!rt.accessibility_action(&high, Action::Click, None));
    press(&mut rt, Key::Escape);
    // Made in this run: nothing restarted, and there was no message whose text could be lost.
    let nodes = tree(&rt);
    let notice = nodes
        .iter()
        .find(|n| n["name"] == "Delivery not confirmed")
        .expect("the choice's notice");
    let said = notice["description"].as_str().unwrap();
    assert!(
        said.starts_with("Delivery not confirmed for a model or effort choice."),
        "{said}"
    );
    assert!(!said.contains("restarted"), "{said}");
    assert!(
        rt.elements()
            .iter()
            .any(|e| e.text.as_deref() == Some(said))
    );
    rt.update(|s, tx| s.open(old.clone(), tx));
    rt.frame(0.0);
    pump(&mut rt, "older worker composer", |n| {
        node(n, &old.key("composer")).is_some()
    });
    act(&mut rt, &old.key("composer"), Action::Focus);
    press(&mut rt, Key::Text("/effort".into()));
    press(&mut rt, Key::Enter);
    assert_eq!(read(&mut rt, |s| s.drafts[&old].text.clone()), "/effort");
    assert!(node(&tree(&rt), &old.key("composer-model-picker")).is_some());
    evidence(&rt, "old-picker");
    press(&mut rt, Key::Escape);
    open(&mut rt, &a);
    assert_eq!(read(&mut rt, |s| s.drafts[&a].text.clone()), "draft A café");
    assert_eq!(read(&mut rt, |s| s.drafts[&b].text.clone()), "draft B");
    for (path, expected) in paths
        .iter()
        .zip(["/model local-two", "/model studio-one --reasoning=high"])
    {
        let rows: Vec<serde_json::Value> = std::fs::read_to_string(path)
            .unwrap()
            .lines()
            .map(|l| serde_json::from_str(l).unwrap())
            .filter(|f: &serde_json::Value| f["op"] == "block.send")
            .collect();
        assert_eq!(rows.len(), 1);
        assert_eq!(
            rows[0]["params"],
            json!({"effort":"Atlas","block":"block:a","text":expected})
        );
    }
    let old_rows = std::fs::read_to_string(&paths[2]).unwrap();
    assert!(
        !old_rows.contains("harness.commands")
            && !old_rows.contains("harness.models")
            && !old_rows.contains("block.send")
    );
    assert!(read(&mut rt, |s| s.effort_blocked(&a)));
    std::fs::write(
        format!("{}.applied", paths[0].display()),
        "fixture owner update",
    )
    .unwrap();
    rt.update(|s, _| s.composer.at = None);
    pump(&mut rt, "owner confirms model selection", |n| {
        node(n, &a.key("model"))
            .is_some_and(|n| n["name"].as_str().is_some_and(|v| v.contains("local Two")))
    });
    assert!(!read(&mut rt, |s| s.effort_blocked(&a)));
    assert_eq!(read(&mut rt, |s| s.drafts[&a].text.clone()), "draft A café");
    evidence(&rt, "local-owner-confirmed");
    drop(rt);
    let _ = std::fs::remove_dir_all(dir);
}

#[test]
fn owner_ambiguity_invalidates_only_the_exact_cached_composer() {
    let scope = Scope::new(Target::worker("local", "Atlas", "block:a"), Some("codex"));
    let mut composer = Composer::default();
    composer.reset(Some(scope.clone()));
    composer.update(&Update::ComposerModels {
        scope: scope.clone(),
        models: models(&catalog()).unwrap(),
    });
    composer.update(&Update::ComposerCommands {
        scope: scope.clone(),
        commands: vec![],
    });
    composer.picker = true;
    let failed = |host: &str, session: &str| Update::Failed {
        host: host.into(),
        read: Read::Board {
            session: session.into(),
        },
        code: "ambiguous_session".into(),
    };
    composer.update(&failed("studio", "Atlas"));
    composer.update(&failed("local", "Other"));
    assert!(composer.available_models(&scope.target).is_some());
    assert!(composer.picker);
    composer.update(&failed("local", "Atlas"));
    assert!(composer.available_models(&scope.target).is_none());
    assert!(composer.commands.is_none());
    assert!(!composer.picker);
    composer.update(&Update::ComposerModels {
        scope: scope.clone(),
        models: models(&catalog()).unwrap(),
    });
    assert!(
        composer.available_models(&scope.target).is_none(),
        "retired scope cannot accept a late reply"
    );
}

fn assert_favorite_ink(rt: &mut rune::Runtime<Shell>, control: &str, filled: bool) {
    let box_ = bounds(rt, control.to_owned());
    let icon_name = if filled {
        "model-favorite-star-filled"
    } else {
        "model-favorite-star"
    };
    let ink = rt
        .frame_snapshot(0.0)
        .snapshot
        .commands
        .into_iter()
        .find_map(|command| match command {
            rune::PaintCommand::Icon {
                name, rect, tint, ..
            } if name == icon_name
                && rect[0] >= box_[0]
                && rect[1] >= box_[1]
                && rect[0] + rect[2] <= box_[0] + box_[2]
                && rect[1] + rect[3] <= box_[1] + box_[3] =>
            {
                tint
            }
            _ => None,
        });
    // Actual retained dark Electron screenshots showed #a3a3a3 ink in the middle
    // of both the outlined and filled stars, while the shape distinguishes membership.
    assert_eq!(ink, Some(crate::theme::Palette::new(true).muted));
}

#[test]
fn model_favorites_use_only_local_global_preferences_and_keep_worker_drafts() {
    const OWNER: &str = include_str!("../../../tests/fixtures/rune/composer-favorites/owner.py");
    let dir =
        std::env::temp_dir().join(format!("composer-favorites-fixture-{}", std::process::id()));
    std::fs::create_dir_all(&dir).unwrap();
    let local_log = dir.join("local.jsonl");
    let peer_log = dir.join("studio.jsonl");
    for path in [
        &local_log,
        &peer_log,
        &local_log.with_extension("refuse"),
        &local_log.with_extension("missing"),
        &local_log.with_extension("intervene"),
        &local_log.with_extension("favorites.json"),
    ] {
        let _ = std::fs::remove_file(path);
    }
    let mut rt = window_sized((1280.0, 800.0));
    rt.update(|s, _| s.appearance.prefs.mode = crate::settings::appearance::Mode::Dark);
    rt.frame(0.0);
    let argv = |host: &str, path: &std::path::Path| {
        ["python3", "-c", OWNER, host, path.to_str().unwrap()]
            .map(String::from)
            .to_vec()
    };
    rt.update(|s, _| {
        s.connect(
            vec![
                ("local".into(), argv("local", &local_log)),
                ("studio".into(), argv("studio", &peer_log)),
            ],
            std::sync::Arc::new(|| {}),
        );
        // Neither synthetic host's effort has a project; choose their common unassigned scope.
        s.sidebar.scope = Some(crate::sidebar::Scope::Other);
    });
    let local = Target::worker("local", "Atlas", "block:a");
    let peer = Target::worker("studio", "Atlas", "block:a");
    for target in [&local, &peer] {
        pump(&mut rt, "synthetic boards", |nodes| {
            node(nodes, &target.session_target().key("session")).is_some()
        });
    }
    let star =
        |target: &Target, key: &str| crate::model::item_key("composer-model-favorite", target, key);
    let option =
        |target: &Target, id: &str| crate::model::item_key("composer-model-option", target, id);
    let open = |rt: &mut rune::Runtime<Shell>, target: &Target| {
        rt.update(|s, tx| s.open(target.clone(), tx));
        rt.frame(0.0);
        pump(rt, "worker's projected model", |nodes| {
            node(nodes, &target.key("model")).is_some_and(|n| {
                n["name"]
                    .as_str()
                    .is_some_and(|name| name.contains(&format!("{} One", target.host)))
            })
        });
        act(rt, &target.key("model"), Action::Click);
    };
    let saved = || -> Vec<String> {
        std::fs::read_to_string(local_log.with_extension("favorites.json"))
            .ok()
            .and_then(|s| serde_json::from_str(&s).ok())
            .unwrap_or_default()
    };
    rt.update(|s, _| {
        s.drafts
            .entry(local.clone())
            .or_default()
            .replace_text("Local draft café");
        s.drafts
            .entry(peer.clone())
            .or_default()
            .replace_text("Peer draft");
    });
    open(&mut rt, &local);
    let two = star(&local, "codex/shared-two");
    let one = star(&local, "codex/shared-one");
    pump(&mut rt, "Local favorites", |nodes| {
        node(nodes, &two).is_some()
    });
    let nodes = tree(&rt);
    assert_eq!(
        two,
        "composer-model-favorite:local:Atlas:block%3Aa:codex%2Fshared-two"
    );
    assert_eq!(
        option(&local, "shared-two"),
        "composer-model-option:local:Atlas:block%3Aa:shared-two"
    );
    let local_star = node(&nodes, &two).unwrap();
    assert_eq!(local_star["role"], "button");
    assert_eq!(local_star["name"], "Add Codex · local Two to favorites");
    assert_eq!(
        local_star["description"],
        "Save the global favorite for Codex · local Two (shared-two) in This Mac's settings. Does not select a model or send the draft to Same in Atlas on host local."
    );
    let local_row = node(&nodes, &option(&local, "shared-two")).unwrap();
    assert_eq!(local_row["name"], "Codex · local Two");
    assert_eq!(local_row["role"], "list-box-option");
    assert!(
        local_row["description"]
            .as_str()
            .unwrap()
            .contains("Same in Atlas on host local")
    );
    assert!(node(&nodes, &star(&peer, "claude/shared-two")).is_none());
    let search_node = node(&nodes, &local.key("composer-model-search")).unwrap();
    assert_eq!(search_node["name"], "Search models");
    assert_eq!(
        search_node["description"],
        "Filter the models offered for Same in Atlas on host local. Down moves to model options; Right moves to effort options."
    );
    let effort_node = node(
        &nodes,
        &crate::model::item_key("composer-effort-option", &local, "high"),
    )
    .unwrap();
    assert_eq!(effort_node["name"], "High");
    assert_eq!(
        effort_node["description"],
        "Set reasoning effort to High for Same in Atlas on host local. The draft remains unchanged."
    );
    rt.frame(0.5);
    let picker = bounds(&rt, local.key("composer-model-picker"));
    let favorite_row = bounds(
        &rt,
        crate::model::item_key("composer-model-row", &local, "shared-two"),
    );
    let star_bounds = bounds(&rt, two.clone());
    assert_rect(
        favorite_row,
        [picker[0] + 5.0, picker[1] + 91.75, 312.0, 43.75],
    );
    assert_rect(
        star_bounds,
        [
            star_bounds[0],
            favorite_row[1] + (favorite_row[3] - 24.0) / 2.0,
            24.0,
            24.0,
        ],
    );
    assert_favorite_ink(&mut rt, &two, false);
    evidence(&rt, "favorites-local");
    // A model ID shared by the peer's harness cannot activate a stale row from that harness.
    rt.update(|s, _| s.choose_offered(&local, "claude", Pick::Model("shared-two".into())));

    // The favorite controls are separate siblings: neither clicking nor Return on the star
    // may choose a model. An intervening owner invalidation makes the first read stale, so the
    // mutation must read again and preserve the external favorite. Queue both explicit writes.
    std::fs::write(
        local_log.with_extension("intervene"),
        json!("opencode/concurrent").to_string(),
    )
    .unwrap();
    act(&mut rt, &two, Action::Click);
    act(&mut rt, &one, Action::Focus);
    press(&mut rt, Key::Enter);
    let expected = [
        "claude/shared-two",
        "opencode/other",
        "opencode/concurrent",
        "codex/shared-two",
        "codex/shared-one",
    ];
    pump(&mut rt, "serialized Local writes", |_| saved() == expected);
    assert_eq!(
        read(&mut rt, |s| s.drafts[&local].text.clone()),
        "Local draft café"
    );
    assert_eq!(
        read(&mut rt, |s| s.drafts[&peer].text.clone()),
        "Peer draft"
    );
    let disclosure = local.key("composer-model-all");
    let disclosure_node = node(&tree(&rt), &disclosure).unwrap();
    assert_eq!(disclosure_node["role"], "button");
    assert_eq!(disclosure_node["name"], "All models");
    assert_eq!(
        disclosure_node["description"],
        "Shows or hides other models offered for Same in Atlas on host local. Favorites and the current model remain visible."
    );
    assert!(node(&tree(&rt), &option(&local, "shared-three")).is_none());
    assert!(!read(&mut rt, |s| s.composer.favorites_unfolded));
    act(&mut rt, &disclosure, Action::Focus);
    assert!(crate::tests::has_state(
        &node(&tree(&rt), &disclosure).unwrap(),
        "focused"
    ));
    // Exactly one focused Return unfolds this worker's list and is consumed before any default
    // activation. In particular, it must not send the selected model or the existing draft.
    press(&mut rt, Key::Enter);
    rt.frame(0.5);
    assert!(read(&mut rt, |s| s.composer.favorites_unfolded));
    assert!(node(&tree(&rt), &option(&local, "shared-three")).is_some());
    assert!(node(&tree(&rt), &option(&peer, "shared-three")).is_none());
    assert_eq!(
        read(&mut rt, |s| s.nav.open_target().cloned()),
        Some(local.clone())
    );
    assert_eq!(
        read(&mut rt, |s| s.drafts[&local].text.clone()),
        "Local draft café"
    );
    assert_eq!(
        read(&mut rt, |s| s.drafts[&peer].text.clone()),
        "Peer draft"
    );
    let wire = std::fs::read_to_string(&local_log).unwrap();
    let ops = wire
        .lines()
        .map(|line| serde_json::from_str::<serde_json::Value>(line).unwrap())
        .collect::<Vec<_>>();
    assert_eq!(
        ops.iter().filter(|row| row["op"] == "settings.set").count(),
        2
    );
    assert!(!ops.iter().any(|row| row["op"] == "block.send"));
    let first_write = ops
        .iter()
        .position(|row| row["op"] == "settings.set")
        .unwrap();
    assert!(
        ops[..first_write]
            .iter()
            .filter(|row| row["op"] == "settings.global")
            .count()
            >= 3
    );
    let initial_write: serde_json::Value =
        serde_json::from_str(ops[first_write]["params"]["value"].as_str().unwrap()).unwrap();
    assert!(
        initial_write
            .as_array()
            .unwrap()
            .iter()
            .any(|value| value == "opencode/concurrent")
    );
    assert!(
        !std::fs::read_to_string(&peer_log)
            .unwrap()
            .contains("block.send")
    );
    // Pointer activation uses the same scoped toggle and still collapses the list.
    act(&mut rt, &disclosure, Action::Click);
    assert!(!read(&mut rt, |s| s.composer.favorites_unfolded));
    assert!(node(&tree(&rt), &option(&local, "shared-three")).is_none());
    act(&mut rt, &local.key("composer-model-search"), Action::Focus);
    press(&mut rt, Key::Text("three".into()));
    let nodes = tree(&rt);
    assert!(node(&nodes, &option(&local, "shared-one")).is_none());
    assert!(
        node(&nodes, &option(&local, "shared-three")).unwrap()["description"]
            .as_str()
            .unwrap()
            .contains("Shortcut ⌘1")
    );
    press(&mut rt, Key::Escape);
    open(&mut rt, &peer);
    let peer_two = star(&peer, "claude/shared-two");
    let peer_one = star(&peer, "claude/shared-one");
    pump(
        &mut rt,
        "peer uses Mac favorites for actual Claude harness",
        |nodes| node(nodes, &peer_two).is_some(),
    );
    let nodes = tree(&rt);
    assert_eq!(
        peer_two,
        "composer-model-favorite:studio:Atlas:block%3Aa:claude%2Fshared-two"
    );
    assert_eq!(
        option(&peer, "shared-two"),
        "composer-model-option:studio:Atlas:block%3Aa:shared-two"
    );
    let peer_star = node(&nodes, &peer_two).unwrap();
    assert_eq!(peer_star["role"], "button");
    assert_eq!(
        peer_star["name"],
        "Remove Claude Code · studio Two from favorites"
    );
    assert_eq!(
        peer_star["description"],
        "Remove the global favorite for Claude Code · studio Two (shared-two) in This Mac's settings. Does not select a model or send the draft to Same in Atlas on host studio."
    );
    assert_eq!(
        node(&nodes, &peer_one).unwrap()["name"],
        "Add Claude Code · studio One to favorites"
    );
    assert_eq!(
        node(&nodes, &option(&peer, "shared-two")).unwrap()["name"],
        "Claude Code · studio Two"
    );
    assert!(node(&nodes, &two).is_none());
    rt.frame(0.5);
    assert_favorite_ink(&mut rt, &peer_two, true);
    assert_favorite_ink(&mut rt, &peer_one, false);
    let peer_picker = bounds(&rt, peer.key("composer-model-picker"));
    // Reference's optional speed footer adds a one-point layout border.
    assert_eq!(peer_picker, [305.0, 344.0, 498.0, 393.0]);
    assert_eq!(
        bounds(&rt, peer.key("composer-model-search")),
        [318.0, 354.0, 296.0, 26.0]
    );
    let fast = crate::model::item_key("composer-fast-option", &peer, "Fast");
    let standard = crate::model::item_key("composer-fast-option", &peer, "Standard");
    let nodes = tree(&rt);
    let fast_node = node(&nodes, &fast).unwrap();
    assert_eq!(fast_node["role"], "radio-button");
    assert_eq!(fast_node["name"], "Fast");
    assert_eq!(
        fast_node["description"],
        "Set Fast mode for Same in Atlas on host studio. The draft remains unchanged."
    );
    assert!(crate::tests::has_state(&fast_node, "checked"));
    let fast_bounds = bounds(&rt, fast);
    let standard_bounds = bounds(&rt, standard);
    assert_eq!(fast_bounds[3], 24.0);
    assert_eq!(fast_bounds[1], standard_bounds[1]);
    assert!(fast_bounds[0] > standard_bounds[0]);
    evidence(&rt, "favorites-studio-fast");
    std::fs::write(local_log.with_extension("refuse"), "fixture refusal").unwrap();
    act(&mut rt, &peer_two, Action::Click);
    let local_rows = || {
        std::fs::read_to_string(&local_log)
            .unwrap_or_default()
            .lines()
            .map(|line| serde_json::from_str::<serde_json::Value>(line).unwrap())
            .collect::<Vec<_>>()
    };
    pump(
        &mut rt,
        "owner refusal followed by authoritative refresh",
        |nodes| {
            local_rows()
                .iter()
                .filter(|row| row["op"] == "settings.set")
                .count()
                == 3
                && node(nodes, &peer_two).is_some_and(|n| {
                    n["name"]
                        .as_str()
                        .is_some_and(|name| name.contains("Remove"))
                })
        },
    );
    assert_eq!(saved(), expected);
    assert_eq!(
        read(&mut rt, |s| s.drafts[&peer].text.clone()),
        "Peer draft"
    );
    let notice = peer.key("composer-favorite-status");
    pump(&mut rt, "the unconfirmed change is announced", |nodes| {
        node(nodes, &notice)
            .is_some_and(|n| n["name"] == "The favorite change was not confirmed by This Mac.")
    });
    rt.frame(0.5);
    let notice_node = node(&tree(&rt), &notice).unwrap();
    assert_eq!(notice_node["role"], "status");
    let notice_box = bounds(&rt, notice.clone());
    assert_rect(notice_box, [888.0, 85.0, 360.0, notice_box[3]]);
    assert_eq!(
        bounds(&rt, peer.key("composer-model-picker")),
        peer_picker,
        "Showing a refused favorite change must not move the picker"
    );
    assert_eq!(
        bounds(&rt, peer.key("composer-model-search")),
        [318.0, 354.0, 296.0, 26.0]
    );
    assert_favorite_ink(&mut rt, &peer_two, true);
    let dismiss = peer.key("composer-favorite-status-dismiss");
    assert_eq!(node(&tree(&rt), &dismiss).unwrap()["name"], "Dismiss");
    act(&mut rt, &dismiss, Action::Click);
    pump(&mut rt, "refusal notice dismissed", |nodes| {
        node(nodes, &notice).is_none()
    });
    assert!(node(&tree(&rt), &peer_two).is_some());
    assert_eq!(saved(), expected);
    assert_eq!(
        read(&mut rt, |s| s.drafts[&peer].text.clone()),
        "Peer draft"
    );
    assert_eq!(
        local_rows()
            .iter()
            .filter(|row| row["op"] == "settings.set")
            .count(),
        3
    );
    // An older owner which offers the settings operations but omits this key must not
    // turn an unknown saved list into an empty one and overwrite the Local preference.
    press(&mut rt, Key::Escape);
    std::fs::write(
        local_log.with_extension("missing"),
        "fixture missing setting",
    )
    .unwrap();
    open(&mut rt, &peer);
    pump(&mut rt, "missing favorite setting", |nodes| {
        node(nodes, &peer.key("composer-favorite-status")).is_some_and(|n| {
            n["name"]
                .as_str()
                .is_some_and(|name| name.contains("readable model favorites setting"))
        })
    });
    assert!(node(&tree(&rt), &peer_two).is_none());
    assert_eq!(
        local_rows()
            .iter()
            .filter(|row| row["op"] == "settings.set")
            .count(),
        3
    );
    assert_eq!(saved(), expected);
    assert!(!local_rows().iter().any(|r| r["op"] == "block.send"));
    let peer_rows = std::fs::read_to_string(&peer_log).unwrap();
    assert!(
        !peer_rows.contains("settings.global")
            && !peer_rows.contains("settings.set")
            && !peer_rows.contains("block.send")
    );
    drop(rt);
    let _ = std::fs::remove_dir_all(dir);
}
