use lino_runtime::pictures::{pictures_beside, read_picture, viewable};
use std::{fs, path::Path};

#[test]
fn a_picture_opens_with_the_pictures_beside_it() {
    let home = tempfile::tempdir().unwrap();
    let root = home.path();
    fs::create_dir(root.join("folder.png")).unwrap();
    for name in [
        "Zebra.PNG",
        "apple.jpeg",
        "map.svg",
        ".hidden.png",
        "note.md",
        "a.pdf",
    ] {
        fs::write(root.join(name), name).unwrap();
    }
    let names: Vec<_> = pictures_beside(&root.join("map.svg"))
        .iter()
        .map(|path| path.file_name().unwrap().to_string_lossy().into_owned())
        .collect();
    assert_eq!(names, ["apple.jpeg", "map.svg", "Zebra.PNG"]);
    assert_eq!(read_picture(&root.join("map.svg")).unwrap(), b"map.svg");
    assert!(read_picture(&root.join("folder.png")).is_err());
    assert!(read_picture(&root.join("gone.png")).is_err());
    assert!(viewable(Path::new("photo.HEIC")) && !viewable(Path::new("a.pdf")));
}
