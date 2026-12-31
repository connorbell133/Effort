//! EFT-404: files and images pasted or dropped into the composer attach as picked ones do.

use super::*;
use rune::{ClipboardContent, ClipboardImage};

fn rows(rt: &Runtime<Shell>, target: &Target) -> Vec<String> {
    let nodes = tree(rt);
    (0..9)
        .filter_map(|n| {
            node(
                &nodes,
                &model::item_key("attachment", target, &n.to_string()),
            )
        })
        .map(|n| n["name"].as_str().unwrap().to_owned())
        .collect()
}

#[test]
fn pasted_and_dropped_files_attach_to_the_open_draft_and_are_sent_with_it() {
    let (mut rt, log, a, b) = dictating("rune-paste", 1);
    let dir = log.parent().unwrap().to_owned();
    let (one, two) = (dir.join("one.txt"), dir.join("two.txt"));
    std::fs::write(&one, "one").unwrap();
    std::fs::write(&two, "two").unwrap();
    act(&mut rt, &a.key("composer"), Action::Focus);

    // Text pastes as text, also beside a file or image it does not name.
    let image = || ClipboardImage::from_rgba(2, 1, &[7; 8]).unwrap();
    rt.paste("See ");
    rt.paste_content(ClipboardContent::new("a table ").with_image(image()));
    rt.paste_content(ClipboardContent::new("of notes").with_files(vec![one.clone()]));
    rt.frame(0.0);
    assert_eq!(draft(&mut rt, &a), "See a table of notes");
    assert!(rows(&rt, &a).is_empty());

    // A Finder copy names its files; a screenshot has no text.
    rt.paste_content(ClipboardContent::new("one.txt").with_files(vec![one.clone()]));
    rt.paste_content(ClipboardContent::new("").with_image(image()));
    rt.paste_content(ClipboardContent::new("").with_image(image()));
    rt.frame(0.0);
    assert_eq!(rows(&rt, &a), ["one.txt", "image.png", "image-2.png"]);
    assert_eq!(draft(&mut rt, &a), "See a table of notes");
    let nodes = tree(&rt);
    let remove = model::item_key("attachment-remove", &a, "2");
    assert_eq!(node(&nodes, &remove).unwrap()["name"], "Remove image-2.png");
    act(&mut rt, &remove, Action::Click);

    // A drag lights the composer; a drop anywhere on it attaches, and a folder is refused.
    let [x, y, w, h] = rect(&rt, &a.key("composer-row"));
    let at = Some((x + w - 60.0, y + h - 12.0));
    let files = vec![two.clone(), dir.clone()];
    rt.drag_files(files.clone(), at);
    rt.frame(0.0);
    assert_eq!(read(&mut rt, |s| s.drop_over.clone()), Some(a.clone()));
    rt.drop_files(files, at);
    rt.frame(0.0);
    assert_eq!(read(&mut rt, |s| s.drop_over.clone()), None);
    assert_eq!(rows(&rt, &a), ["one.txt", "image.png", "two.txt"]);
    let nodes = tree(&rt);
    let why = node(&nodes, &a.key("send-error")).unwrap()["name"].clone();
    assert!(why.as_str().unwrap().ends_with("is not a file."), "{why}");
    assert!(has_state(
        &node(&nodes, &a.key("composer")).unwrap(),
        "focused"
    ));

    // They stay with this worker's draft.
    open_by_keyboard(&mut rt, &b);
    assert!(rows(&rt, &b).is_empty());
    open_by_keyboard(&mut rt, &a);
    // The send copies them as it copies picked ones (`attachments::message`).
    let copies = dir.join("uploads");
    let saved: Vec<std::path::PathBuf> = read(&mut rt, {
        let a = a.clone();
        move |s| {
            let mut list = s.attachments[&a].clone();
            list.iter_mut()
                .map(|f| integrations::attachments::save(&copies, "Atlas", "block:a", f, "1"))
                .collect::<Result<_, _>>()
                .unwrap()
        }
    });
    let bytes = |i: usize| std::fs::read(&saved[i]).unwrap();
    assert_eq!((bytes(0), bytes(2)), (b"one".to_vec(), b"two".to_vec()));
    assert!(saved[1].ends_with("1-image.png"), "{:?}", saved[1]);
    assert_eq!(bytes(1), image().png());
    std::fs::remove_dir_all(&dir).unwrap();
}

/// The fixture and a worker on another Mac have no paperclip, so nothing attaches there.
#[test]
fn a_composer_without_a_paperclip_takes_no_files() {
    let studio = Target::worker("studio", "atlas", "b");
    let mut rt = observed((1280.0, 800.0));
    open_by_keyboard(&mut rt, &studio);
    act(&mut rt, &studio.key("composer"), Action::Focus);
    let file = std::path::PathBuf::from("/nowhere/a.txt");
    rt.paste_content(ClipboardContent::new("a.txt").with_files(vec![file.clone()]));
    let [x, y, w, _] = rect(&rt, &studio.key("composer-row"));
    rt.drag_files(vec![file.clone()], Some((x + w / 2.0, y + 20.0)));
    rt.frame(0.0);
    assert_eq!(rt.drop_hovered(), None);
    rt.drop_files(vec![file], Some((x + w / 2.0, y + 20.0)));
    rt.frame(0.0);
    assert_eq!(draft(&mut rt, &studio), "a.txt");
    assert!(read(&mut rt, |s| s.attachments.is_empty()));
}

#[test]
fn an_image_over_the_limit_is_refused_by_name() {
    use integrations::attachments::{Attachment, MAX_UPLOAD_BYTES, paste_attaches};
    let big = vec![0; MAX_UPLOAD_BYTES as usize + 1];
    assert_eq!(
        Attachment::paste(0, "image.png".into(), big.into()).unwrap_err(),
        "Files over 25.0 MB cannot be attached: image.png."
    );
    let files = ["/x/a.txt", "/x/b c.txt"].map(std::path::PathBuf::from);
    assert!(paste_attaches(&files, "a.txt\r\nb c.txt"));
    assert!(paste_attaches(&files, "/x/a.txt\n"));
    assert!(!paste_attaches(&files, "a.txt\nand more"));
    assert!(!paste_attaches(&[], ""));
}
