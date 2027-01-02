//! The WebAssembly facade: two writers fed one entry or page at a time (so
//! a big export never sits in memory twice) and plain functions over bytes.
//! Text-layer runs and links cross as one `\0`-joined string plus a flat
//! number array each.

use wasm_bindgen::prelude::*;

use crate::{pdf, png, tags, zip};

/// CRC-32 (IEEE) of bytes.
#[wasm_bindgen]
pub fn crc32(bytes: &[u8]) -> u32 {
    zip::crc32(bytes)
}

/// The PNG re-compressed at `level` (1–10); empty when it cannot be read or
/// would not get smaller (the caller keeps its bytes).
#[wasm_bindgen(js_name = optimizePng)]
pub fn optimize_png(bytes: &[u8], level: u8) -> Vec<u8> {
    png::optimize(bytes, level).unwrap_or_default()
}

/// A zip archive being written.
#[wasm_bindgen]
pub struct ZipWriter {
    zip: Option<zip::Zip>,
}

#[wasm_bindgen]
impl ZipWriter {
    /// A new archive whose entries carry the DOS `time` and `date`.
    #[wasm_bindgen(constructor)]
    pub fn new(time: u16, date: u16) -> ZipWriter {
        ZipWriter { zip: Some(zip::Zip::new(time, date)) }
    }

    /// Adds an entry, deflated at `level` (0 stores it). False for a name
    /// already in the archive (the entry is dropped).
    pub fn add(&mut self, name: &str, data: &[u8], level: u8) -> Result<bool, JsError> {
        let zip = self.zip.as_mut().ok_or_else(|| JsError::new("The archive is finished."))?;
        Ok(zip.add(name, data, level))
    }

    /// The archive's bytes.
    pub fn finish(&mut self) -> Result<Vec<u8>, JsError> {
        let zip = self.zip.take().ok_or_else(|| JsError::new("The archive is finished."))?;
        zip.finish().map_err(|error| JsError::new(&error.to_string()))
    }
}

/// A PDF being written.
#[wasm_bindgen]
pub struct PdfWriter {
    pdf: Option<pdf::Pdf>,
}

impl Default for PdfWriter {
    fn default() -> Self {
        PdfWriter::new()
    }
}

#[wasm_bindgen]
impl PdfWriter {
    #[wasm_bindgen(constructor)]
    pub fn new() -> PdfWriter {
        PdfWriter { pdf: Some(pdf::Pdf::new()) }
    }

    /// Adds a page: a JPEG of `pixel_width` × `pixel_height` filling a page
    /// of `width` × `height` pt. `texts` holds the text-layer runs joined by
    /// `\0`, `text_boxes` ten numbers per run (x, baseline, size, width,
    /// turn, block, item, link, after, label), `uris`, `link_titles` and
    /// `link_boxes` (x, y, width, height, id, page) the same for links. A
    /// tagged page also gives `blocks`, eleven numbers per block (id, role,
    /// parent block, parent item, link, boxed, x, y, width, height,
    /// numbering), and their `alts`. -1 stands for none.
    #[allow(clippy::too_many_arguments)]
    #[wasm_bindgen(js_name = addPage)]
    pub fn add_page(
        &mut self,
        jpeg: &[u8],
        pixel_width: u32,
        pixel_height: u32,
        width: f64,
        height: f64,
        texts: &str,
        text_boxes: &[f64],
        uris: &str,
        link_titles: &str,
        link_boxes: &[f64],
        blocks: Option<Box<[f64]>>,
        alts: &str,
        bookmark: Option<String>,
    ) -> Result<(), JsError> {
        let pdf = self.pdf.as_mut().ok_or_else(|| JsError::new("The PDF is finished."))?;
        let text = split(texts, text_boxes.len() / 10)
            .zip(text_boxes.chunks_exact(10))
            .map(|(text, b)| pdf::TextRun {
                text: text.to_string(),
                x: b[0],
                baseline: b[1],
                size: b[2],
                width: b[3],
                turn: match b[4] as i8 {
                    1 => pdf::Turn::Up,
                    -1 => pdf::Turn::Down,
                    _ => pdf::Turn::Level,
                },
                block: some(b[5]),
                item: some(b[6]),
                link: some(b[7]),
                after: some(b[8]).unwrap_or(0),
                label: b[9] > 0.0,
            })
            .collect();
        let links = split(uris, link_boxes.len() / 6)
            .zip(split(link_titles, link_boxes.len() / 6))
            .zip(link_boxes.chunks_exact(6))
            .map(|((uri, title), b)| pdf::Link {
                uri: uri.to_string(),
                page: some(b[5]).map(|page| page as usize),
                x: b[0],
                y: b[1],
                width: b[2],
                height: b[3],
                id: some(b[4]),
                title: title.to_string(),
            })
            .collect();
        let blocks = blocks.map(|numbers| {
            split(alts, numbers.len() / 11)
                .zip(numbers.chunks_exact(11))
                .map(|(alt, b)| tags::Block {
                    id: some(b[0]).unwrap_or(0),
                    role: match b[1] as u8 {
                        level @ 1..=6 => tags::Role::Heading(level),
                        7 => tags::Role::List,
                        8 => tags::Role::Figure,
                        9 => tags::Role::Artifact,
                        _ => tags::Role::Paragraph,
                    },
                    parent: some(b[2]).map(|parent| (parent, some(b[3]))),
                    link: some(b[4]),
                    alt: alt.to_string(),
                    bbox: (b[5] > 0.0).then(|| [b[6], b[7], b[8], b[9]]),
                    inline: b[5] == 2.0,
                    numbering: some(b[10]).and_then(|kind| tags::Numbering::ALL.get(kind as usize).copied()),
                })
                .collect()
        });
        pdf.add_page(&pdf::Page { jpeg, pixel_width, pixel_height, width, height, text, links, bookmark, blocks });
        Ok(())
    }

    /// The document's bytes. `date_ms` is the creation time (ms since 1970),
    /// `language` the BCP 47 tag of its text.
    pub fn finish(&mut self, title: Option<String>, date_ms: f64, language: Option<String>) -> Result<Vec<u8>, JsError> {
        let mut pdf = self.pdf.take().ok_or_else(|| JsError::new("The PDF is finished."))?;
        if let Some(language) = language {
            pdf.set_language(&language);
        }
        Ok(pdf.finish(title.as_deref(), date_ms))
    }
}

/// A number sent from the page, where a negative one stands for none.
fn some(value: f64) -> Option<u32> {
    (value >= 0.0).then_some(value as u32)
}

/// `count` strings joined by `\0` (none for an empty count).
fn split(joined: &str, count: usize) -> impl Iterator<Item = &str> {
    joined.split('\0').take(count)
}
