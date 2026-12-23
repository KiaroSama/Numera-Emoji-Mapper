use super::{Document, LottieError, Result, load};
use image::RgbaImage;
use std::path::Path;

/// Owns one pure-Rust `tlottie` renderer instance; calls are synchronous and single-threaded.
pub struct Animation {
    renderer: tlottie::CPURenderer,
}

impl Animation {
    pub fn from_document(document: &Document) -> Result<Self> {
        document.preflight_image_assets()?;
        let text = document.json(false, true);
        if text.as_bytes().contains(&0) {
            return Err(LottieError::new(
                "ValueError",
                "Lottie JSON contains a NUL byte",
            ));
        }
        let composition = tlottie::Composition::parse(text.as_bytes(), &tlottie::Limits::default())
            .map_err(|err| {
                LottieError::new(
                    "RuntimeError",
                    format!("tlottie could not load the Lottie document: {err}"),
                )
            })?;
        let result = Self {
            renderer: tlottie::CPURenderer::new(composition),
        };
        if !result.frame_rate().is_finite()
            || result.frame_rate() <= 0.
            || !result.duration().is_finite()
            || result.duration() <= 0.
            || result.total_frames() == 0
        {
            return Err(LottieError::new(
                "RuntimeError",
                "tlottie animation has an invalid or empty timeline",
            ));
        }
        Ok(result)
    }

    pub fn from_path(path: &Path) -> Result<Self> {
        Self::from_document(&load(path)?)
    }

    fn frame_span(&self) -> f64 {
        (f64::from(self.renderer.composition().out_point)
            - f64::from(self.renderer.composition().in_point))
        .max(0.0)
    }

    pub fn frame_rate(&self) -> f64 {
        f64::from(self.renderer.composition().frame_rate)
    }

    pub fn total_frames(&self) -> usize {
        self.frame_span().round() as usize + 1
    }

    pub fn duration(&self) -> f64 {
        self.frame_span() / self.frame_rate()
    }

    pub fn size(&self) -> (usize, usize) {
        (
            self.renderer.composition().width as usize,
            self.renderer.composition().height as usize,
        )
    }

    pub fn frame_at_pos(&self, pos: f64) -> Result<usize> {
        if !pos.is_finite() || !(0.0..=1.0).contains(&pos) {
            return Err(LottieError::new(
                "ValueError",
                "Lottie position must be finite and between 0 and 1",
            ));
        }
        Ok((pos * self.frame_span()).round() as usize)
    }

    /// Frame is relative to the animation in-point.
    pub fn render_rgba(&mut self, frame: f64, width: u32, height: u32) -> Result<RgbaImage> {
        if !frame.is_finite()
            || frame < 0.
            || frame >= self.total_frames() as f64
            || width == 0
            || height == 0
        {
            return Err(LottieError::new(
                "ValueError",
                "invalid Lottie frame or output dimensions",
            ));
        }
        let max_dim = tlottie::Limits::default().max_dimension;
        if width > max_dim || height > max_dim {
            return Err(LottieError::new(
                "ValueError",
                "Lottie output dimensions are too large",
            ));
        }
        let pixels = (width as usize)
            .checked_mul(height as usize)
            .filter(|n| *n <= 64 * 1024 * 1024)
            .ok_or_else(|| {
                LottieError::new("ValueError", "Lottie output dimensions are too large")
            })?;
        let mut surface = vec![0_u32; pixels];
        self.renderer
            .render(
                frame as f32,
                &mut surface,
                width,
                height,
                tlottie::RenderOptions::default(),
            )
            .map_err(|err| {
                LottieError::new("RuntimeError", format!("tlottie render failed: {err}"))
            })?;
        // Default `ChannelOrder::Rgba` writes premultiplied 0xAABBGGRR words,
        // which in little-endian byte order are already [R, G, B, A].
        let mut rgba = vec![0_u8; pixels * 4];
        for (dst, &p) in rgba.chunks_exact_mut(4).zip(&surface) {
            dst.copy_from_slice(&p.to_le_bytes());
        }
        RgbaImage::from_raw(width, height, rgba)
            .ok_or_else(|| LottieError::new("RuntimeError", "invalid tlottie raster buffer"))
    }
}
