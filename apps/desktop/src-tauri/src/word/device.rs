// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The device a page is drawn through on its way to MuPDF's DOCX/ODT writer. It passes on what
// the writer uses (text, lines and shapes, pictures, and the tagged structure of tagged PDFs),
// with two changes:
//
// - Pictures are passed on as PNG. The writer copies a picture's data as the PDF stores it,
//   which Word only understands when it's a JPEG: a Flate, CCITT, JBIG2, JPEG 2000 or raw
//   picture would become a part Word and LibreOffice can't show ("image/flate"). So every
//   picture is drawn into a fresh pixmap (grey or RGB, on white) and passed on as a PNG, which
//   also brings the stencil masks of black-and-white scans, which the writer skips, along.
// - It checks for Cancel (and the time limit) before each call, and does nothing more once it
//   has been cancelled, so a long page stops quickly.
//
// MuPDF calls the device from C, where a Rust error can't be returned, so errors are kept in
// `Outcome` and read once the page has been drawn.

use std::cell::RefCell;
use std::rc::Rc;

use mupdf::device::Structure;
use mupdf::pixmap::ImageFormat;
use mupdf::{
    ColorParams, Colorspace, Device, Error, Image, Matrix, NativeDevice, Path, Pixmap, Rect,
    StrokeState, Text,
};

use super::{Stop, MAX_IMAGE_PIXELS, MAX_OUTPUT_BYTES};

/// What happened while a page was drawn.
#[derive(Debug, Default)]
pub struct Outcome {
    /// The first error the writer gave. The page (and so the export) failed.
    pub error: Option<String>,
    /// Pictures made so far are bigger than the biggest document allowed.
    pub too_big: bool,
    /// Cancel was pressed, or the time limit was reached.
    pub stopped: bool,
    /// Pictures that couldn't be read (damaged), left out.
    pub skipped_images: usize,
    /// The size of the PNG pictures passed on, for the whole document.
    pub image_bytes: usize,
}

pub struct ToWord {
    target: Rc<Device>,
    outcome: Rc<RefCell<Outcome>>,
    stop: Stop,
    /// For each clip MuPDF has open on this device: whether it was passed on to the writer
    /// (text used as a clip, which the writer reads as text), so only those are closed there.
    clips: Vec<bool>,
}

impl ToWord {
    pub fn new(target: Rc<Device>, outcome: Rc<RefCell<Outcome>>, stop: Stop) -> Self {
        Self {
            target,
            outcome,
            stop,
            clips: Vec::new(),
        }
    }

    /// Whether to go on: not cancelled, and nothing has failed.
    fn going(&self) -> bool {
        let mut outcome = self.outcome.borrow_mut();
        if !outcome.stopped && (self.stop)() {
            outcome.stopped = true;
        }
        !outcome.stopped && !outcome.too_big && outcome.error.is_none()
    }

    fn pass(&self, call: impl FnOnce(&Device) -> Result<(), Error>) {
        if !self.going() {
            return;
        }
        if let Err(err) = call(&self.target) {
            self.outcome
                .borrow_mut()
                .error
                .get_or_insert(err.to_string());
        }
    }

    /// Passes on `img` as a PNG, drawn by `draw` into a pixmap of its size (scaled down to at
    /// most `MAX_IMAGE_PIXELS`).
    fn pass_picture(
        &self,
        img: &Image,
        grey: bool,
        draw: impl FnOnce(&Device, &Matrix) -> Result<(), Error>,
        ctm: Matrix,
        alpha: f32,
        cp: ColorParams,
    ) {
        if !self.going() {
            return;
        }
        let Some((w, h)) = picture_size(img.width(), img.height()) else {
            return;
        };
        let png = match picture_as_png(w, h, grey, draw) {
            Ok(png) => png,
            Err(_) => {
                self.outcome.borrow_mut().skipped_images += 1;
                return;
            }
        };
        {
            let mut outcome = self.outcome.borrow_mut();
            outcome.image_bytes = outcome.image_bytes.saturating_add(png.len());
            if outcome.image_bytes > MAX_OUTPUT_BYTES {
                outcome.too_big = true;
                return;
            }
        }
        let image = match Image::from_bytes(&png) {
            Ok(image) => image,
            Err(_) => {
                self.outcome.borrow_mut().skipped_images += 1;
                return;
            }
        };
        self.pass(|target| target.fill_image(&image, &ctm, alpha, cp));
    }

    fn open_clip(&mut self, passed: bool) {
        self.clips.push(passed);
    }
}

/// The size to draw a `width` × `height` picture at: the same, or scaled down to at most
/// `MAX_IMAGE_PIXELS`. None for an empty picture. A very thin picture keeps at least one pixel
/// across, and its length is then cut to stay within the limit.
pub fn picture_size(width: u32, height: u32) -> Option<(u32, u32)> {
    if width == 0 || height == 0 {
        return None;
    }
    let pixels = f64::from(width) * f64::from(height);
    if pixels <= MAX_IMAGE_PIXELS as f64 {
        return Some((width, height));
    }
    let scale = (MAX_IMAGE_PIXELS as f64 / pixels).sqrt();
    let scaled = |side: u32| ((f64::from(side) * scale).floor() as u32).max(1);
    let (w, h) = (scaled(width), scaled(height));
    // Both are at least 1; the longer side is cut so the area stays within the limit.
    let most = |across: u32| (MAX_IMAGE_PIXELS as u64 / u64::from(across)) as u32;
    Some(if w >= h {
        (w.min(most(h)), h)
    } else {
        (w, h.min(most(w)))
    })
}

/// Draws a picture into a white `w` × `h` pixmap and returns it as a PNG.
fn picture_as_png(
    w: u32,
    h: u32,
    grey: bool,
    draw: impl FnOnce(&Device, &Matrix) -> Result<(), Error>,
) -> Result<Vec<u8>, Error> {
    let colorspace = if grey {
        Colorspace::device_gray()
    } else {
        Colorspace::device_rgb()
    };
    let (w, h) = (
        i32::try_from(w).map_err(|_| Error::InvalidPdfDocument)?,
        i32::try_from(h).map_err(|_| Error::InvalidPdfDocument)?,
    );
    let mut pixmap = Pixmap::new_with_w_h(&colorspace, w, h, false)?;
    pixmap.clear_with(255)?;
    {
        let device = Device::from_pixmap(&pixmap)?;
        // A picture fills the unit square; this stretches it over the whole pixmap, upright.
        draw(&device, &Matrix::new_scale(w as f32, h as f32))?;
    }
    let mut png = Vec::new();
    pixmap.write_to(&mut png, ImageFormat::PNG)?;
    Ok(png)
}

fn is_grey(colorspace: Option<Colorspace>) -> bool {
    colorspace.is_some_and(|cs| cs.n() == 1)
}

impl NativeDevice for ToWord {
    fn fill_path(
        &mut self,
        path: &Path,
        even_odd: bool,
        ctm: Matrix,
        cs: &Colorspace,
        color: &[f32],
        alpha: f32,
        cp: ColorParams,
    ) {
        self.pass(|t| t.fill_path(path, even_odd, &ctm, cs, color, alpha, cp));
    }

    fn stroke_path(
        &mut self,
        path: &Path,
        stroke: &StrokeState,
        ctm: Matrix,
        cs: &Colorspace,
        color: &[f32],
        alpha: f32,
        cp: ColorParams,
    ) {
        self.pass(|t| t.stroke_path(path, stroke, &ctm, cs, color, alpha, cp));
    }

    fn clip_path(&mut self, _path: &Path, _even_odd: bool, _ctm: Matrix, _scissor: Rect) {
        self.open_clip(false);
    }

    fn clip_stroke_path(
        &mut self,
        _path: &Path,
        _stroke: &StrokeState,
        _ctm: Matrix,
        _scissor: Rect,
    ) {
        self.open_clip(false);
    }

    fn fill_text(
        &mut self,
        text: &Text,
        ctm: Matrix,
        cs: &Colorspace,
        color: &[f32],
        alpha: f32,
        cp: ColorParams,
    ) {
        self.pass(|t| t.fill_text(text, &ctm, cs, color, alpha, cp));
    }

    fn stroke_text(
        &mut self,
        text: &Text,
        stroke: &StrokeState,
        ctm: Matrix,
        cs: &Colorspace,
        color: &[f32],
        alpha: f32,
        cp: ColorParams,
    ) {
        self.pass(|t| t.stroke_text(text, stroke, &ctm, cs, color, alpha, cp));
    }

    fn clip_text(&mut self, text: &Text, ctm: Matrix, _scissor: Rect) {
        let passed = self.going();
        self.pass(|t| t.clip_text(text, &ctm));
        self.open_clip(passed);
    }

    fn clip_stroke_text(&mut self, text: &Text, stroke: &StrokeState, ctm: Matrix, _: Rect) {
        let passed = self.going();
        self.pass(|t| t.clip_stroke_text(text, stroke, &ctm));
        self.open_clip(passed);
    }

    fn ignore_text(&mut self, text: &Text, ctm: Matrix) {
        self.pass(|t| t.ignore_text(text, &ctm));
    }

    fn fill_image(&mut self, img: &Image, ctm: Matrix, alpha: f32, cp: ColorParams) {
        self.pass_picture(
            img,
            is_grey(img.color_space()),
            |device, unit| device.fill_image(img, unit, 1.0, cp),
            ctm,
            alpha,
            cp,
        );
    }

    fn fill_image_mask(
        &mut self,
        img: &Image,
        ctm: Matrix,
        cs: &Colorspace,
        color: &[f32],
        alpha: f32,
        cp: ColorParams,
    ) {
        self.pass_picture(
            img,
            cs.n() == 1,
            |device, unit| device.fill_image_mask(img, unit, cs, color, 1.0, cp),
            ctm,
            alpha,
            cp,
        );
    }

    fn clip_image_mask(&mut self, _img: &Image, _ctm: Matrix, _scissor: Rect) {
        self.open_clip(false);
    }

    fn pop_clip(&mut self) {
        // Closed here even after a cancel, so the writer's clips stay balanced.
        if self.clips.pop() == Some(true) {
            if let Err(err) = self.target.pop_clip() {
                self.outcome
                    .borrow_mut()
                    .error
                    .get_or_insert(err.to_string());
            }
        }
    }

    fn begin_mask(
        &mut self,
        _area: Rect,
        _luminosity: bool,
        _cs: &Colorspace,
        _color: &[f32],
        _cp: ColorParams,
    ) {
        // A mask becomes a clip at end_mask, closed by pop_clip.
        self.open_clip(false);
    }

    fn begin_structure(&mut self, standard: Structure, raw: &str, idx: i32) {
        self.pass(|t| t.begin_structure(standard, raw, idx));
    }

    fn end_structure(&mut self) {
        self.pass(|t| t.end_structure());
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn pictures_are_drawn_at_their_own_size_up_to_the_limit() {
        assert_eq!(picture_size(0, 10), None);
        assert_eq!(picture_size(10, 0), None);
        assert_eq!(picture_size(2550, 3300), Some((2550, 3300)));
        let (w, h) = picture_size(20_000, 10_000).unwrap();
        assert!(u64::from(w) * u64::from(h) <= MAX_IMAGE_PIXELS as u64);
        // The shape is kept.
        assert!((f64::from(w) / f64::from(h) - 2.0).abs() < 0.01);
        // A strip far too long still gets a pixel across, and its length is cut to the limit.
        let limit = MAX_IMAGE_PIXELS as u32;
        assert_eq!(picture_size(u32::MAX, 1), Some((limit, 1)));
        assert_eq!(picture_size(1, u32::MAX), Some((1, limit)));
        assert_eq!(picture_size(100_000_000, 1), Some((limit, 1)));
        for (width, height) in [
            (u32::MAX, u32::MAX),
            (u32::MAX, 2),
            (u32::MAX, 300),
            (7, u32::MAX),
        ] {
            let (w, h) = picture_size(width, height).unwrap();
            assert!(w >= 1 && h >= 1);
            assert!(
                u64::from(w) * u64::from(h) <= MAX_IMAGE_PIXELS as u64,
                "{w}×{h}"
            );
        }
    }

    /// A 3 × 4 grey picture whose top row is black and the rest white, as MuPDF holds it
    /// (row 0 first), drawn through `picture_as_png` and read back.
    #[test]
    fn pictures_stay_the_right_way_up() {
        let grey = Colorspace::device_gray();
        let mut source = Pixmap::new_with_w_h(&grey, 3, 4, false).unwrap();
        source.clear_with(255).unwrap();
        source.samples_mut()[..3].fill(0);
        let image = Image::from_pixmap(&source).unwrap();
        let png = picture_as_png(3, 4, true, |device, ctm| {
            device.fill_image(&image, ctm, 1.0, ColorParams::default())
        })
        .unwrap();
        let drawn = Image::from_bytes(&png).unwrap().to_pixmap().unwrap();
        assert_eq!((drawn.width(), drawn.height(), drawn.n()), (3, 4, 1));
        let stride = drawn.stride() as usize;
        let row = |y: usize| drawn.samples()[y * stride..y * stride + 3].to_vec();
        assert_eq!(row(0), [0, 0, 0], "the black row is still at the top");
        assert_eq!(row(3), [255, 255, 255]);
    }
}
