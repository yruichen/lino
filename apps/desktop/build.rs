//! Embeds the built editor and sidebar pages so the binary serves them itself.
//! Missing web builds leave an empty table: workspace checks still compile, and
//! the shell reports how to build the pages when it starts.
use std::{
    env, fs,
    path::{Path, PathBuf},
};

fn collect(base: &Path, dir: &Path, prefix: &str, out: &mut Vec<(String, PathBuf)>) {
    let Ok(entries) = fs::read_dir(dir) else {
        return;
    };
    for entry in entries.flatten() {
        let path = entry.path();
        if path.is_dir() {
            collect(base, &path, prefix, out);
        } else if let Ok(relative) = path.strip_prefix(base) {
            let name = relative.to_string_lossy().replace('\\', "/");
            out.push((format!("{prefix}/{name}"), path));
        }
    }
}

fn main() {
    let repo = PathBuf::from(env::var("CARGO_MANIFEST_DIR").unwrap()).join("../..");
    // Chooses the released app's data folder in main.rs.
    println!("cargo:rerun-if-env-changed=LINO_RELEASE");
    let mut files = Vec::new();
    for (prefix, dir) in [
        ("editor", repo.join("packages/editor/dist")),
        // The window page sits beside the editor's files: the editor loads its
        // diagram and print renderers relative to the page.
        ("editor", repo.join("packages/shell/dist")),
    ] {
        println!("cargo:rerun-if-changed={}", dir.display());
        collect(&dir, &dir, prefix, &mut files);
    }
    for (name, _) in &mut files {
        if name == "editor/index.html" {
            *name = "editor/shell.html".into();
        }
    }
    // Translations generated from the macOS app's string tables by tools/desktop/strings.cjs.
    let strings = repo.join(".local/generated/desktop/strings.json");
    println!("cargo:rerun-if-changed={}", strings.display());
    if strings.is_file() {
        files.push(("strings.json".into(), strings));
    }
    // Exported pages embed KaTeX's styles and fonts, so they carry its licence.
    let katex = repo.join("node_modules/katex/LICENSE");
    println!("cargo:rerun-if-changed={}", katex.display());
    if katex.is_file() {
        files.push(("licenses/KaTeX.txt".into(), katex));
    }
    // The LaTeX preview bundles PDF.js.
    let pdfjs = repo.join("node_modules/pdfjs-dist/LICENSE");
    println!("cargo:rerun-if-changed={}", pdfjs.display());
    if pdfjs.is_file() {
        files.push(("licenses/PDF.js.txt".into(), pdfjs));
    }
    // The window is set in Instrument Sans.
    let font = repo.join("node_modules/@fontsource-variable/instrument-sans/LICENSE");
    println!("cargo:rerun-if-changed={}", font.display());
    if font.is_file() {
        files.push(("licenses/Instrument Sans.txt".into(), font));
    }
    // What PDF.js reads only for some PDFs (packages/shell/src/pdf.ts): CMaps for CJK
    // text, the standard fonts a PDF may name without embedding, and image decoders.
    let pdfjs = repo.join("node_modules/pdfjs-dist");
    for folder in ["cmaps", "standard_fonts", "wasm", "iccs"] {
        let dir = pdfjs.join(folder);
        println!("cargo:rerun-if-changed={}", dir.display());
        collect(&dir, &dir, &format!("editor/pdfjs/{folder}"), &mut files);
    }
    // PDF scripts stay off, so their interpreter isn't served.
    files.retain(|(name, _)| !name.starts_with("editor/pdfjs/wasm/quickjs"));
    let index = repo.join("packages/editor/index.html");
    println!("cargo:rerun-if-changed={}", index.display());
    if index.is_file() {
        files.push(("editor/index.html".into(), index));
    }
    files.sort();
    let mut table = String::from("pub static FILES: &[(&str, &[u8])] = &[\n");
    for (name, path) in &files {
        let path = path.canonicalize().unwrap();
        table += &format!("    ({name:?}, include_bytes!({path:?})),\n");
    }
    table += "];\n";
    fs::write(
        PathBuf::from(env::var("OUT_DIR").unwrap()).join("assets.rs"),
        table,
    )
    .unwrap();
}
