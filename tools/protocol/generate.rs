use lino_protocol::{
    CloseIntent, OpenedDocument, PreferenceSnapshot, RecoveryEntry, RequestEnvelope,
    ResponseEnvelope, SaveTarget, CAPABILITIES, PROTOCOL_VERSION, RESOURCE_VERSION,
};
use ts_rs::TS;

fn main() -> Result<(), Box<dyn std::error::Error>> {
    let output = std::env::args()
        .nth(1)
        .ok_or("Pass the generated output directory")?;
    std::fs::create_dir_all(&output)?;
    let config = ts_rs::Config::new().with_out_dir(&output);
    OpenedDocument::export_all(&config)?;
    RequestEnvelope::export_all(&config)?;
    ResponseEnvelope::export_all(&config)?;
    SaveTarget::export_all(&config)?;
    CloseIntent::export_all(&config)?;
    RecoveryEntry::export_all(&config)?;
    PreferenceSnapshot::export_all(&config)?;
    lino_protocol::UpdateCheck::export_all(&config)?;
    lino_protocol::UpdateStatus::export_all(&config)?;
    std::fs::write(
        std::path::Path::new(&output).join("shortcuts.json"),
        serde_json::to_string_pretty(lino_protocol::MARKDOWN_SHORTCUTS)?,
    )?;
    std::fs::write(
        std::path::Path::new(&output).join("latex-markup.json"),
        serde_json::to_string_pretty(lino_protocol::LATEX_MARKUP_COMMANDS)?,
    )?;
    lino_protocol::ExportSource::export_all(&config)?;
    lino_protocol::CompileProfile::export_all(&config)?;
    lino_protocol::CompileJobState::export_all(&config)?;
    lino_protocol::CompileDiagnosticSeverity::export_all(&config)?;
    lino_protocol::CompileDiagnostic::export_all(&config)?;
    lino_protocol::CompileStatus::export_all(&config)?;
    lino_protocol::PdfRect::export_all(&config)?;
    lino_protocol::SourcePosition::export_all(&config)?;
    lino_protocol::CompileSymbols::export_all(&config)?;
    lino_protocol::LatexProjectView::export_all(&config)?;
    lino_protocol::EntryLookup::export_all(&config)?;
    lino_protocol::OpenedReading::export_all(&config)?;
    lino_protocol::PaperIdentity::export_all(&config)?;
    lino_protocol::PaperList::export_all(&config)?;
    lino_protocol::HighlightList::export_all(&config)?;
    lino_protocol::CardNotes::export_all(&config)?;
    lino_protocol::PaperFileIdentity::export_all(&config)?;
    std::fs::write(std::path::Path::new(&output).join("version.ts"), format!(
        "// Generated from crates/protocol. Do not edit.\nexport const PROTOCOL_VERSION = {PROTOCOL_VERSION};\nexport const RESOURCE_VERSION = {RESOURCE_VERSION:?};\nexport const CAPABILITIES = {:?} as const;\n", CAPABILITIES))?;
    Ok(())
}
